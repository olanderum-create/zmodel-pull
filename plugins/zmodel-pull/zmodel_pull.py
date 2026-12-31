#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""zmodel_pull.py v0.2.0 — 独立版「拉取模型列表 + 连通探测 + 补上下文/输出上限」（仿 ZCodeBox 同名能力，不装它的插件）

用法:
  python zmodel_pull.py list [provider]                 # GET /models 列出自定义供应商模型
  python zmodel_pull.py probe <provider> <model> [--native]   # 最小请求探连通（max_tokens=1）
  python zmodel_pull.py catalog <model>                 # 查 models.dev 目录里的上下文/输出上限
  python zmodel_pull.py enrich <provider> <m1,m2,...>   # 只打印将补的 contextWindow/maxOutputTokens
  python zmodel_pull.py apply <provider> <m1,m2,...> [--replace] [--dry-run]
        # 写回 provider_config: personalModelIds/modelOrder + providerModelRules（enabled + 上下文/输出上限）
        # 写前备份 provider_config.json.bak-zmodel-<时间戳>

配置源: 环境变量 ZCODE_PROVIDER_CONFIG，或自动探测 ZCode 的 provider_config.json
        （local-config.json → setting.json recentProjects → ZCODE_HOME / ZCODE_DATA_BASE_DIR / HOME；
         存在多个时取含可用供应商且最近修改的那个）
