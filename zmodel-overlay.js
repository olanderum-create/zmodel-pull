(function () {
  if (window.__zmodelPullOverlay) return;
  window.__zmodelPullOverlay = true;

  var BASE = 'http://127.0.0.1:47851';
  var TOKEN = window.__ZMODEL_TOKEN__ || '';
  var BTN_ID = 'zmp-btn';
  var MODAL_ID = 'zmp-modal';

  function textOf(el) { return ((el && el.textContent) || '').replace(/\s+/g, ' ').trim(); }
  function visible(el) { return !!(el && el.getClientRects && el.getClientRects().length); }
  function normUrl(u) { return String(u || '').trim().replace(/\/+$/, '').toLowerCase(); }
  function fmtSize(n) {
    if (!n) return '';
    if (n >= 1048576) return Math.round(n / 1048576) + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'k';
    return String(n);
  }

  // 所有本地桥接请求统一带 token + 超时
  function api(path, opts, timeoutMs) {
    opts = opts || {};
    var h = {};
    for (var k in (opts.headers || {})) h[k] = opts.headers[k];
    h['X-ZModel-Token'] = TOKEN;
    var init = { method: opts.method || 'GET', headers: h };
    if (opts.body !== undefined) init.body = opts.body;
    var timer = null, ctrl = null;
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      init.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeoutMs || 60000);
    }
    return fetch(BASE + path, init).then(function (r) {
      return r.text().then(function (t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) {}
        if (!j || typeof j !== 'object') j = { ok: false, error: 'HTTP ' + r.status + (t ? ' ' + t.slice(0, 120) : '') };
        return j;
      });
    }).then(function (j) {
      if (timer) clearTimeout(timer);
      return j;
    }, function (e) {
      if (timer) clearTimeout(timer);
      var msg = (e && e.name === 'AbortError') ? '请求超时' : ((e && e.message) || String(e));
      throw new Error(msg);
    });
  }

  function findAddButton() {
    var els = document.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.id === BTN_ID) continue;
      var t = textOf(el).replace(/^[+＋]\s*/, '');
      if ((t === '添加模型' || t === 'Add Model' || t === 'Add model') && visible(el)) return el;
    }
    return null;
  }

  function ensureButton() {
    var add = findAddButton();
    var mine = document.getElementById(BTN_ID);
    if (!add) { if (mine) mine.remove(); return; }
    if (mine && mine.parentElement === add.parentElement) return;
    if (mine) mine.remove();
    var b = document.createElement('button');
    b.id = BTN_ID;
    b.type = 'button';
    b.textContent = '⚡ 拉取模型';
    b.title = '从当前供应商 /models 拉取模型列表并同步到 ZCode 配置（zmodel-pull）';
    b.style.cssText = 'margin-right:8px;padding:6px 12px;border-radius:8px;border:1px solid rgba(128,128,128,.45);background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1.4;cursor:pointer;white-space:nowrap;';
    b.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); openModal(); });
    add.parentElement.insertBefore(b, add);
  }

  // 找出当前页面正在查看的供应商：
  // 1) 当前详情表单里的 Base URL 输入框值（最准，输入框值不会出现在 innerText 里）
  // 2) 选中态元素的文本
  // 3) 右侧标题文本
  // 4) 页面正文中的 baseUrl / 名字（取最靠后的匹配，右侧详情优先于左侧列表）
  function detectProvider(list) {
    var i, j, p, el, txt, v, b, left, pos;
    // 1) Base URL 输入框
    var fields = document.querySelectorAll('input, textarea');
    var vals = [];
    for (i = 0; i < fields.length; i++) {
      el = fields[i];
      if (!visible(el)) continue;
      v = normUrl(el.value);
      if (v && v.length >= 8) vals.push(v);
    }
    for (i = 0; i < vals.length; i++) {
      for (j = 0; j < list.length; j++) {
        p = list[j];
        if (p.baseUrl && normUrl(p.baseUrl) === vals[i]) return p;
      }
    }
    for (i = 0; i < vals.length; i++) {
      for (j = 0; j < list.length; j++) {
        p = list[j];
        b = normUrl(p.baseUrl);
        if (!b || b.length < 12) continue;
        if (vals[i].indexOf(b) >= 0 || b.indexOf(vals[i]) >= 0) return p;
      }
    }
    // 2) 选中态元素
    var sel = document.querySelectorAll('[aria-selected="true"], [aria-current="true"], [aria-current="page"], [data-state="active"], [data-active="true"], [data-selected="true"]');
    for (i = 0; i < sel.length; i++) {
      el = sel[i];
      if (!visible(el)) continue;
      txt = textOf(el);
      if (!txt || txt.length > 100) continue;
      for (j = 0; j < list.length; j++) {
        p = list[j];
        if ((p.name && txt === p.name) || (p.id && txt === p.id)) return p;
        if (p.name && p.name.length >= 2 && txt.indexOf(p.name) >= 0 && txt.length <= p.name.length + 30) return p;
      }
    }
    // 3) 标题文本（取最靠右的匹配）
    var nodes = document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], [class*="title"], [class*="heading"]');
    var best = null, bestLeft = -1e9;
    for (i = 0; i < nodes.length; i++) {
      el = nodes[i];
      if (!visible(el) || el.children.length > 2) continue;
      txt = textOf(el);
      if (!txt || txt.length > 60) continue;
      for (j = 0; j < list.length; j++) {
        p = list[j];
        if ((p.name && txt === p.name) || (p.id && txt === p.id)) {
          left = el.getBoundingClientRect().left;
          if (left > bestLeft) { bestLeft = left; best = p; }
        }
      }
    }
    if (best) return best;
    // 4) 页面正文
    var bodyTxt = (document.body && document.body.innerText) || '';
    for (j = 0; j < list.length; j++) {
      p = list[j];
      if (p.baseUrl && p.baseUrl.length >= 8 && bodyTxt.indexOf(p.baseUrl) >= 0) return p;
    }
    var bestP = null, bestPos = -1;
    for (j = 0; j < list.length; j++) {
      p = list[j];
      if (!p.name || p.name.length < 2) continue;
      pos = bodyTxt.lastIndexOf(p.name);
      if (pos > bestPos) { bestPos = pos; bestP = p; }
    }
    return bestP;
  }

  function openModal() {
    if (document.getElementById(MODAL_ID)) return;
    var st = { providers: [], provider: '', models: [], selected: {}, loading: true, seq: 0, footMsg: '', footErr: false };
    var wrap = document.createElement('div');
    wrap.id = MODAL_ID;
    wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;';
    var box = document.createElement('div');
    box.style.cssText = 'width:min(820px,94vw);max-height:84vh;display:flex;flex-direction:column;background:#1f1f1f;color:#e6e6e6;border:1px solid #3c3c3c;border-radius:14px;box-shadow:0 24px 80px rgba(0,0,0,.6);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow:hidden;';
    wrap.appendChild(box);
    document.body.appendChild(wrap);

    function onKey(e) {
      if (e.key === 'Escape' || e.keyCode === 27) {
        e.preventDefault(); e.stopPropagation();
        closeModal();
      }
    }
    function closeModal() {
      document.removeEventListener('keydown', onKey, true);
      if (wrap.parentElement) wrap.parentElement.removeChild(wrap);
    }
    document.addEventListener('keydown', onKey, true);
    wrap.addEventListener('mousedown', function (e) { if (e.target === wrap) closeModal(); });

    var head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid #343434;flex:0 0 auto;';
    var title = document.createElement('div');
    title.className = 'zmp-title';
    title.style.cssText = 'font-size:15px;font-weight:600;flex:1 1 auto;min-width:0;';
    title.textContent = '选择要同步的模型';
    var provLabel = document.createElement('span');
    provLabel.textContent = '供应商';
    provLabel.style.cssText = 'color:#9a9a9a;font-size:12px;flex:0 0 auto;';
    var provSel = document.createElement('select');
    provSel.style.cssText = 'background:#2c2c2c;color:#e6e6e6;border:1px solid #444;border-radius:6px;padding:4px 6px;font:inherit;max-width:300px;min-width:120px;flex:0 1 auto;';
    var close = document.createElement('button');
    close.type = 'button'; close.textContent = '×';
    close.style.cssText = 'background:transparent;border:0;color:#aaa;font-size:20px;cursor:pointer;line-height:1;padding:0 4px;flex:0 0 auto;';
    close.addEventListener('click', closeModal);
    head.appendChild(title); head.appendChild(provLabel); head.appendChild(provSel); head.appendChild(close);
    box.appendChild(head);

    var bar = document.createElement('div');
    bar.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid #343434;flex:0 0 auto;';
    var bAll = mkSmall('全选'), bNone = mkSmall('清空'), bNew = mkSmall('仅选新模型');
    var search = document.createElement('input');
    search.placeholder = '搜索模型名称...';
    search.style.cssText = 'flex:1 1 auto;min-width:120px;background:#2b2b2b;border:1px solid #444;border-radius:6px;padding:5px 8px;color:#e6e6e6;font:inherit;outline:none;';
    bar.appendChild(search); bar.appendChild(bAll); bar.appendChild(bNone); bar.appendChild(bNew);
    box.appendChild(bar);

    var list = document.createElement('div');
    list.style.cssText = 'flex:1 1 auto;overflow:auto;padding:6px 10px;min-height:120px;';
    box.appendChild(list);

    var note = document.createElement('div');
    note.style.cssText = 'padding:8px 16px;border-top:1px solid #2f2f2f;color:#8f8f8f;font-size:11.5px;line-height:1.6;flex:0 0 auto;';
    note.textContent = '默认跟随当前打开的供应商，可在上方“供应商”手动切换。仅新增写入，已有显式配置不会被覆盖；未匹配到目录的模型保持 ZCode 默认值。';
    box.appendChild(note);

    var foot = document.createElement('div');
    foot.style.cssText = 'display:flex;align-items:center;gap:10px;padding:12px 16px;border-top:1px solid #343434;flex:0 0 auto;';
    var footLeft = document.createElement('div');
    footLeft.style.cssText = 'flex:1 1 auto;display:flex;flex-direction:column;gap:4px;min-width:0;';
    var count = document.createElement('div');
    count.style.cssText = 'color:#aaa;font-size:12px;';
    var syncLabel = document.createElement('label');
    syncLabel.style.cssText = 'display:flex;align-items:center;gap:6px;color:#9a9a9a;font-size:12px;cursor:pointer;user-select:none;white-space:nowrap;';
    syncLabel.title = '勾选后按当前勾选结果同步：该供应商下已添加但未勾选的模型会被移除';
    var chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.style.cssText = 'margin:0;cursor:pointer;';
    syncLabel.appendChild(chk);
    syncLabel.appendChild(document.createTextNode('移除未勾选的已有模型'));
    footLeft.appendChild(count);
    footLeft.appendChild(syncLabel);
    var bCancel = mkSmall('取消');
    var bApply = document.createElement('button');
    bApply.type = 'button'; bApply.textContent = '确认添加并保存';
    bApply.style.cssText = 'padding:8px 16px;border-radius:8px;border:0;background:#fff;color:#111;font:inherit;font-weight:600;cursor:pointer;flex:0 0 auto;';
    bCancel.addEventListener('click', closeModal);
    foot.appendChild(footLeft); foot.appendChild(bCancel); foot.appendChild(bApply);
    box.appendChild(foot);

    function mkSmall(label) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = label;
      b.style.cssText = 'padding:4px 10px;border-radius:6px;border:1px solid #444;background:#2a2a2a;color:#ddd;font:inherit;font-size:12px;cursor:pointer;';
      return b;
    }

    function filteredModels() {
      var q = (search.value || '').trim().toLowerCase();
      if (!q) return st.models;
      return st.models.filter(function (m) { return m.id.toLowerCase().indexOf(q) >= 0; });
    }

    function selectedIds() {
      return st.models.filter(function (m) { return st.selected[m.id]; }).map(function (m) { return m.id; });
    }

    function setTitle() {
      var newCount = st.models.filter(function (m) { return m['new']; }).length;
      var q = (search.value || '').trim();
      if (st.loading) {
        title.textContent = '正在拉取模型列表…';
      } else if (q) {
        title.textContent = '选择要同步的模型（筛选 ' + filteredModels().length + ' / 共 ' + st.models.length + ' 个，待添加新模型 ' + newCount + ' 个）';
      } else {
        title.textContent = '选择要同步的模型（共 ' + st.models.length + ' 个，待添加新模型 ' + newCount + ' 个）';
      }
      bNew.textContent = '仅选新模型 (' + newCount + ')';
      bAll.textContent = q ? '全选筛选' : '全选';
      bNone.textContent = q ? '清空筛选' : '清空';
    }

    function updateFoot() {
      var n = selectedIds().length;
      if (st.footMsg) {
        count.textContent = st.footMsg;
        count.style.color = st.footErr ? '#ff7b7b' : '#9a9a9a';
      } else {
        count.textContent = '已选 ' + n + ' / ' + st.models.length + ' 个模型' + (chk.checked ? '（同步模式：未勾选的已有模型将被移除）' : '');
        count.style.color = '#aaa';
      }
      bApply.textContent = (chk.checked ? '确认同步并保存' : '确认添加并保存') + (n ? ' (' + n + ')' : '');
      bApply.disabled = n === 0;
      bApply.style.opacity = n ? '1' : '.45';
      bApply.style.cursor = n ? 'pointer' : 'not-allowed';
    }

    function showErr(msg, retryFn) {
      list.textContent = '';
      var d = document.createElement('div');
      d.style.cssText = 'padding:24px;color:#ff7b7b;text-align:center;white-space:pre-wrap;';
      d.textContent = msg;
      list.appendChild(d);
      if (retryFn) {
        var rb = mkSmall('重试');
        rb.style.marginTop = '12px';
        rb.addEventListener('click', function () { retryFn(); });
        var holder = document.createElement('div');
        holder.style.textAlign = 'center';
        holder.appendChild(rb);
        list.appendChild(holder);
      }
      title.textContent = '选择要同步的模型';
      bNew.textContent = '仅选新模型';
      bAll.textContent = '全选';
      bNone.textContent = '清空';
      count.textContent = '';
      bApply.disabled = true;
      bApply.style.opacity = '.45';
      bApply.style.cursor = 'not-allowed';
    }

    function render() {
      st.footMsg = '';
      setTitle();
      var rows = filteredModels();
      list.textContent = '';
      if (st.loading) {
        var d0 = document.createElement('div');
        d0.style.cssText = 'padding:24px;color:#aaa;text-align:center;';
        d0.textContent = '正在请求供应商 /models 并匹配能力目录…';
        list.appendChild(d0);
      } else if (!st.models.length) {
        var d1 = document.createElement('div');
        d1.style.cssText = 'padding:24px;color:#aaa;text-align:center;';
        d1.textContent = '没有模型（或拉取失败）。';
        list.appendChild(d1);
      } else if (!rows.length) {
        var d2 = document.createElement('div');
        d2.style.cssText = 'padding:24px;color:#aaa;text-align:center;';
        d2.textContent = '没有匹配搜索条件的模型。';
        list.appendChild(d2);
      }
      rows.forEach(function (m) {
        var row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:8px;cursor:pointer;';
        row.addEventListener('mouseenter', function () { row.style.background = '#2b2b2b'; });
        row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
        var cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = !!st.selected[m.id];
        cb.addEventListener('change', function () { if (cb.checked) st.selected[m.id] = true; else delete st.selected[m.id]; st.footMsg = ''; updateFoot(); });
        var name = document.createElement('span');
        name.style.cssText = 'flex:1 1 auto;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;word-break:break-all;';
        name.textContent = m.id;
        var meta = document.createElement('span');
        meta.style.cssText = 'flex:0 0 auto;color:#9a9a9a;font-size:12px;white-space:nowrap;';
        var bits = [];
        if (m.contextWindow) bits.push('上下文 ' + fmtSize(m.contextWindow));
        if (m.maxOutputTokens) bits.push('输出 ' + fmtSize(m.maxOutputTokens));
        if (m.supportsImage) bits.push('图');
        meta.textContent = bits.join(' · ');
        row.appendChild(cb); row.appendChild(name); row.appendChild(meta);
        var tag = document.createElement('span');
        tag.textContent = m['new'] ? '新模型' : '已存在';
        tag.style.cssText = m['new']
          ? 'flex:0 0 auto;font-size:11px;color:#3dd68c;border:1px solid rgba(61,214,140,.5);border-radius:4px;padding:1px 5px;'
          : 'flex:0 0 auto;font-size:11px;color:#8a8a8a;border:1px solid rgba(138,138,138,.45);border-radius:4px;padding:1px 5px;';
        row.appendChild(tag);
        list.appendChild(row);
      });
      updateFoot();
    }

    function loadSync() {
      if (!st.provider) return showErr('没有可用的自定义供应商（检查 provider_config）');
      var mySeq = ++st.seq;
      st.loading = true; st.models = []; st.selected = {};
      render();
      api('/sync?provider=' + encodeURIComponent(st.provider), {}, 90000)
        .then(function (res) {
          if (mySeq !== st.seq) return;
          st.loading = false;
          if (!res || !res.ok) return showErr('拉取失败：' + ((res && res.error) || 'unknown'), loadSync);
          st.models = res.models || [];
          st.models.forEach(function (m) { st.selected[m.id] = true; });
          render();
        })
        .catch(function (e) {
          if (mySeq !== st.seq) return;
          st.loading = false;
          showErr('请求失败：' + ((e && e.message) || String(e)), loadSync);
        });
    }

    function fillProviders() {
      provSel.textContent = '';
      st.providers.forEach(function (p) {
        var o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.name + '（' + p.id + '）';
        o.title = p.baseUrl || '';
        provSel.appendChild(o);
      });
      if (st.provider) provSel.value = st.provider;
    }

    function initState() {
      st.loading = true; st.models = []; st.selected = {};
      render();
      api('/state', {}, 15000).then(function (s) {
        if (!s || !s.ok) {
          st.loading = false;
          return showErr('读取供应商配置失败：' + ((s && s.error) || 'unknown'), initState);
        }
        st.providers = s.providers || [];
        var usable = st.providers.filter(function (p) { return p.baseUrl && p.hasKey; });
        if (!usable.length) usable = st.providers.filter(function (p) { return p.baseUrl; });
        if (usable.length) st.providers = usable;
        if (!st.providers.length) {
          st.loading = false;
          return showErr('没有可用的自定义供应商（检查 provider_config）', initState);
        }
        // 打开时自动识别当前页面正在查看的供应商（临时隐藏弹窗，避免弹窗文本干扰识别）
        var oldDisplay = wrap.style.display;
        wrap.style.display = 'none';
        var cur = null;
        try { cur = detectProvider(st.providers); } finally { wrap.style.display = oldDisplay; }
        st.provider = (cur || st.providers[0] || {}).id || '';
        fillProviders();
        loadSync();
      }).catch(function (e) {
        st.loading = false;
        showErr('本地桥接服务不可用（' + ((e && e.message) || String(e)) + '）；请确认 ZCode 已重启加载注入', initState);
      });
    }

    provSel.addEventListener('change', function () { st.provider = provSel.value; loadSync(); });
    bAll.addEventListener('click', function () { filteredModels().forEach(function (m) { st.selected[m.id] = true; }); st.footMsg = ''; render(); });
    bNone.addEventListener('click', function () { filteredModels().forEach(function (m) { delete st.selected[m.id]; }); st.footMsg = ''; render(); });
    bNew.addEventListener('click', function () {
      var rows = filteredModels();
      var q = (search.value || '').trim();
      if (!q) st.selected = {};
      else rows.forEach(function (m) { delete st.selected[m.id]; });
      rows.forEach(function (m) { if (m['new']) st.selected[m.id] = true; });
      st.footMsg = '';
      render();
    });
    search.addEventListener('input', function () { st.footMsg = ''; render(); });
    chk.addEventListener('change', function () { st.footMsg = ''; updateFoot(); });
    bApply.addEventListener('click', function () {
      var ids = selectedIds();
      if (!ids.length) return;
      bApply.disabled = true; bApply.textContent = '正在保存…';
      api('/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: st.provider, models: ids, replace: !!chk.checked }),
      }, 120000).then(function (res) {
        if (!res || !res.ok) {
          st.footMsg = '保存失败：' + ((res && res.error) || 'unknown');
          st.footErr = true;
          bApply.disabled = false;
          updateFoot();
          return;
        }
        count.textContent = '已保存，正在刷新页面（如未生效请重启 ZCode）…';
        count.style.color = '#3dd68c';
        setTimeout(function () { try { location.reload(); } catch (e) {} }, 700);
      }).catch(function (e) {
        st.footMsg = '保存请求失败：' + ((e && e.message) || String(e));
        st.footErr = true;
        bApply.disabled = false;
        updateFoot();
      });
    });

    initState();
  }

  var ensureTimer = null;
  function scheduleEnsure() {
    if (ensureTimer) return;
    ensureTimer = setTimeout(function () { ensureTimer = null; ensureButton(); }, 80);
  }
  var mo = new MutationObserver(scheduleEnsure);
  mo.observe(document.documentElement, { childList: true, subtree: true });
  setInterval(ensureButton, 1500);
  ensureButton();
})();
