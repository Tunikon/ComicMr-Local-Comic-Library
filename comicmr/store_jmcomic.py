# -*- coding: utf-8 -*-
"""JMComic 规则：字段缓存 / 书名切分 / 按配置拼名。

数据只认软件自己的判定结果（不做任何额外推断）：
    verdict_export.json  aid -> 判定结论（六槽 + final + status）
                         软件「重命名」判定链路的输出，含明确缺失 "-"
    field_dict.json      aid -> {person, circle, hanhua, expo, work, title}
                         早期「确认过的槽位」资产，只增不删，作补充
    album_meta.json      aid -> {name, tags, ...}   只借站点原名与标签，不参与切分
合并导出成 data/jmcomic_cache.json（本项目内缓存），之后完全离线。

规则：
    ① 缓存里有这本 → 按配置的字段顺序拼，缺失的字段直接不出现；
    ② 缓存里没有这本 → 不猜。默认预设开就套预设（连接符换空格 + 卷号规范化），
       默认预设关就保持原名。
    ③ 连接符：默认预设开 = 空格，关 = 下划线（针对 ① 的拼名）。

七个字段与软件「人工改名」窗口一一对应（manual_rename.py 的 SLOT_ORDER + 车号）：
    aid 车号 / person 作者 / circle 社团 / hanhua 汉化组 / expo 展号 /
    work 作品 / title 标题
"""
import copy
import os
import re
import json

import config
from . import store_state, util_common

FIELDS = ("aid", "person", "circle", "hanhua", "expo", "work", "title")
LABELS = {
    "aid": "车号", "person": "作者", "circle": "社团", "hanhua": "汉化组",
    "expo": "展号", "work": "作品", "title": "标题",
}
SLOT_KEYS = ("person", "circle", "hanhua", "expo", "work", "title")

CACHE_FILE = os.path.join(store_state.DATA, "jmcomic_cache.json")
CONFIG_FILE = os.path.join(store_state.DATA, "rename.json")
# 软件「重命名」判定链路的结论导出（app_verdict_export.py 写的）
VERDICT_NAME = "verdict_export.json"

DEFAULT_CONFIG = {
    "preset": True,   # 默认预设：连接符空格 + 卷号规范化；关掉则拼名用下划线
    "jmAll": True,    # JMComic 规则总开关
    "jm": {k: True for k in FIELDS},
    "order": list(FIELDS),
}
_CACHE = {"data": None, "mtime": 0.0}

# ---------------------------------------------------------------- 默认预设
# 连接符：半角/全角下划线、间隔号、各种破折号与波浪号、竖线、小连字
# 全部换成空格（连续空格最后收敛成一个）。全角「－」、数学减号「−」、
# 日语波浪「〜」这几个是实际目录名里常见的，漏掉就会留下连字符。
_JOIN_RE = re.compile(r"[_＿·・‐‑‒–—―－−~～〜|｜⁃﹘]+")
# 卷号形态：第3巻 / 第 3 卷 / 第３巻 / 【卷03】 / 卷000 / vol.3 / Vol 3 / 第十二巻
_VOL_RE = re.compile(
    r"第\s*([0-9０-９]+|[一二三四五六七八九十百千〇零]+)\s*[巻卷]"
    r"|[巻卷]\s*([0-9０-９]{1,4})"
    r"|(?:vol|Vol|VOL|volume|Volume)\s*[.．]?\s*([0-9]{1,4})")
