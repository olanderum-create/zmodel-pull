#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""zmodel-pull asar 注入器（在 ZCode 模型设置页增加「⚡ 拉取模型」按钮）

用法:
  python patch_asar.py status   [--asar PATH]
  python patch_asar.py build    [--asar PATH]   # 备份 app.asar + 生成 app.asar.zmodel-new（不替换）
  python patch_asar.py install  [--asar PATH]   # 备份 app.asar 并注入（需先完全退出 ZCode）
  python patch_asar.py restore  [--asar PATH]   # 用 app.asar.bak-zmodel 还原

--asar 可填 app.asar 路径、ZCode.exe 路径或 ZCode 安装目录；不填时自动探测：
  环境变量 ZMODEL_ASAR / ZCODE_ASAR → local-config.json → 注册表卸载项 → 常见安装位置 → 快捷方式。

原理: 在 asar 的 out/main/index.js 末尾追加 dynamic import(.../inject-main.cjs) 一行；
      修改该文件条目 size/offset/integrity 并追加数据；其它条目不变（header JSON 对齐填充）。
      注意 asar 头里的 JSON 按 4 字节对齐，数据区起点为 8 + b（= 16 + align4(d)）。
"""
import argparse
import copy
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOCAL_CONFIG = HERE / "local-config.json"
INJECT_MAIN = HERE / "inject-main.cjs"
MARK = "zmodel-pull-inject"
MAIN_ENTRY = "out/main/index.js"
BLOCK = 4194304


def inject_line():
    """生成追加到 main index.js 末尾的注入行（路径按当前项目目录动态生成）。"""
    uri = INJECT_MAIN.as_uri()
    return "\n;import(" + json.dumps(uri, ensure_ascii=False) + ").then(function(){return null;},function(){return null;});\n"


def read_local_config():
    try:
        with open(LOCAL_CONFIG, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def write_local_config(updates):
    cfg = read_local_config()
    cfg.update({k: v for k, v in updates.items() if v})
    cfg["updated_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    try:
        with open(LOCAL_CONFIG, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    except Exception as e:
        print("WARN 写 local-config.json 失败:", e)


# ── 探测 ZCode 安装位置 ──────────────────────────────────────

def _dedupe(items):
    out, seen = [], set()
    for x in items:
        if not x:
            continue
        k = os.path.normcase(os.path.abspath(str(x)))
        if k not in seen:
            seen.add(k)
            out.append(str(x))
    return out


def _reg_roots():
    roots = []
    try:
        import winreg
    except Exception:
        return roots
    subs = [
        (winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    for hive, sub in subs:
        try:
            k = winreg.OpenKey(hive, sub)
        except OSError:
            continue
        try:
            count = winreg.QueryInfoKey(k)[0]
        except OSError:
            continue
        for i in range(count):
            try:
                name = winreg.EnumKey(k, i)
                sk = winreg.OpenKey(k, name)
                vals = {}
                for j in range(winreg.QueryInfoKey(sk)[1]):
                    vn, vv, _ = winreg.EnumValue(sk, j)
                    if vn in ("DisplayName", "DisplayIcon", "InstallLocation", "UninstallString"):
                        vals[vn] = str(vv or "")
                blob = " ".join(vals.values()).lower()
                if "zcode" not in blob:
                    continue
                for key in ("InstallLocation", "DisplayIcon", "UninstallString"):
                    raw = vals.get(key, "").strip().strip('"')
                    if not raw:
                        continue
                    p = Path(raw)
                    if p.is_file() or raw.lower().endswith((".exe", ".ico")):
                        p = p.parent
                    for cand in (p, p.parent):
                        if (cand / "resources" / "app.asar").is_file():
                            roots.append(str(cand))
            except OSError:
                pass
    return _dedupe(roots)


def _desktop_lnk_roots():
    if os.name != "nt":
        return []
    roots = []
    try:
        import subprocess
        paths = []
        for base in {os.environ.get("USERPROFILE", ""), os.environ.get("PUBLIC", "")}:
            if not base:
                continue
            for sub in ("Desktop", "桌面"):
                d = Path(base) / sub
                if d.is_dir():
                    paths += list(d.glob("*.lnk"))
        sm = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs"
        if sm.is_dir():
            paths += list(sm.rglob("*.lnk"))
        paths = [p for p in paths if "zcode" in p.name.lower()]
        if not paths:
            return []
        cmd = ["$ws = New-Object -ComObject WScript.Shell"]
        for p in paths[:10]:
            s = str(p).replace("'", "''")
            cmd.append("try { $ws.CreateShortcut('%s').TargetPath } catch {}" % s)
        r = subprocess.run(["powershell", "-NoProfile", "-Command", "; ".join(cmd)],
                           capture_output=True, text=True, timeout=20, encoding="utf-8", errors="ignore")
        for line in (r.stdout or "").splitlines():
            line = line.strip().strip('"')
            if line.lower().endswith("zcode.exe") and Path(line).is_file():
                roots.append(str(Path(line).parent))
    except Exception:
        pass
    return _dedupe(roots)


def _common_roots():
    roots = []
    for var in ("ZCODE_INSTALL_DIR", "ZCODE_APP_DIR"):
        v = os.environ.get(var)
        if v:
            roots.append(v)
    local = os.environ.get("LOCALAPPDATA", "")
    bases = [
        os.path.join(local, "Programs") if local else "",
        os.environ.get("PROGRAMFILES", ""),
        os.environ.get("PROGRAMFILES(X86)", ""),
    ]
    for base in bases:
        if not base:
            continue
        roots += [os.path.join(base, "ZCode"), os.path.join(base, "zcode"), base]
    for d in os.environ.get("PATH", "").split(os.pathsep):
        if d and os.path.isfile(os.path.join(d, "ZCode.exe")):
            roots.append(d)
    return _dedupe(roots)


def resolve_asar(value):
    """把 app.asar / ZCode.exe / 安装目录 统一解析成 app.asar 路径。"""
    if not value:
        return None
    raw = str(value).strip().strip('"')
    p = Path(os.path.expandvars(os.path.expanduser(raw)))
    if p.is_file():
        if p.name.lower() == "app.asar":
            return p.resolve()
        if p.name.lower() == "zcode.exe":
            c = p.parent / "resources" / "app.asar"
            return c.resolve() if c.is_file() else None
        return None
    if p.is_dir():
        for c in (p / "resources" / "app.asar", p / "app.asar", p.parent / "resources" / "app.asar"):
            if c.is_file():
                return c.resolve()
    return None


def find_asar(explicit=None):
    """返回 (asar Path 或 None, 来源说明)。"""
    if explicit:
        a = resolve_asar(explicit)
        return a, "参数 --asar" if a else "指定的路径无效"
    for var in ("ZMODEL_ASAR", "ZCODE_ASAR"):
        v = os.environ.get(var)
        if v:
            a = resolve_asar(v)
            if a:
                return a, "环境变量 " + var
    lc = read_local_config().get("asar")
    if lc:
        a = resolve_asar(lc)
        if a:
            return a, "local-config.json"
    for r in _reg_roots():
        a = resolve_asar(r)
        if a:
            return a, "注册表"
    for r in _common_roots():
        a = resolve_asar(r)
        if a:
            return a, "常见安装位置"
    for r in _desktop_lnk_roots():
        a = resolve_asar(r)
        if a:
            return a, "快捷方式"
    return None, "未找到"


# ── asar 读写 ────────────────────────────────────────────────

def parse_header(path):
    with open(path, 'rb') as f:
        hdr16 = f.read(16)
        a, b, c, d = struct.unpack('<4I', hdr16)
        js = f.read(d)
        j = json.loads(js.decode('utf-8'))
    # Chromium Pickle 格式：b = header pickle 总长；JSON 字符串按 4 字节对齐后才是数据区
    aligned = (d + 3) & ~3
    base = 8 + b
    if base != 16 + aligned:
        raise SystemExit("ERR asar header 结构异常: b=%d d=%d base=%d aligned_base=%d" % (b, d, base, 16 + aligned))
    return hdr16, d, js, j, base


def find_entry(j, path=MAIN_ENTRY):
    node = j
    for part in path.split('/'):
        node = node['files'][part]
    return node


def make_integrity(data):
    return {
        "algorithm": "SHA256",
        "hash": hashlib.sha256(data).hexdigest(),
        "blockSize": BLOCK,
        "blocks": [hashlib.sha256(data[i:i + BLOCK]).hexdigest() for i in range(0, len(data), BLOCK)],
    }


def _check_layout(asar):
    try:
        hdr16, d, js, j, base = parse_header(str(asar))
        find_entry(j)
        return True
    except Exception:
        return False


def read_index_bytes(asar):
    hdr16, d, js, j, base = parse_header(str(asar))
    node = find_entry(j)
    with open(asar, 'rb') as f:
        f.seek(base + int(node['offset']))
        return f.read(int(node['size']))


INJECT_LINE_RE = re.compile(
    rb';\s*(?:/\*zmodel-pull-inject\*/\s*)?import\("file:///[^"\r\n]*?/inject-main\.cjs"\)'
    rb'\.then\(function\(\)\{return null;\},function\(\)\{return null;\}\);\s*$'
)


def _has_inject_line(data):
    """index.js 末尾是否是本插件的注入行（不依赖注入路径里的目录名）。"""
    try:
        if isinstance(data, str):
            data = data.encode('utf-8', 'ignore')
        return bool(INJECT_LINE_RE.search(data))
    except Exception:
        return False


def _strip_inject_lines(data):
    """去掉 index.js 末尾所有旧的注入行（用于从已注入 asar 自愈重注入）。"""
    if isinstance(data, str):
        data = data.encode('utf-8', 'ignore')
    removed = False
    while True:
        m = INJECT_LINE_RE.search(data)
        if not m:
            break
        start = m.start()
        if start > 0 and data[start - 1:start] == b'\n':
            start -= 1
        data = data[:start] + data[m.end():]
        removed = True
    return data, removed


def injected_state(asar):
    """current=注入行与当前插件路径一致 / stale=存在旧注入行 / none / unreadable。"""
    try:
        data = read_index_bytes(asar)
    except Exception:
        return "unreadable"
    if not _has_inject_line(data):
        return "none"
    return "current" if data.endswith(inject_line().encode('utf-8')) else "stale"


def is_patched(asar):
    return injected_state(asar) in ("current", "stale")


def _same_file(a, b):
    try:
        sa, sb = os.stat(a), os.stat(b)
    except OSError:
        return False
    return sa.st_size == sb.st_size and abs(sa.st_mtime - sb.st_mtime) <= 2


def build_new(source_asar, out_asar=None):
    source_asar = str(source_asar)
    out_asar = str(out_asar or source_asar)
    hdr16, d, js, j, base = parse_header(source_asar)
    size_orig = os.path.getsize(source_asar)
    data_len = size_orig - base
    node = find_entry(j)
    old_off = int(node['offset'])
    old_size = int(node['size'])
    if old_off + old_size > data_len:
        raise SystemExit("ERR asar offset 越界")
    with open(source_asar, 'rb') as f:
        f.seek(base + old_off)
        old_bytes = f.read(old_size)
    clean_bytes, _stripped = _strip_inject_lines(old_bytes)
    line_bytes = inject_line().encode('utf-8')
    new_bytes = clean_bytes + line_bytes
    new_node = copy.deepcopy(node)
    new_node['size'] = len(new_bytes)
    new_node['offset'] = str(data_len)  # 相对 base
    new_node['integrity'] = make_integrity(new_bytes)
    # 修改原 JSON（保持其它条目不变）
    j2 = copy.deepcopy(j)
    n2 = find_entry(j2)
    n2.clear(); n2.update(new_node)
    new_js = json.dumps(j2, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(new_js) > d:
        raise SystemExit("ERR header JSON 变长 %d > %d，无法等长填充" % (len(new_js), d))
    aligned = (d + 3) & ~3
    new_js = new_js + b' ' * (aligned - len(new_js))  # 补齐到 4 字节对齐，保持 b/c 不变
    new_path = out_asar + '.zmodel-new'
    with open(new_path, 'wb') as out:
        out.write(hdr16)
        out.write(new_js)
        with open(source_asar, 'rb') as f:
            f.seek(base)
            rem = data_len
            while rem > 0:
                chunk = f.read(min(8 * 1024 * 1024, rem))
                if not chunk:
                    raise SystemExit("ERR 原 asar 读取截断")
                out.write(chunk)
                rem -= len(chunk)
        out.write(new_bytes)
    print("BUILT %s (%d bytes, +%d)" % (new_path, os.path.getsize(new_path), len(line_bytes)))
    return new_path


def _log(m):
    try:
        with open(HERE / "patch_asar.log", "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), m))
    except Exception:
        pass


def _save_local(asar):
    updates = {"asar": str(asar), "python": sys.executable}
    try:
        from zmodel_pull import pick_provider_config
        updates["provider_config"] = pick_provider_config()
    except Exception:
        pass
    write_local_config(updates)


def do_install(explicit_asar=None, only_build=False):
    asar, how = find_asar(explicit_asar)
    if not asar:
        raise SystemExit(
            "ERR 未找到 ZCode 的 app.asar。\n"
            "  请设置环境变量 ZCODE_ASAR 指向 ...\\ZCode\\resources\\app.asar，\n"
            "  或运行: python patch_asar.py install --asar \"<app.asar 或 ZCode 安装目录>\"")
    asar = Path(asar)
    if not _check_layout(asar):
        raise SystemExit("ERR %s 不是可识别的 ZCode asar（缺少 %s），版本可能不兼容" % (asar, MAIN_ENTRY))
    bak = Path(str(asar) + ".bak-zmodel")
    patched = is_patched(asar)
    if patched:
        data = read_index_bytes(asar)
        if data.endswith(inject_line().encode('utf-8')):
            print("已注入且注入路径一致，跳过:", asar)
            _save_local(asar)
            return
        # 注入路径变化（移动了项目目录/插件更新）或旧版本注入：优先从未注入备份重建，备份不可用时从当前包清理旧注入行自愈
        if bak.is_file() and not is_patched(bak):
            print("检测到旧注入路径，基于未注入备份重新注入…")
            source = bak
        else:
            print("检测到旧注入路径，将从当前包清理旧注入行后重新注入…")
            source = asar
    else:
        # 未注入：备份缺失、被污染或备份是旧版本（ZCode 更新过）时刷新备份
        if (not bak.is_file()) or is_patched(bak) or not _same_file(asar, bak):
            try:
                shutil.copy2(asar, bak)
                print("BACKUP →", bak)
            except OSError as e:
                raise SystemExit("ERR 备份 app.asar 失败（请先完全退出 ZCode）: %s" % e)
        source = asar
    new_path = build_new(source, out_asar=str(asar))
    if only_build:
        print("BUILD_ONLY（未替换 app.asar）")
        _save_local(asar)
        return new_path
    try:
        os.replace(new_path, asar)
        print("INSTALLED → %s（需完全退出并重开 ZCode 生效）" % asar)
        _log("INSTALLED %s" % asar)
    except OSError as e:
        raise SystemExit("ERR 替换 app.asar 失败（请先完全退出 ZCode 后重试）: %s" % e)
    _save_local(asar)
    return new_path


def _pid_alive(pid):
    if not pid or pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes
            h = ctypes.windll.kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
            if not h:
                return False
            code = ctypes.c_ulong()
            ok = ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(code))
            ctypes.windll.kernel32.CloseHandle(h)
            return bool(ok) and code.value == 259  # STILL_ACTIVE
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _find_pythonw():
    """查找无控制台窗口的 pythonw.exe（避免 watcher 弹出黑色终端窗口）。"""
    try:
        exe = Path(sys.executable)
    except Exception:
        return None
    cands = [exe.with_name("pythonw.exe")]
    p = exe.parent
    for _ in range(6):
        cands.append(p / "pythonw.exe")
        cands.append(p / "python" / "pythonw.exe")
        cands.append(p / "Scripts" / "pythonw.exe")
        p = p.parent
    for c in cands:
        try:
            if c.is_file():
                return str(c)
        except OSError:
            pass
    return None


def _spawn_watcher_wmi(py, script, asar):
    """通过 WMI Win32_Process.Create 启动 watcher：脱离 ZCode 进程树/Job，pythonw 无窗口。"""
    try:
        import base64
        cmdline = '"%s" "%s" "%s"' % (py, script, asar)
        b64 = base64.b64encode(cmdline.encode('utf-16le')).decode('ascii')
        ps = ("$ErrorActionPreference='Stop';"
              "$cmd=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('%s'));"
              "$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$cmd};"
              "if ($r.ReturnValue -ne 0) { exit 1 }" % b64)
        r = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=25, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000))
        return r.returncode == 0
    except Exception as e:
        _log("WMI_WATCHER_FAILED: %s" % e)
        return False


def start_pending_watcher(asar):
    """拉起独立后台进程 pending_apply.py，等 ZCode 退出后把 .zmodel-new 替换为 app.asar。
    Windows 上优先通过 WMI 创建进程（脱离 ZCode 的进程树/Job，pythonw 无窗口），
    避免 ZCode 退出时 watcher 被一起结束或弹出黑色终端。"""
    script = HERE / "pending_apply.py"
    if not script.is_file():
        return False
    lock = Path(str(asar) + ".zmodel-watcher.pid")
    try:
        if lock.is_file():
            pid = int(lock.read_text(encoding="utf-8").strip() or 0)
            if _pid_alive(pid):
                return True
    except Exception:
        pass
    env = dict(os.environ)
    env["ZMODEL_WATCH_ASAR"] = str(asar)
    kwargs = {
        "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
        "close_fds": True, "env": env, "cwd": str(HERE),
    }
    py = sys.executable
    if os.name == "nt":
        pyw = _find_pythonw()
        if pyw:
            py = pyw
        if _spawn_watcher_wmi(py, str(script), str(asar)):
            return True
        # WMI 不可用时的回退：直接无窗口启动（尝试脱离 Job）
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)
        if pyw:
            flags |= getattr(subprocess, "DETACHED_PROCESS", 0x8)
        flags |= getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0x01000000)
        kwargs["creationflags"] = flags
    try:
        subprocess.Popen([py, str(script), str(asar)], **kwargs)
        return True
    except Exception as e:
        try:
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)
            subprocess.Popen([py, str(script), str(asar)], **kwargs)
            return True
        except Exception:
            _log("WATCHER_SPAWN_FAILED: %s" % e)
            return False


def auto_install(explicit_asar=None, spawn_watcher=True):
    """SessionStart hook 用：检查并按需自动注入/修复 app.asar。
    返回 {'status': 'current'|'installed'|'pending'|'failed'|'no_asar', 'message': str}。
    Windows 下 ZCode 运行中通常无法直接替换 app.asar，此时保留 .zmodel-new 并拉起 watcher，
    ZCode 完全退出后自动完成替换。
    """
    asar, how = find_asar(explicit_asar)
    if not asar:
        return {"status": "no_asar", "message": "未找到 ZCode 的 app.asar"}
    asar = Path(asar)
    if not _check_layout(asar):
        return {"status": "failed", "message": "app.asar 结构无法识别（可能不是 ZCode 4.2.x）"}
    state = injected_state(asar)
    if state == "current":
        return {"status": "current"}
    if state == "unreadable":
        return {"status": "failed", "message": "读取 app.asar 失败"}
    bak = Path(str(asar) + ".bak-zmodel")
    if state == "stale":
        if bak.is_file() and not is_patched(bak):
            source = bak
        else:
            source = asar  # 备份缺失/被污染时直接从当前包清理旧注入行后重建（自愈）
    else:  # none：未注入
        if (not bak.is_file()) or is_patched(bak) or not _same_file(asar, bak):
            try:
                shutil.copy2(asar, bak)
            except OSError as e:
                return {"status": "failed", "message": "备份 app.asar 失败（请完全退出 ZCode 后重试）: %s" % e}
        source = asar
    new_path = build_new(source, out_asar=str(asar))
    try:
        os.replace(new_path, asar)
        _log("AUTO_INSTALLED %s" % asar)
        _save_local(asar)
        return {"status": "installed", "message": "已注入，需完全退出并重开 ZCode 生效"}
    except OSError as e:
        if spawn_watcher and os.path.exists(new_path) and start_pending_watcher(asar):
            _save_local(asar)
            _log("PENDING %s (%s)" % (asar, e))
            return {"status": "pending", "message": "已排定注入，完全退出 ZCode 后会自动替换，再重新打开即可"}
        try:
            if os.path.exists(new_path):
                os.remove(new_path)
        except OSError:
            pass
        _log("AUTO_INSTALL_FAILED %s: %s" % (asar, e))
        return {"status": "failed", "message": "替换 app.asar 失败（请完全退出 ZCode 后重试）: %s" % e}


def cmd_status(explicit_asar=None):
    print("项目目录:", HERE)
    print("Python:", sys.executable)
    try:
        from zmodel_pull import pick_provider_config
        print("provider_config:", pick_provider_config())
    except Exception as e:
        print("provider_config: (探测失败: %s)" % e)
    asar, how = find_asar(explicit_asar)
    if not asar:
        print("asar: 未找到（请设置环境变量 ZCODE_ASAR 或使用 --asar）")
        return 1
    print("asar:", asar, "（来源: %s）" % how)
    if not _check_layout(asar):
        print("  [警告] 缺少 %s，可能不是 ZCode 4.2.x 的 asar" % MAIN_ENTRY)
        return 1
    print("size:", os.path.getsize(asar))
    patched = is_patched(asar)
    state = injected_state(asar)
    print("patched:", patched)
    print("inject_state:", state)
    if patched:
        print("inject_path_current:", state == "current")
    bak = str(asar) + ".bak-zmodel"
    print("backup:", os.path.exists(bak), bak)
    print("pending_new:", os.path.exists(str(asar) + ".zmodel-new"))
    _save_local(asar)
    return 0


def cmd_restore(explicit_asar=None):
    asar, how = find_asar(explicit_asar)
    if not asar:
        raise SystemExit(
            "ERR 未找到 ZCode 的 app.asar。\n"
            "  请设置环境变量 ZCODE_ASAR，或运行: python patch_asar.py restore --asar \"<app.asar 或安装目录>\"")
    bak = str(asar) + ".bak-zmodel"
    if not os.path.exists(bak):
        raise SystemExit("ERR 无备份: %s" % bak)
    try:
        shutil.copy2(bak, asar)
        print("RESTORED from %s（需完全退出并重开 ZCode 生效）" % bak)
        _log("RESTORED %s" % asar)
    except OSError as e:
        raise SystemExit("ERR 还原失败（请先完全退出 ZCode）: %s" % e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['status', 'build', 'install', 'restore'])
    ap.add_argument('--asar', default=None, help='app.asar / ZCode.exe / ZCode 安装目录（默认自动探测）')
    a = ap.parse_args()
    if a.cmd == 'status':
        return cmd_status(a.asar)
    if a.cmd == 'build':
        do_install(a.asar, only_build=True)
        return 0
    if a.cmd == 'install':
        do_install(a.asar, only_build=False)
        return 0
    cmd_restore(a.asar)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main() or 0)
    except KeyboardInterrupt:
        sys.exit(130)
