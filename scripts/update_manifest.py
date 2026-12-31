#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发布前更新 plugins/zmodel-pull/.zcode-plugin/plugin.json 的 packageLayout.files。

用法: python scripts/update_manifest.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGIN = ROOT / "plugins" / "zmodel-pull"
MANIFEST = PLUGIN / ".zcode-plugin" / "plugin.json"
SKIP_DIRS = {"__pycache__", ".git"}
SKIP_SUFFIX = (".pyc", ".log", ".zmodel-new", ".pid", ".tmp")
SKIP_NAMES = {"local-config.json", "Thumbs.db", ".DS_Store"}


def collect():
    files = ["LICENSE", "marketplace.json"]
    for p in sorted(PLUGIN.rglob("*")):
        if not p.is_file():
            continue
        parts = p.relative_to(ROOT).parts
        if any(part in SKIP_DIRS or part.startswith("backup-") for part in parts):
            continue
        if p.name in SKIP_NAMES or p.name.endswith(SKIP_SUFFIX) or ".bak" in p.name:
            continue
        files.append(p.relative_to(ROOT).as_posix())
    out, seen = [], set()
    for f in files:
        if f not in seen:
            seen.add(f)
            out.append(f)
    return out


def main():
    doc = json.loads(MANIFEST.read_text(encoding="utf-8"))
    files = collect()
    doc["packageLayout"] = {"schemaVersion": 1, "files": files}
    MANIFEST.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("updated packageLayout.files:", len(files))


if __name__ == "__main__":
    main()
