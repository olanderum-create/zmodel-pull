#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""等 ZCode 完全退出后，把 app.asar.zmodel-new 替换到 app.asar（自动注入用）。"""
import os
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from patch_asar import find_asar

# 保留的可选工具：配合 `python patch_asar.py build` 生成的 app.asar.zmodel-new，
# 在 ZCode 完全退出后再替换 app.asar。一般用户直接运行 install.bat 即可，无需用本脚本。
_asar, _how = find_asar(None)
ASAR = str(_asar) if _asar else ''
NEW = (ASAR + '.zmodel-new') if ASAR else ''
LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'apply_on_exit.log')


def log(msg):
    line = '[%s] %s' % (datetime.now().strftime('%Y-%m-%d %H:%M:%S'), msg)
    try:
        open(LOG, 'a', encoding='utf-8').write(line + '\n')
    except Exception:
        pass
    print(line, flush=True)


def main():
    if not ASAR:
        log('cannot locate ZCode app.asar (set ZCODE_ASAR or use patch_asar.py --asar)')
        return 1
    deadline = time.time() + 1800  # 最多等 30 分钟
    log('watcher started; waiting for ZCode to exit (winerror 5 until then)')
    while time.time() < deadline:
        if not os.path.exists(NEW):
            log('pending asar missing, exit')
            return 1
        try:
            os.replace(NEW, ASAR)
            log('REPLACED OK → %s ; you can reopen ZCode now' % ASAR)
            return 0
        except OSError:
            time.sleep(2)
    log('timeout: app.asar still locked; run patch_asar.py install manually after closing ZCode')
    return 2


if __name__ == '__main__':
    sys.exit(main())
