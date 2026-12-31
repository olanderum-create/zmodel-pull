'use strict';
// zmodel-server.cjs — 本地 HTTP 桥：给注入的设置页按钮提供 /state /sync /apply
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

function readLocalConfig() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(__dirname, 'local-config.json'), 'utf8'));
    return doc && typeof doc === 'object' ? doc : {};
  } catch {
    return {};
  }
}

function collectCfgCandidates() {
  const cands = [];
  const push = (v) => { if (v) cands.push(String(v)); };
  push(process.env.ZCODE_PROVIDER_CONFIG);
  push(process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE);
  push(readLocalConfig().provider_config);
  if (process.env.ZCODE_HOME) push(path.join(process.env.ZCODE_HOME, 'v2', 'provider_config.json'));
  if (process.env.ZCODE_DATA_BASE_DIR) push(path.join(process.env.ZCODE_DATA_BASE_DIR, '.zcode', 'v2', 'provider_config.json'));
  const homes = [process.env.HOME, process.env.USERPROFILE];
  try { homes.push(os.homedir()); } catch {}
  const seenHomes = new Set();
  for (const h of homes) {
    if (!h) continue;
    try {
      const hk = path.resolve(h).toLowerCase();
      if (seenHomes.has(hk)) continue;
      seenHomes.add(hk);
    } catch {}
    cands.push(path.join(h, '.zcode', 'v2', 'provider_config.json'));
    // ZCode 自定义数据目录时，recentProjects 里会出现 <root>\.zcode\workspace\...
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(h, '.zcode', 'v2', 'setting.json'), 'utf8'));
      for (const p of (doc.recentProjects || [])) {
        if (typeof p !== 'string') continue;
        const idx = p.toLowerCase().indexOf('.zcode');
        if (idx <= 0) continue;
        const root = p.slice(0, idx).replace(/[\\/]+$/, '');
        if (root) cands.push(path.join(root, '.zcode', 'v2', 'provider_config.json'));
      }
    } catch {}
  }
  const out = [], seen = new Set();
  for (const c of cands) {
    try {
      const k = path.resolve(c).toLowerCase();
      if (!seen.has(k)) { seen.add(k); out.push(c); }
    } catch {}
  }
  return out;
}

function cfgScore(file) {
  let usable = 0, total = 0, mtime = 0;
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rules = (((doc.config || {}).providerConfigRules || {}).providerRules) || [];
    total = rules.length;
    for (const r of rules) {
      if ((((r.config || {}).api || {}).baseUrl)) usable++;
    }
  } catch {}
  try { mtime = fs.statSync(file).mtimeMs; } catch {}
  return [usable > 0 ? 1 : 0, mtime, usable, total];
}

function defaultCfg() {
  if (process.env.ZCODE_PROVIDER_CONFIG) return process.env.ZCODE_PROVIDER_CONFIG;
  const cands = collectCfgCandidates();
  const existing = cands.filter((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } });
  if (!existing.length) return cands[0] || path.join(os.homedir(), '.zcode', 'v2', 'provider_config.json');
  existing.sort((a, b) => {
    const sa = cfgScore(a), sb = cfgScore(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
    return 0;
  });
  return existing[0];
}

function pickPython() {
  const cands = [];
  const lc = readLocalConfig();
  if (lc.python) cands.push(String(lc.python));
  if (process.env.ZMODEL_PY) cands.push(process.env.ZMODEL_PY);
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  try {
    const pyRoot = path.join(localApp, 'Programs', 'Python');
    for (const name of fs.readdirSync(pyRoot)) {
      if (/^Python3/i.test(name)) cands.push(path.join(pyRoot, name, 'python.exe'));
    }
  } catch {}
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir || /WindowsApps/i.test(dir)) continue;
    cands.push(path.join(dir, 'python.exe'));
  }
  for (const c of cands) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return 'python';
}

