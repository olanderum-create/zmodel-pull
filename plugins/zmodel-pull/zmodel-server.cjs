'use strict';
// zmodel-server.cjs — 本地 HTTP 桥 + 模型拉取/保存（纯 Node，无外部依赖）
// 路由：/state /sync /apply（除 /ping 外都需要 X-ZModel-Token）
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const CATALOG_URL = 'https://models.dev/models.json';
const CATALOG_CACHE = path.join(os.homedir(), '.cache', 'zmodel-pull', 'models.json');
const CATALOG_MAX_AGE = 24 * 3600 * 1000;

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

// ── HTTP 请求：优先 Electron net.fetch（走 Chromium 代理设置），Node 测试环境回退全局 fetch ──

let _fetcher;
function getFetch() {
  if (_fetcher !== undefined) return _fetcher;
  try {
    const elec = require('electron');
    if (elec && elec.net && typeof elec.net.fetch === 'function') {
      _fetcher = (url, init) => elec.net.fetch(url, init);
      return _fetcher;
    }
  } catch {}
  _fetcher = typeof fetch === 'function' ? fetch.bind(globalThis) : null;
  return _fetcher;
}

async function fetchJson(url, headers, opts = {}) {
  const f = getFetch();
  if (!f) return { status: 0, json: { _err: 'fetch unavailable' } };
  const timeoutMs = opts.timeout || 20000;
  const method = opts.method || 'GET';
  const h = Object.assign({ Accept: 'application/json', 'User-Agent': 'zmodel-pull/0.3' }, headers || {});
  if (opts.body) h['Content-Type'] = 'application/json';
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
  try {
    const init = { method, headers: h };
    if (ctrl) init.signal = ctrl.signal;
    if (opts.body) init.body = opts.body;
    const r = await f(url, init);
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch { j = { _err: String(text || ('HTTP ' + r.status)).slice(0, 200) }; }
    return { status: r.status, json: j };
  } catch (e) {
    const msg = (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e).slice(0, 200);
    return { status: 0, json: { _err: msg } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── provider / 模型列表 ──────────────────────────────────────

function providers(doc) {
  const rules = (((doc || {}).config || {}).providerConfigRules || {}).providerRules || [];
  const out = [];
  for (const r of rules) {
    const c = r.config || {};
    const api = c.api || {};
    out.push({
      id: r.providerId,
      name: r.providerName || r.providerId,
      type: api.type || '',
      base: String(api.baseUrl || '').replace(/\/+$/, ''),
      key: (c.access || {}).apiKey || '',
      rule: r,
    });
  }
  return out;
}

function headersFor(p) {
  const h = { Accept: 'application/json' };
  if (p.key) {
    h.Authorization = 'Bearer ' + p.key;
    h['x-api-key'] = p.key;
  }
  h['anthropic-version'] = '2023-06-01';
  return h;
}

function listUrls(p) {
  const base = String(p.base || '').replace(/\/+$/, '');
  if (!base) return [];
  return /\/v1$/i.test(base) ? [base + '/models'] : [base + '/models', base + '/v1/models'];
}

function modelIds(obj) {
  let its;
  if (Array.isArray(obj)) its = obj;
  else if (obj && typeof obj === 'object') {
    its = obj.data !== undefined ? obj.data : obj.models;
    if (its && !Array.isArray(its) && typeof its === 'object') its = Object.values(its);
  }
  const out = new Set();
  for (const m of (Array.isArray(its) ? its : [])) {
    if (typeof m === 'string') {
      if (m) out.add(m);
    } else if (m && typeof m === 'object') {
      const id = m.id || m.name || m.model;
      if (id) out.add(String(id));
    }
  }
  return Array.from(out).sort();
}

function errText(obj, limit = 120) {
  if (obj && typeof obj === 'object' && obj._err !== undefined) return String(obj._err).slice(0, limit);
  try { return String(obj).slice(0, limit); } catch { return ''; }
}

async function fetchModelIds(p, timeout = 20000) {
  let last = { url: '', status: 0, json: {} };
  for (const u of listUrls(p)) {
    const r = await fetchJson(u, headersFor(p), { timeout });
    if (r.status === 200) {
      const ids = modelIds(r.json);
      if (ids.length) return { ids, last: { url: u, status: r.status, json: r.json } };
    }
    last = { url: u, status: r.status, json: r.json };
  }
  return { ids: [], last };
}

// ── models.dev 目录匹配 ─────────────────────────────────────

function norm(s) { return String(s || '').trim().toLowerCase(); }

function basenames(modelId) {
  const raw = norm(modelId);
  const cands = [raw];
  if (raw.includes(':')) cands.push(raw.split(':').slice(1).join(':'));
  if (raw.includes('/')) cands.push(raw.slice(raw.lastIndexOf('/') + 1));
  const pres = ['global:', 'cn:', 'ag-', 'au-', 'fc-', 'oc-', 'open-', 'cd-', 'cd2-', 'imported/'];
  for (const pre of pres) {
    for (const c of cands.slice()) if (c.startsWith(pre)) cands.push(c.slice(pre.length));
  }
  return Array.from(new Set(cands.filter(Boolean)));
}

function catalogIndex(catalog) {
  const idx = new Map();
  for (const key of Object.keys(catalog || {})) {
    const v = catalog[key];
    if (!v || typeof v !== 'object') continue;
    const names = [...basenames(key), ...basenames(v.id || ''), ...basenames(v.name || '')];
    for (const n of names) if (n && !idx.has(n)) idx.set(n, v);
  }
  return idx;
}

function matchCatalog(idx, modelId) {
  const names = basenames(modelId);
  for (const n of names) if (idx.has(n)) return idx.get(n);
  for (const n of names) {
    if (n.length < 6) continue;
    for (const [k, v] of idx) {
      if (k.length >= 6 && (k.includes(n) || n.includes(k))) return v;
    }
  }
  return null;
}

function catalogFacts(entry) {
  if (!entry) return {};
  const props = {}, ospec = {};
  const lim = entry.limit || {};
  if (lim.context) props.contextWindow = Number(lim.context);
  const mods = ((entry.modalities || {}).input || []).map((x) => String(x).toLowerCase());
  if (mods.includes('image')) props.inputFormat = { supportsImage: true };
  if (lim.output) ospec.maxOutputTokens = { max: Number(lim.output) };
  return { properties: props, optionSpecs: ospec, reasoning: Boolean(entry.reasoning) };
}

async function fetchCatalog(refresh = false) {
  try {
    if (!refresh) {
      const st = fs.statSync(CATALOG_CACHE);
      if (Date.now() - st.mtimeMs < CATALOG_MAX_AGE) {
        return JSON.parse(fs.readFileSync(CATALOG_CACHE, 'utf8'));
      }
    }
  } catch {}
  try {
    const r = await fetchJson(CATALOG_URL, {}, { timeout: 30000 });
    if (r.status === 200 && r.json && typeof r.json === 'object') {
      try {
        fs.mkdirSync(path.dirname(CATALOG_CACHE), { recursive: true });
        const tmp = CATALOG_CACHE + '.tmp-' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(r.json), 'utf8');
        fs.renameSync(tmp, CATALOG_CACHE);
      } catch {}
      return r.json;
    }
    throw new Error('HTTP ' + r.status + ' ' + errText(r.json, 80));
  } catch (e) {
    try { return JSON.parse(fs.readFileSync(CATALOG_CACHE, 'utf8')); } catch {}
    console.error('[zmodel-pull] models.dev 拉取失败: ' + ((e && e.message) || e));
    return {};
  }
}

// ── /sync /apply 具体逻辑 ───────────────────────────────────

async function syncProvider(cfgPath, providerId) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { return { ok: false, error: '读取配置失败: ' + ((e && e.message) || e) }; }
  const p = providers(doc).find((x) => x.id === providerId);
  if (!p || !p.base || !p.key) return { ok: false, error: 'provider not found or no baseUrl/key' };
  const catPromise = fetchCatalog().catch(() => ({}));
  const { ids, last } = await fetchModelIds(p, 20000);
  const catalog = await catPromise;
  if (!ids.length) {
    return { ok: false, error: 'GET /models failed HTTP ' + last.status + ' ' + errText(last.json, 120) };
  }
  const idx = catalogIndex(catalog);
  const existing = new Set((((p.rule.config || {}).personalModelIds) || []));
  const models = ids.map((m) => {
    const e = matchCatalog(idx, m);
    const f = e ? catalogFacts(e) : {};
    const props = f.properties || {};
    const ospec = f.optionSpecs || {};
    return {
      id: m,
      new: !existing.has(m),
      contextWindow: props.contextWindow || null,
      maxOutputTokens: (ospec.maxOutputTokens || {}).max || null,
      supportsImage: Boolean((props.inputFormat || {}).supportsImage),
      reasoning: Boolean(f.reasoning),
    };
  });
  return {
    ok: true,
    provider: p.id,
    name: p.name,
    base: p.base,
    total: models.length,
    newCount: models.filter((x) => x.new).length,
    models,
  };
}

function mergeModelConfig(cfg, facts) {
  if (!cfg.properties || typeof cfg.properties !== 'object') cfg.properties = {};
  const props = cfg.properties;
  for (const [k, v] of Object.entries(facts.properties || {})) {
    if (k === 'inputFormat') {
      if (!props.inputFormat || typeof props.inputFormat !== 'object') props.inputFormat = {};
      for (const [kk, vv] of Object.entries(v || {})) {
        if (!(kk in props.inputFormat)) props.inputFormat[kk] = vv;
      }
    } else if (!(k in props)) {
      props[k] = v;
    }
  }
  if (!cfg.optionSpecs || typeof cfg.optionSpecs !== 'object') cfg.optionSpecs = {};
  for (const [k, v] of Object.entries(facts.optionSpecs || {})) {
    if (k === 'maxOutputTokens') {
      if (!cfg.optionSpecs.maxOutputTokens || typeof cfg.optionSpecs.maxOutputTokens !== 'object') cfg.optionSpecs.maxOutputTokens = {};
      const mo = cfg.optionSpecs.maxOutputTokens;
      if (!('max' in mo)) Object.assign(mo, v);
    } else if (!(k in cfg.optionSpecs)) {
      cfg.optionSpecs[k] = v;
    }
  }
  return cfg;
}

function cleanupBackups(cfgPath, keep = 10) {
  try {
    const dir = path.dirname(cfgPath);
    const prefix = path.basename(cfgPath) + '.bak-zmodel-';
    const files = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).map((f) => path.join(dir, f));
    files.sort((a, b) => { try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; } });
    for (const f of files.slice(keep)) { try { fs.unlinkSync(f); } catch {} }
  } catch {}
}