目录源: https://models.dev/models.json（缓存 ~/.cache/zmodel-pull/models.json，24h）
只读本机配置，不打印 key；probe 会向供应商发一条最小请求（可能耗少量额度）。
"""
import argparse
import json
import os
import shutil
import ssl
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

def _candidate_provider_configs():
    here = os.path.dirname(os.path.abspath(__file__))
    cands = []
    for var in ("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE",):
        v = os.environ.get(var)
        if v:
            cands.append(v)
    try:
        with open(os.path.join(here, "local-config.json"), encoding="utf-8") as f:
            lc = json.load(f)
        if isinstance(lc, dict) and lc.get("provider_config"):
            cands.append(str(lc["provider_config"]))
    except Exception:
        pass
    zhome = os.environ.get("ZCODE_HOME")
    if zhome:
        cands.append(os.path.join(zhome, "v2", "provider_config.json"))
    base = os.environ.get("ZCODE_DATA_BASE_DIR")
    if base:
        cands.append(os.path.join(base, ".zcode", "v2", "provider_config.json"))
    homes, seen_homes = [], set()
    for var in ("HOME", "USERPROFILE"):
        v = os.environ.get(var)
        if v:
            homes.append(v)
    try:
        homes.append(os.path.expanduser("~"))
    except Exception:
        pass
    for home in homes:
        if not home:
            continue
        hk = os.path.normcase(os.path.abspath(home))
        if hk in seen_homes:
            continue
        seen_homes.add(hk)
        cands.append(os.path.join(home, ".zcode", "v2", "provider_config.json"))
        # ZCode 自定义数据目录时，recentProjects 里会出现 <root>\.zcode\workspace\...
        sp = os.path.join(home, ".zcode", "v2", "setting.json")
        try:
            with open(sp, encoding="utf-8") as f:
                doc = json.load(f)
            for p in doc.get("recentProjects") or []:
                if isinstance(p, str) and ".zcode" in p.lower():
                    idx = p.lower().find(".zcode")
                    root = p[:idx].rstrip("\\/")
                    if root:
                        cands.append(os.path.join(root, ".zcode", "v2", "provider_config.json"))
        except Exception:
            pass
    out, seen = [], set()
    for c in cands:
        if not c:
            continue
        k = os.path.normcase(os.path.abspath(c))
        if k not in seen:
            seen.add(k)
            out.append(c)
    return out


def _cfg_score(path):
    usable, total = 0, 0
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        rules = (((doc.get("config") or {}).get("providerConfigRules") or {}).get("providerRules")) or []
        total = len(rules)
        for r in rules:
            api = ((r.get("config") or {}).get("api") or {})
            if api.get("baseUrl"):
                usable += 1
    except Exception:
        pass
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        mtime = 0
    return (1 if usable > 0 else 0, mtime, usable, total)


def pick_provider_config():
    """存在多个候选时，优先选含可用供应商且最近修改的那个（避免选中旧的空配置）。"""
    if os.environ.get("ZCODE_PROVIDER_CONFIG"):
        return os.environ["ZCODE_PROVIDER_CONFIG"]
    cands = _candidate_provider_configs()
    existing = [c for c in cands if os.path.isfile(c)]
    if existing:
        existing.sort(key=_cfg_score, reverse=True)
        return existing[0]
    return cands[0] if cands else os.path.join(os.path.expanduser("~"), ".zcode", "v2", "provider_config.json")


def default_cfg():
    return pick_provider_config()


DEFAULT_CFG = default_cfg()
CFG = DEFAULT_CFG
CATALOG_URL = "https://models.dev/models.json"
CATALOG_CACHE = os.path.join(os.path.expanduser("~"), ".cache", "zmodel-pull", "models.json")
CATALOG_MAX_AGE = 24 * 3600


def load_doc(path=None):
    path = path or CFG
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        raise SystemExit("ERR 读配置失败 %s: %s" % (path, e))


def providers(doc):
    rules = (((doc.get("config") or {}).get("providerConfigRules") or {}).get("providerRules")) or []
    out = []
    for r in rules:
        c = r.get("config") or {}
        api = c.get("api") or {}
        out.append({
            "id": r.get("providerId"),
            "name": r.get("providerName") or r.get("providerId"),
            "type": api.get("type") or "",
            "base": (api.get("baseUrl") or "").rstrip("/"),
            "key": (c.get("access") or {}).get("apiKey") or "",
            "rule": r,
        })
    return out


def headers_for(p):
    h = {"Accept": "application/json", "User-Agent": "zmodel-pull/0.2"}
    if p["key"]:
        h["Authorization"] = "Bearer " + p["key"]
        h["x-api-key"] = p["key"]
    h["anthropic-version"] = "2023-06-01"
    return h


def http_json(url, headers, timeout=12, data=None):
    req = urllib.request.Request(url, headers=headers, data=data)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
            return r.status, json.loads(r.read().decode("utf-8", "ignore"))
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "ignore")[:200]
        except Exception:
            pass
        return e.code, {"_err": body}
    except Exception as e:
        return 0, {"_err": str(e)[:200]}


def list_urls(p):
    base = p["base"]
    if not base:
        return []
    return [base + "/models"] if base.endswith("/v1") else [base + "/models", base + "/v1/models"]


def model_ids(obj):
    if isinstance(obj, list):
        its = obj
    else:
        its = obj.get("data") if isinstance(obj, dict) else None
        if its is None and isinstance(obj, dict):
            its = obj.get("models")
    out = []
    for m in its or []:
        if isinstance(m, dict):
            mid = m.get("id") or m.get("name") or m.get("model")
            if mid:
                out.append(str(mid))
        elif isinstance(m, str):
            out.append(m)
    return sorted(set(out))


def _err_text(obj, limit=120):
    if isinstance(obj, dict):
        return str(obj.get("_err", obj))[:limit]
    return str(obj)[:limit]


def _fetch_model_ids(p, timeout=20):
    ids, last = [], ("", 0, {})
    for u in list_urls(p):
        st, obj = http_json(u, headers_for(p), timeout=timeout)
        if st == 200:
            ids = model_ids(obj)
            if ids:
                return ids, (u, st, obj)
        last = (u, st, obj)
    return ids, last


def cmd_list(args):
    doc = load_doc()
    for p in providers(doc):
        if args.provider and p["id"] != args.provider:
            continue
        if not p["base"] or not p["key"]:
            print("%-18s %-28s type=%-24s (无 baseUrl/key，跳过)" % (p["id"], (p["name"] or "")[:28], p["type"]))
            continue
        ids, last = _fetch_model_ids(p, timeout=12)
        if ids:
            print("%-18s %-28s type=%-24s %s  HTTP %s  n=%d" % (p["id"], (p["name"] or "")[:28], p["type"], last[0], last[1], len(ids)))
            print("   " + ", ".join(ids))
        else:
            print("%-18s %-28s type=%-24s 拉取失败 HTTP %s %s" % (p["id"], (p["name"] or "")[:28], p["type"], last[1], _err_text(last[2])))


def probe_one(p, model, native=False):
    typ, base = p["type"] or "", p["base"]
    results = []
    if typ == "openai-chat-completions":
        pres = [""] if native or base.endswith("/v1") else ["/v1"]
        for pre in pres:
            url = base + pre + "/chat/completions"
            body = json.dumps({"model": model, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1, "stream": False}).encode()
            st, obj = http_json(url, dict(headers_for(p), **{"Content-Type": "application/json"}), timeout=20, data=body)
            results.append((url, st, obj))
            if st == 200 and isinstance(obj, dict) and (obj.get("choices") or obj.get("id")):
                return True, "%s HTTP 200" % url
    elif typ == "openai-responses":
        pres = [""] if native or base.endswith("/v1") else ["/v1"]
        for pre in pres:
            url = base + pre + "/responses"
            body = json.dumps({"model": model, "input": "hi", "max_output_tokens": 16}).encode()
            st, obj = http_json(url, dict(headers_for(p), **{"Content-Type": "application/json"}), timeout=20, data=body)
            results.append((url, st, obj))
            if st == 200 and isinstance(obj, dict) and (obj.get("output") or obj.get("id")):
                return True, "%s HTTP 200" % url
    else:  # anthropic-messages 或未知
        url = base if base.endswith("/messages") else base.rstrip("/") + "/messages"
        body = json.dumps({"model": model, "max_tokens": 1, "messages": [{"role": "user", "content": "hi"}]}).encode()
        st, obj = http_json(url, dict(headers_for(p), **{"Content-Type": "application/json"}), timeout=20, data=body)
        results.append((url, st, obj))
        if st == 200 and isinstance(obj, dict) and (obj.get("content") or obj.get("id")):
            return True, "%s HTTP 200" % url
    tail = results[-1] if results else ("-", 0, {})
    return False, "%s HTTP %s %s" % (tail[0], tail[1], str(tail[2].get("_err", tail[2]))[:120])


def cmd_probe(args):
    p = next((x for x in providers(load_doc()) if x["id"] == args.provider), None)
    if not p:
        raise SystemExit("ERR 找不到 provider: %s" % args.provider)
    if not p["base"]:
        raise SystemExit("ERR provider 无 baseUrl")
    t0 = time.time()
    ok, detail = probe_one(p, args.model, native=args.native)
    print(("PASS" if ok else "FAIL"), "|", p["id"], "|", args.model, "| %.1fs |" % (time.time() - t0), detail)


# ── models.dev 目录 ────────────────────────────────────────────

def fetch_catalog(refresh=False):
    try:
        if (not refresh) and os.path.exists(CATALOG_CACHE) and (time.time() - os.path.getmtime(CATALOG_CACHE) < CATALOG_MAX_AGE):
            with open(CATALOG_CACHE, encoding="utf-8") as f:
                return json.load(f)
    except Exception:
        pass
    try:
        req = urllib.request.Request(CATALOG_URL, headers={"Accept": "application/json", "User-Agent": "zmodel-pull/0.2"})
        with urllib.request.urlopen(req, timeout=30, context=ssl.create_default_context()) as r:
            data = json.loads(r.read().decode("utf-8", "ignore"))
        try:
            os.makedirs(os.path.dirname(CATALOG_CACHE), exist_ok=True)
            tmp = CATALOG_CACHE + ".tmp-%d" % os.getpid()
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, CATALOG_CACHE)
        except Exception:
            pass
        return data
    except Exception as e:
        try:
            if os.path.exists(CATALOG_CACHE):
                with open(CATALOG_CACHE, encoding="utf-8") as f:
                    return json.load(f)
        except Exception:
            pass
        print("WARN models.dev 目录拉取失败（%s）；将只写列表不补上下文/输出上限" % str(e)[:80], file=sys.stderr)
        return {}


def _norm(s):
    return str(s or "").strip().lower()


def _basenames(model_id):
    raw = _norm(model_id)
    cands = [raw]
    if ":" in raw:
        cands.append(raw.split(":", 1)[1])
    if "/" in raw:
        cands.append(raw.rsplit("/", 1)[1])
    for pre in ("global:", "cn:", "ag-", "au-", "fc-", "oc-", "open-", "cd-", "cd2-", "imported/"):
        for c in list(cands):
            if c.startswith(pre):
                cands.append(c[len(pre):])
    return [c for c in dict.fromkeys(cands) if c]


def catalog_index(catalog):
    idx = {}
    for key, v in (catalog or {}).items():
        if not isinstance(v, dict):
            continue
        names = _basenames(key) + _basenames(v.get("id") or "") + _basenames(v.get("name") or "")
        for n in names:
            if n and n not in idx:
                idx[n] = v
    return idx


def match_catalog(idx, model_id):
    for n in _basenames(model_id):
        if n in idx:
            return idx[n]
    for n in _basenames(model_id):
        if len(n) >= 6:
            for k, v in idx.items():
                if len(k) >= 6 and (k in n or n in k):
                    return v
    return None


def catalog_facts(entry):
    """把 models.dev 条目转成 ZCode 模型 config 片段。"""
    if not entry:
        return {}
    props, ospec = {}, {}
    lim = entry.get("limit") or {}
    if lim.get("context"):
        props["contextWindow"] = int(lim["context"])
    mods = [x.lower() for x in ((entry.get("modalities") or {}).get("input") or [])]
    if "image" in mods:
        props["inputFormat"] = {"supportsImage": True}
    if lim.get("output"):
        ospec["maxOutputTokens"] = {"max": int(lim["output"])}
    return {"properties": props, "optionSpecs": ospec, "reasoning": bool(entry.get("reasoning"))}


def cmd_catalog(args):
    idx = catalog_index(fetch_catalog(refresh=args.refresh))
    e = match_catalog(idx, args.model)
    if not e:
        print("NO_MATCH", args.model)
        return
    f = catalog_facts(e)
    print("MATCH", e.get("id"), "| context:", f["properties"].get("contextWindow"), "| maxOutput:", (f["optionSpecs"].get("maxOutputTokens") or {}).get("max"), "| reasoning:", f["reasoning"])


# ── enrich / apply ────────────────────────────────────────────

def merge_model_config(cfg, facts):
    """只补缺失字段，不覆盖已有显式值（对齐 ZCodeBox 的“不按猜测覆盖”）。"""
    props = cfg.setdefault("properties", {})
    for k, v in (facts.get("properties") or {}).items():
        if k == "inputFormat":
            props.setdefault("inputFormat", {})
            for kk, vv in (v or {}).items():
                props["inputFormat"].setdefault(kk, vv)
        elif k not in props:
            props[k] = v
    for k, v in (facts.get("optionSpecs") or {}).items():
        if k == "maxOutputTokens":
            mo = cfg.setdefault("optionSpecs", {}).setdefault("maxOutputTokens", {})
            if "max" not in mo:
                mo.update(v)
        else:
            cfg.setdefault("optionSpecs", {}).setdefault(k, v)
    return cfg


def cmd_enrich(args):
    p = next((x for x in providers(load_doc()) if x["id"] == args.provider), None)
    if not p:
        raise SystemExit("ERR 找不到 provider: %s" % args.provider)
    idx = catalog_index(fetch_catalog())
    models = [x.strip() for x in args.models.split(",") if x.strip()]
    for m in models:
        e = match_catalog(idx, m)
        if e:
            f = catalog_facts(e)
            print("%-45s -> %-40s ctx=%s out=%s reasoning=%s" % (m, e.get("id"), f["properties"].get("contextWindow"), (f["optionSpecs"].get("maxOutputTokens") or {}).get("max"), f["reasoning"]))
        else:
            print("%-45s -> (models.dev 无匹配，仅写列表)" % m)


def _cleanup_backups(keep=10):
    """只保留最近 N 个 .bak-zmodel-* 备份，避免反复同步堆积。"""
    try:
        import glob
        baks = glob.glob(CFG + ".bak-zmodel-*")
        baks.sort(key=lambda x: os.path.getmtime(x), reverse=True)
        for b in baks[keep:]:
            try:
                os.remove(b)
            except OSError:
                pass
    except Exception:
        pass


def cmd_apply(args):
    doc = load_doc()
    p = next((x for x in providers(doc) if x["id"] == args.provider), None)
    if not p:
        raise SystemExit("ERR 找不到 provider: %s" % args.provider)
    models = [x.strip() for x in args.models.split(",") if x.strip()]
    cat = fetch_catalog()
    idx = catalog_index(cat)
    c = p["rule"].setdefault("config", {})
    old = c.get("personalModelIds") or []
    newlist = models if args.replace else (old + [m for m in models if m not in old])
    c["personalModelIds"] = newlist
    c["modelOrder"] = newlist
    mcr = ((doc.get("config") or {}).get("modelConfigRules") or {}).setdefault("providerModelRules", [])
    added, updated, unmatched = [], [], []
    for m in models:
        entry = next((x for x in mcr if x.get("providerId") == p["id"] and x.get("modelId") == m), None)
        if entry is None:
            entry = {"modelId": m, "providerId": p["id"], "config": {"enabled": True}}
            mcr.append(entry)
            added.append(m)
        else:
            updated.append(m)
            entry.setdefault("config", {}).setdefault("enabled", True)
        e = match_catalog(idx, m)
        if e:
            merge_model_config(entry["config"], catalog_facts(e))
        else:
            unmatched.append(m)
    print("provider=%s 选中=%d 新增模型规则=%d 更新=%d | personalModelIds=%d 个" % (p["id"], len(models), len(added), len(updated), len(newlist)))
    if unmatched:
        print("models.dev 未匹配（只写列表，不补上限）: " + ", ".join(unmatched))
    if args.dry_run:
        print("DRY-RUN，未写盘")
        return
    bak = CFG + ".bak-zmodel-" + datetime.now().strftime("%Y%m%d-%H%M%S")
    shutil.copy2(CFG, bak)
    tmp = CFG + ".tmp-zmodel-%d" % os.getpid()
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
        os.replace(tmp, CFG)
    except Exception:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass
        raise
    _cleanup_backups()
    print("已写入 %s（备份 %s）" % (CFG, os.path.basename(bak)))
    print("提示: 先完全退出 ZCode 再改，否则 UI 保存时可能覆盖。")


def cmd_sync(args):
    """给 UI 弹窗用：返回 JSON（拉列表 + catalog 补齐 + 哪些是新模型）"""
    doc = load_doc()
    p = next((x for x in providers(doc) if x["id"] == args.provider), None)
    if not p or not p["base"] or not p["key"]:
        print(json.dumps({"ok": False, "error": "provider not found or no baseUrl/key"}, ensure_ascii=False))
        return
    # 目录拉取（首次可能下载几 MB）与 /models 请求并行，缩短等待
    cat, cat_err = {}, None
    cat_fut = None
    try:
        from concurrent.futures import ThreadPoolExecutor
        ex = ThreadPoolExecutor(max_workers=2)
        cat_fut = ex.submit(fetch_catalog)
    except Exception:
        ex = None
    ids, last = _fetch_model_ids(p, timeout=20)
    if cat_fut is not None:
        try:
            cat = cat_fut.result()
        except Exception as e:
            cat_err = e
        finally:
            try:
                ex.shutdown(wait=False)
            except Exception:
                pass
    else:
        try:
            cat = fetch_catalog()
        except Exception as e:
            cat_err = e
    if cat_err:
        print("WARN catalog 拉取失败: %s" % str(cat_err)[:80], file=sys.stderr)
    if not ids:
        print(json.dumps({"ok": False, "error": "GET /models failed HTTP %s %s" % (last[1], _err_text(last[2]))}, ensure_ascii=False))
        return
    idx = catalog_index(cat)
    existing = set(((p["rule"].get("config") or {}).get("personalModelIds") or []))
    models = []
    for m in ids:
        e = match_catalog(idx, m)
        f = catalog_facts(e) if e else {}
        props = f.get("properties") or {}
        ospec = f.get("optionSpecs") or {}
        models.append({
            "id": m,
            "new": m not in existing,
            "contextWindow": props.get("contextWindow"),
            "maxOutputTokens": (ospec.get("maxOutputTokens") or {}).get("max"),
            "supportsImage": bool((props.get("inputFormat") or {}).get("supportsImage")),
            "reasoning": bool(f.get("reasoning")),
        })
    print(json.dumps({"ok": True, "provider": p["id"], "name": p["name"], "base": p["base"],
                      "total": len(models), "newCount": sum(1 for x in models if x["new"]), "models": models}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("list"); s.add_argument("provider", nargs="?")
    s = sub.add_parser("probe"); s.add_argument("provider"); s.add_argument("model"); s.add_argument("--native", action="store_true")
    s = sub.add_parser("catalog"); s.add_argument("model"); s.add_argument("--refresh", action="store_true")
    s = sub.add_parser("enrich"); s.add_argument("provider"); s.add_argument("models")
    s = sub.add_parser("apply"); s.add_argument("provider"); s.add_argument("models"); s.add_argument("--replace", action="store_true"); s.add_argument("--dry-run", action="store_true")
    s = sub.add_parser("sync"); s.add_argument("provider"); s.add_argument("--json", action="store_true")
    a = ap.parse_args()
    {"list": cmd_list, "probe": cmd_probe, "catalog": cmd_catalog, "enrich": cmd_enrich, "apply": cmd_apply, "sync": cmd_sync}[a.cmd](a)


if __name__ == "__main__":
    main()
