#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SessionStart hook：stdin 读取 hook 入参，stdout 只输出 hook 协议 JSON。
检查 ZCode app.asar 是否已注入当前插件目录的 inject-main.cjs；未注入或路径过期时自动
注入/修复（ZCode 运行中改不了则排定后台 watcher，等完全退出后自动替换）。
任何异常都转成合法 JSON，绝不影响会话；Python < 3.8 非零退出让 hooks.json 回退下一解释器。"""
import contextlib
import json
import sys
import threading
from pathlib import Path

if sys.version_info < (3, 8):
    sys.stderr.write("[zmodel-pull] Python 3.8+ required\n")
    sys.exit(9)

PLUGIN_ROOT = Path(__file__).resolve().parent.parent


def _read_stdin(timeout=2.0):
    """消费 hook 入参 JSON（不阻塞超过 timeout 秒）。"""
    result = {"raw": ""}

    def pump():
        try:
            result["raw"] = sys.stdin.read()
        except Exception:
            pass

    t = threading.Thread(target=pump, daemon=True)
    t.start()
    t.join(timeout)
    return result["raw"]


def main():
    _read_stdin()
    out = {"suppressOutput": True}
    status = ""
    try:
        sys.path.insert(0, str(PLUGIN_ROOT))
        import patch_asar as pa
        with contextlib.redirect_stdout(sys.stderr):
            res = pa.auto_install()
        res = res or {}
        status = res.get("status") or ""
        if status == "installed":
            msg = "zmodel-pull 注入已更新：请完全退出 ZCode（托盘右键退出）并重新打开后生效。"
        elif status == "pending":
            msg = "zmodel-pull 已排定注入：完全退出 ZCode 后会自动完成替换，再重新打开即可（关闭窗口不等于退出）。"
        elif status == "failed":
            msg = "zmodel-pull 自动注入失败：" + str(res.get("message") or "未知错误") + "。请重启 ZCode 重试。"
        else:
            msg = ""
        if msg:
            out["systemMessage"] = msg
            out["hookSpecificOutput"] = {"hookEventName": "SessionStart", "additionalContext": msg}
        if status in ("failed", "no_asar"):
            print("[zmodel-pull] " + str(res.get("message") or status), file=sys.stderr)
    except Exception as e:  # hook 绝不能抛
        print("[zmodel-pull] hook 自检失败（已忽略）：%s" % e, file=sys.stderr)
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    main()
