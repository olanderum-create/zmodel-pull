'use strict';
/* zmodel-pull 启动注入：常驻本地桥接服务 + 给每个 ZCode 窗口注入设置页按钮脚本。
   由 app.asar 的 out/main/index.js 尾部 dynamic import 加载；任何异常都不影响 ZCode 启动。 */
(function () {
  try {
    var path = require('path');
    var fs = require('fs');
    var crypto = require('crypto');
    var injectDir = __dirname;
    var overlaySrc = fs.readFileSync(path.join(injectDir, 'zmodel-overlay.js'), 'utf8');
    var srv = require(path.join(injectDir, 'zmodel-server.cjs'));
    var electron = require('electron');
    var app = electron.app;
    var BrowserWindow = electron.BrowserWindow;
    if (!app || !BrowserWindow) return;

    // 每次启动随机生成，仅随注入脚本传给当前窗口页面，本地桥接接口用它鉴权
    var token = crypto.randomBytes(24).toString('hex');
    var seen = new WeakSet();

    function injectWindow(win) {
      try {
        if (!win || win.isDestroyed()) return;
        var wc = win.webContents;
        if (!wc || seen.has(wc)) return;
        seen.add(wc);
        var run = function () {
          try {
            var p = wc.executeJavaScript('window.__ZMODEL_TOKEN__=' + JSON.stringify(token) + ';\n' + overlaySrc, true);
            if (p && p.catch) p.catch(function () {});
          } catch (e) {}
        };
        wc.on('did-finish-load', run);
        wc.on('did-navigate-in-page', run);
        if (!wc.isLoading || !wc.isLoading()) run();
      } catch (e) {}
    }

    var started = false;
    function boot() {
      if (started) return;
      started = true;
      try {
        srv.startServer({ port: 47851, token: token }).then(function (r) {
          if (r && r.ok === false) console.warn('[zmodel-pull] server listen failed');
        }).catch(function () {});
      } catch (e) {}
      try { BrowserWindow.getAllWindows().forEach(injectWindow); } catch (e) {}
      try { app.on('browser-window-created', function (_e, w) { injectWindow(w); }); } catch (e) {}
    }

    if (app.isReady && app.isReady()) boot();
    else app.whenReady().then(boot).catch(function () {});
  } catch (e) {
    /* never break ZCode startup */
  }
})();