function stampNow() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

async function applyModels(cfgPath, providerId, models, replace) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { return { ok: false, error: '读取配置失败: ' + ((e && e.message) || e) }; }
  const p = providers(doc).find((x) => x.id === providerId);
  if (!p) return { ok: false, error: '找不到 provider: ' + providerId };
  const catalog = await fetchCatalog().catch(() => ({}));
  const idx = catalogIndex(catalog);
  const c = p.rule.config || (p.rule.config = {});
  const old = Array.isArray(c.personalModelIds) ? c.personalModelIds : [];
  const newlist = replace ? models.slice() : old.concat(models.filter((m) => !old.includes(m)));
  c.personalModelIds = newlist;
  c.modelOrder = newlist.slice();
  if (!doc.config || typeof doc.config !== 'object') doc.config = {};
  if (!doc.config.modelConfigRules || typeof doc.config.modelConfigRules !== 'object') doc.config.modelConfigRules = {};
  if (!Array.isArray(doc.config.modelConfigRules.providerModelRules)) doc.config.modelConfigRules.providerModelRules = [];
  const mcr = doc.config.modelConfigRules.providerModelRules;
  const added = [], updated = [], unmatched = [];
  for (const m of models) {
    let entry = mcr.find((x) => x.providerId === p.id && x.modelId === m);
    if (!entry) {
      entry = { modelId: m, providerId: p.id, config: { enabled: true } };
      mcr.push(entry);
      added.push(m);
    } else {
      updated.push(m);
      if (!entry.config || typeof entry.config !== 'object') entry.config = {};
      if (!('enabled' in entry.config)) entry.config.enabled = true;
    }
    const e = matchCatalog(idx, m);
    if (e) mergeModelConfig(entry.config, catalogFacts(e));
    else unmatched.push(m);
  }
  const bak = cfgPath + '.bak-zmodel-' + stampNow();
  try {
    fs.copyFileSync(cfgPath, bak);
  } catch (e) {
    return { ok: false, error: '备份配置失败: ' + ((e && e.message) || e) };
  }
  const tmp = cfgPath + '.tmp-zmodel-' + process.pid;
  try {
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, cfgPath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    return { ok: false, error: '写入配置失败（请完全退出 ZCode 后重试）: ' + ((e && e.message) || e) };
  }
  cleanupBackups(cfgPath, 10);
  const lines = [];
  lines.push(`provider=${p.id} 选中=${models.length} 新增模型规则=${added.length} 更新=${updated.length} | personalModelIds=${newlist.length} 个`);
  if (unmatched.length) lines.push('models.dev 未匹配（只写列表，不补上限）: ' + unmatched.join(', '));
  lines.push('已写入 ' + cfgPath + '（备份 ' + path.basename(bak) + '）');
  lines.push('提示: 先完全退出 ZCode 再改，否则 UI 保存时可能覆盖。');
  return { ok: true, message: lines.join('\n') };
}