function readProviders(cfgPath) {
  try {
    const doc = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const rules = (((doc.config || {}).providerConfigRules || {}).providerRules) || [];
    return rules.map((r) => {
      const c = r.config || {};
      const api = c.api || {};
      return {
        id: r.providerId,
        name: r.providerName || r.providerId,
        type: api.type || '',
        baseUrl: api.baseUrl || '',
        hasKey: Boolean((c.access || {}).apiKey),
        modelCount: (c.personalModelIds || []).length,
      };
    }).filter((x) => x.id);
  } catch {
    return [];
  }
}

function startServer(opts = {}) {
  const port = Number(opts.port || process.env.ZMODEL_PORT || 47851);
  const cfg = opts.cfg || defaultCfg();
  const py = opts.py || pickPython();
  const script = opts.script || path.join(__dirname, 'zmodel_pull.py');
  const token = opts.token || crypto.randomBytes(24).toString('hex');

  const runPy = (args, cb) => {
    execFile(py, [script, ...args], {
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
      env: Object.assign({}, process.env, { ZCODE_PROVIDER_CONFIG: cfg }),
    }, (err, stdout, stderr) => cb(err, String(stdout || ''), String(stderr || '')));
  };

  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-ZModel-Token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '600',
  };

  const send = (res, code, obj) => {
    res.writeHead(code, Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }, cors));
    res.end(JSON.stringify(obj));
  };

  const server = http.createServer((req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        res.end();
        return;
      }
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/ping') return send(res, 200, { ok: true });
      // 只接受持有注入时随机 token 的请求，避免其它网页/程序调用本地接口
      if (req.headers['x-zmodel-token'] !== token) return send(res, 401, { ok: false, error: 'unauthorized' });
      if (u.pathname === '/state') return send(res, 200, { ok: true, providers: readProviders(cfg) });
      if (u.pathname === '/sync') {
        const provider = u.searchParams.get('provider') || '';
        if (!provider) return send(res, 400, { ok: false, error: 'provider required' });
        return runPy(['sync', provider, '--json'], (err, out, errTxt) => {
          if (err && !out) return send(res, 500, { ok: false, error: String(err.message || 'python failed'), stderr: errTxt.slice(0, 400) });
          try { return send(res, 200, JSON.parse(out.trim())); }
          catch { return send(res, 500, { ok: false, error: 'bad json from python', raw: out.slice(0, 500), stderr: errTxt.slice(0, 300) }); }
        });
      }
      if (u.pathname === '/apply' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 2 * 1024 * 1024) req.destroy(); });
        req.on('end', () => {
          let j;
          try { j = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: 'bad json' }); }
          const models = Array.isArray(j.models) ? j.models.filter(Boolean) : [];
          if (!j.provider || !models.length) return send(res, 400, { ok: false, error: 'provider and models required' });
          const args = ['apply', j.provider, models.join(',')];
          if (j.replace === true) args.push('--replace');
          return runPy(args, (err, out, errTxt) => {
            if (err) return send(res, 500, { ok: false, error: String(err.message || 'python failed'), stdout: out.slice(-400), stderr: errTxt.slice(0, 400) });
            return send(res, 200, { ok: true, message: out.trim() });
          });
        });
        return;
      }
      return send(res, 404, { ok: false, error: 'not found' });
    } catch (e) {
      try { send(res, 500, { ok: false, error: String(e) }); } catch {}
    }
  });

  return new Promise((resolve) => {
    server.once('error', () => resolve({ ok: false, port, server, reason: 'listen_error', token }));
    server.listen(port, '127.0.0.1', () => resolve({ ok: true, port, server, cfg, py, script, token }));
  });
}

module.exports = { startServer, readProviders, pickPython, defaultCfg };

if (require.main === module) {
  const port = Number(process.argv[2] || process.env.ZMODEL_PORT || 47851);
  startServer({ port }).then((r) => {
    console.log('zmodel-server', r.ok ? 'listening' : 'FAILED', r.port, 'cfg=' + (r.cfg || ''));
    if (!r.ok) process.exit(1);
  });
}
