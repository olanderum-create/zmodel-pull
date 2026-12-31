#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""后台 watcher：由 SessionStart hook 在 ZCode 运行中无法替换 app.asar 时拉起。
独立进程轮询尝试 os.replace(app.asar.zmodel-new -> app.asar)，ZCode 完全退出、
文件锁释放后自动完成替换，写日志 pending_apply.log。"""
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOG = HERE / "pending_apply.log"


def log(msg):
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    except Exception:
        pass


def main():
    asar = ""
    if len(sys.argv) > 1:
        asar = sys.argv[1].strip()
    if not asar:
        asar = (os.environ.get("ZMODEL_WATCH_ASAR") or "").strip()
    if not asar:
        log("missing asar argument / ZMODEL_WATCH_ASAR")
        return 1
    asar = Path(asar)
    new = Path(str(asar) + ".zmodel-new")
    lock = Path(str(asar) + ".zmodel-watcher.pid")
    try:
        lock.write_text(str(os.getpid()), encoding="utf-8")
    except Exception:
        pass
    log("watcher started pid=%d asar=%s" % (os.getpid(), asar))
    try:
        while True:
            if not new.is_file():
                log("pending .zmodel-new missing, exit")
                return 1
            try:
                os.replace(str(new), str(asar))
                log("REPLACED OK -> %s" % asar)
                return 0
            except OSError:
                time.sleep(1.0)
    finally:
        try:
            if lock.is_file() and lock.read_text(encoding="utf-8").strip() == str(os.getpid()):
                lock.unlink()
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