// ── HTTP 服务 ───────────────────────────────────────────────

function startServer(opts = {}) {
  const port = Number(opts.port || process.env.ZMODEL_PORT || 47851);
  const cfg = opts.cfg || defaultCfg();
  const token = opts.token || process.env.ZMODEL_TOKEN || crypto.randomBytes(24).toString('hex');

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
        syncProvider(cfg, provider)
          .then((j) => send(res, 200, j))
          .catch((e) => send(res, 500, { ok: false, error: String((e && e.message) || e) }));
        return;
      }
      if (u.pathname === '/apply' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 2 * 1024 * 1024) req.destroy(); });
        req.on('end', () => {
          let j;
          try { j = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: 'bad json' }); }
          const models = Array.isArray(j.models) ? j.models.filter(Boolean) : [];
          if (!j.provider || !models.length) return send(res, 400, { ok: false, error: 'provider and models required' });
          applyModels(cfg, j.provider, models, j.replace === true)
            .then((r) => send(res, r.ok ? 200 : 500, r))
            .catch((e) => send(res, 500, { ok: false, error: String((e && e.message) || e) }));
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
    server.listen(port, '127.0.0.1', () => resolve({ ok: true, port, server, cfg, token }));
  });
}

module.exports = { startServer, readProviders, defaultCfg, syncProvider, applyModels, fetchCatalog, collectCfgCandidates };

if (require.main === module) {
  const port = Number(process.argv[2] || process.env.ZMODEL_PORT || 47851);
  startServer({ port, token: process.env.ZMODEL_TOKEN || undefined }).then((r) => {
    console.log('zmodel-server', r.ok ? 'listening' : 'FAILED', r.port, 'cfg=' + (r.cfg || ''));
    if (!r.ok) process.exit(1);
  });
}