_CN_DIGIT = {"〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4,
             "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNIT = {"十": 10, "百": 100, "千": 1000}
_AID_RE = re.compile(r"^\s*(\d{2,9})(?=[_＿\s·]|$)")


def in_scope(path):
    """这个条目的路径是否落在 JMComic 规则的生效范围内（config.JMCOMIC_SCOPE_DIR）。"""
    try:
        root = os.path.normcase(os.path.normpath(config.JMCOMIC_SCOPE_DIR))
    except Exception:
        return False
    if not path:
        return False
    p = os.path.normcase(os.path.normpath(path))
    return p == root or p.startswith(root + os.sep)


def _cn_to_arabic(s):
    """中文 / 全角数字 → 阿拉伯数字字符串，前导零去掉。

    支持逐位（一二三 → 123）与带位值（十二 / 二十三 / 一百零三）两种写法，
    认不出就原样返回，交给上层保持原样。
    """
    s = (s or "").translate(str.maketrans("０１２３４５６７８９", "0123456789"))
    if s.isdigit():
        return str(int(s))
    if not all(ch in _CN_DIGIT or ch in _CN_UNIT for ch in s):
        return s
    if not any(ch in _CN_UNIT for ch in s):        # 一二三：逐位数字
        return str(int("".join(str(_CN_DIGIT[ch]) for ch in s)) or 0)
    total, num = 0, None
    for ch in s:
        if ch in _CN_DIGIT:
            num = _CN_DIGIT[ch]
        else:
            total += (num if num is not None else 1) * _CN_UNIT[ch]
            num = None
    total += num or 0
    return str(total)


def vol_number(name):
    """从名字里认出卷号，认不出返回 None。"""
    m = _VOL_RE.search(name or "")
    if not m:
        return None
    return _cn_to_arabic(m.group(1) or m.group(2) or m.group(3))


def _fmt_vol(m):
    return "第 %s 卷" % _cn_to_arabic(m.group(1) or m.group(2) or m.group(3))


def source_dir():
    return getattr(config, "JMCOMIC_CACHE_DIR",
                   r"D:\Github\JMComic-Crawler-Python\local\dist\cache")


def _load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def export_from_source():
    """把软件的判定结论导出到 data/jmcomic_cache.json（不做任何二次切分）。

    两个来源，先 field_dict 再 verdict_export：

    - ``verdict_export.json``（软件「重命名」判定链路的输出，每本一条，
      含最终目录名与判定状态）——**主源**，跑过判定的本子都在里面，
      包括那些改过名却没回写字段字典的（旧版遗留的 75 本缺口就在这）；
    - ``field_dict.json``（只存确认过的槽位、只增不删）——补充源，
      给早期人工确认、而结论文件还没覆盖到的本子兜底。

    ``"-"`` 是软件判定的「明确缺失」，对显示来说等同没有这个字段。
    """
    src = source_dir()
    vd_path = os.path.join(src, VERDICT_NAME)
    fd_path = os.path.join(src, "field_dict.json")
    am_path = os.path.join(src, "album_meta.json")
    vd = _load_json(vd_path)
    fd = _load_json(fd_path)
    am = _load_json(am_path)
    if not vd and not fd:
        return {"ok": False, "msg": "找不到 %s / field_dict.json" % vd_path,
                "count": 0}

    out = {}
    # ① 字段字典：确认过的槽位（老资产，逐槽拷贝）
    for aid, rec in fd.items():
        if not isinstance(rec, dict):
            continue
        item = {"aid": str(aid)}
        for k in SLOT_KEYS:
            v = rec.get(k)
            item[k] = v.strip() if isinstance(v, str) else ""
        if any(item[k] for k in SLOT_KEYS):
            out[str(aid)] = item
    # ② 判定结论：有值的覆盖上去（"明确缺失"不覆盖已有的确认值）
    for aid, rec in vd.items():
        if not isinstance(rec, dict):
            continue
        item = out.setdefault(str(aid), {"aid": str(aid)})
        for k in SLOT_KEYS:
            v = rec.get(k)
            if isinstance(v, str):
                v = v.strip()
                if v and v != "-":
                    item[k] = v
            item.setdefault(k, "")
        for extra in ("final", "status"):
            if rec.get(extra):
                item[extra] = rec[extra]
        if not any(item.get(k) for k in SLOT_KEYS):
            out.pop(str(aid), None)

    for aid, item in out.items():
        meta = am.get(aid) or {}
        item["name"] = (meta.get("name") or "").strip()
        item["tags"] = list(meta.get("tags") or [])[:12]

    util_common.write_json_atomic(CACHE_FILE, out, indent=None)
    _CACHE["data"] = out
    _CACHE["mtime"] = os.path.getmtime(CACHE_FILE)
    return {"ok": True, "count": len(out), "file": CACHE_FILE, "source": src,
            "verdict": len(vd), "field_dict": len(fd)}


def cache(force=False):
    # 会话期（begin_scan → end_scan）直接用读好的那份，不再 stat：
    # 建树要切 8600 多次名字，每次都 getmtime 一遍结论缓存会多花一秒多。
    if _SCAN["on"] and _SCAN["cache"] is not None:
        return _SCAN["cache"]
    try:
        mtime = os.path.getmtime(CACHE_FILE)
    except OSError:
        return {}
    if not force and _CACHE["data"] is not None and _CACHE["mtime"] == mtime:
        return _CACHE["data"]
    try:
        with open(CACHE_FILE, "r", encoding="utf-8") as f:
            _CACHE["data"] = json.load(f)
        _CACHE["mtime"] = mtime
    except (OSError, ValueError):
        return {}
    return _CACHE["data"]


def status():
    src = source_dir()
    return {"count": len(cache()), "file": CACHE_FILE, "source": src,
            "sourceExists": os.path.isdir(src),
            "verdictExists": os.path.isfile(os.path.join(src, VERDICT_NAME))}


def aid_of(name):
    m = _AID_RE.match(name or "")
    return m.group(1) if m else ""


def split_fields(name):
    """只按软件判定的结果取字段；缓存里没有这本就返回 None（绝不猜）。"""
    aid = aid_of((name or "").strip())
    rec = cache().get(aid) if aid else None
    if not rec:
        return None
    slots = {"aid": aid}
    for k in SLOT_KEYS:
        slots[k] = (rec.get(k) or "").strip()
    return slots


# ---------------------------------------------------------------- 默认预设
def preset_name(name, multi=False, volume=True):
    """默认预设的两条规则。

    multi=False（单本：一本 epub / 一个只有图片的文件夹）
        → 认出卷号就只显示「第 N 卷」；认不出就只清连接符，绝不自造卷号。
    multi=True（多本：下面还有子项的文件夹）
        → 名字里的连接符换空格，卷号段统一成「第 N 卷」，其余保持原样。
    volume=False（本子库）
        → 完全不碰卷号，只清连接符（一本就是一件作品，没有卷的概念）。

    什么都没变就返回 None（调用方保持原名）。
    """
    raw = (name or "").strip()
    if not raw:
        return None

    if not multi and volume:
        n = vol_number(raw)
        if n is not None:
            return "第 %s 卷" % n

    s = _JOIN_RE.sub(" ", raw)
    if volume:
        s = _VOL_RE.sub(_fmt_vol, s)
    s = re.sub(r"\s{2,}", " ", s).strip()
    return s if s and s != raw else None


_CFG_CACHE = {"stamp": None, "cfg": None}
_BUILD_CACHE = {}
# 扫描会话：建树要对 5000 多个名字各算一次显示名，会话期内配置与结论缓存
# 都只读一次、不再反复 stat 磁盘（两处 stat 各约 1.4 s）。
_SCAN = {"on": False, "cfg": None, "cache": None}


def begin_scan():
    """一轮扫描开始：把配置和结论缓存各读一次，之后直到 end_scan 都不碰磁盘。"""
    _SCAN["on"] = False
    _SCAN["cfg"] = None
    _SCAN["cache"] = None
    _CFG_CACHE["cfg"] = None
    _CFG_CACHE["stamp"] = None
    _BUILD_CACHE.clear()
    _SCAN["cfg"] = load_config()
    _SCAN["cache"] = cache(force=True)
    _SCAN["on"] = True


def end_scan():
    _SCAN["on"] = False
    _SCAN["cfg"] = None
    _SCAN["cache"] = None


def _cfg_stamp():
    """配置文件的指纹（mtime_ns + size）；读不到就是 None。"""
    try:
        st = os.stat(CONFIG_FILE)
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def load_config():
    # 建树时 display_name 会对每个目录名各调一次 —— 5000 多个名字就是 5000 多次
    # open + json.load，实测光读配置就要两秒多，而配置在整个建树期间通常没变过。
    # 按「文件真的改过（mtime/size 变了）」缓存一份；save_config 写盘后指纹自然变化。
    if _SCAN["on"] and _SCAN["cfg"] is not None:
        return _SCAN["cfg"]
    stamp = _cfg_stamp()
    if _CFG_CACHE["cfg"] is not None and _CFG_CACHE["stamp"] == stamp:
        return _CFG_CACHE["cfg"]
    try:
        with open(CONFIG_FILE, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        cfg = dict(DEFAULT_CONFIG)
    if not isinstance(cfg, dict):
        cfg = dict(DEFAULT_CONFIG)
    out = dict(DEFAULT_CONFIG)
    if "preset" in cfg:
        out["preset"] = bool(cfg["preset"])
    if "jmAll" in cfg:
        out["jmAll"] = bool(cfg["jmAll"])
    if isinstance(cfg.get("jm"), dict):
        out["jm"] = {k: bool(cfg["jm"].get(k, True)) for k in FIELDS}
    order = cfg.get("order")
    if isinstance(order, list):
        keep = [k for k in order if k in FIELDS]
        out["order"] = keep + [k for k in FIELDS if k not in keep]
    _CFG_CACHE["cfg"] = out
    _CFG_CACHE["stamp"] = stamp
    _BUILD_CACHE.clear()          # 配置变了，按旧配置算出的名字全部作废
    return out


def save_config(cfg):
    """前端浮层里的开关 / 排序落盘（字段名兼容 volume / preset）。"""
    # 改的是副本：缓存里那份正被建树读着，不能就地改（deepcopy 只在配置真正变更时跑一次）
    cur = copy.deepcopy(load_config())
    if isinstance(cfg, dict):
        if "volume" in cfg:
            cur["preset"] = bool(cfg["volume"])
        elif "preset" in cfg:
            cur["preset"] = bool(cfg["preset"])
        if "jmAll" in cfg:
            cur["jmAll"] = bool(cfg["jmAll"])
        if isinstance(cfg.get("jm"), dict):
            cur["jm"] = {k: bool(cfg["jm"].get(k, cur["jm"].get(k, True))
                                 ) for k in FIELDS}
        if isinstance(cfg.get("order"), list):
            keep = [k for k in cfg["order"] if k in FIELDS]
            cur["order"] = keep + [k for k in FIELDS if k not in keep]
    util_common.write_json_atomic(CONFIG_FILE, cur)
    return cur


def build(name, cfg=None, multi=False, jm_ok=True):
    """生成显示名。None = 这本保持原名（不改）。

    multi   是否是「下面还有子项」的文件夹
    jm_ok   是否落在 config.JMCOMIC_SCOPE_DIR 范围内（范围外不套 JMComic 规则）

    不传 cfg 时按（名字 + 两个开关 + 配置指纹）缓存结果：建树时同一层里
    同名目录会出现多次，命中缓存就不用再切一遍字段、再拼一次名。
    """
    if cfg is not None:
        return _build(name, cfg, multi, jm_ok)
    cfg = load_config()
    key = (name, multi, jm_ok, _CFG_CACHE["stamp"])
    if key in _BUILD_CACHE:
        return _BUILD_CACHE[key]
    val = _build(name, cfg, multi, jm_ok)
    if len(_BUILD_CACHE) >= 20000:
        _BUILD_CACHE.clear()
    _BUILD_CACHE[key] = val
    return val


def _build(name, cfg, multi=False, jm_ok=True):
    slots = split_fields(name)

    # ① 软件有判定结果 → 按配置拼；缺失字段就是不出现
    #    jm_ok=False（不在 config.JMCOMIC_SCOPE_DIR 范围内）时这条规则整段不生效
    if slots and cfg.get("jmAll") and jm_ok:
        order = cfg.get("order") or list(FIELDS)
        on = cfg.get("jm") or {}
        joiner = " " if cfg.get("preset") else "_"
        parts = [slots[k] for k in order
                 if k in FIELDS and on.get(k, True) and slots.get(k)]
        # 只剩车号（其余字段要么被停用、要么站点明确没给）时，显示车号本身：
        # 停用其余字段的意图就是「只留车号」，不该退回预设去清洗原名
        if parts:
            return joiner.join(parts)

    # ② 软件判断不出 → 不猜：预设开着就套预设，关着就原名
    #    本子库（范围内）一本即一件作品：不编号、也不规范化卷号，只清连接符
    if cfg.get("preset"):
        if jm_ok and getattr(config, "JMCOMIC_SCOPE_NO_VOLUME", True):
            return preset_name(name, True, False)
        return preset_name(name, multi)
    return None


def display(name, multi=False, jm_ok=True):
    """给 util_common.display_name 用。jm_ok=是否落在 JMComic 规则生效范围内。"""
    try:
        return build(name, None, multi, jm_ok)
    except Exception:
        return None


def preview(name, cfg=None, multi=False, jm_ok=True):
    """排查 / 界面用：切分结果、预设结果与最终名字。

    ``preset`` 与最终名同口径：范围内（本子库）不做卷号，只清连接符；
    范围外按 ``multi`` 区分单本（认卷号出「第 N 卷」）与多本。
    """
    cfg = cfg or load_config()
    slots = split_fields(name) or {}
    if jm_ok and getattr(config, "JMCOMIC_SCOPE_NO_VOLUME", True):
        preset = preset_name(name, True, False)
    else:
        preset = preset_name(name, multi)
    return {"raw": name, "labels": LABELS,
            "slots": {k: slots.get(k, "") for k in FIELDS},
            "fromCache": bool(slots),
            "vol": vol_number(name),
            "preset": preset,
            "built": build(name, cfg, multi, jm_ok),
            "joiner": " " if cfg.get("preset") else "_",
            "scope": getattr(config, "JMCOMIC_SCOPE_DIR", ""),
            "multi": bool(multi), "inScope": bool(jm_ok)}
