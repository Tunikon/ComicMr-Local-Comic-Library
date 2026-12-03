# -*- coding: utf-8 -*-
"""封面口径：手动「设为封面」与「重载封面」。

建树时（scanner_folder.scan_dir）父级封面取的是「第一个有封面的子项」，纯自动、
不可选。这里补两条用户手动口径：

    重载封面（只给文件夹层级）
        把这一层连同**下面所有文件夹层级**的封面全部重算一遍，
        规则统一收紧成「下一级文件夹里的第一个封面」（没有子文件夹才退回任一子项），
        手动指定过的条目在这次重载里一并作废；
        同时**把这一层所有文件夹封面的缩略图缓存作废**（磁盘删文件 + 换 nonce 让
        浏览器那层长缓存也换 URL）—— 只动文件夹层，单本卡的缓存一概不碰。

    设为封面（只给「上一级不是书库根」的卡）
        把这张卡的封面写进**上一级文件夹**的封面，并落盘 —— 以后重扫也保持这一张。

落盘在 ``data/covers.json``（结构与其它 data/*.json 一致、原子替换）::

    {"version": 1, "at": <秒>,
     "picks": {"<上一级节点 id>": "<封面来源节点 id>"},
     "nonce": {"<文件夹节点 id>": "<失效标记>"}}

节点 id 是路径的 md5（util_common.short_id），同一个目录重扫后 id 不变；
目录被改名 / 搬走则 id 变化，旧记录在 apply_overrides 里会因为找不到节点被丢掉。
"""
import json
import time

from . import store_state, util_common, reader_image

FILE = store_state.COVERS_FILE

# 只有这两种 kind 能当「上一级」：folder 是普通文件夹，root 是书库根
# （书库根不接受「设为封面」，见 set_cover 里的拦截）
_FOLDER_KINDS = ("folder", "root")


def _read():
    """读落盘的手动封面与失效标记；文件缺失 / 损坏一律当空表，不影响开库。"""
    try:
        with open(FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}, {}
    if not isinstance(data, dict):
        return {}, {}
    picks = data.get("picks") if isinstance(data.get("picks"), dict) else {}
    nonce = data.get("nonce") if isinstance(data.get("nonce"), dict) else {}
    picks = {k: v for k, v in picks.items() if isinstance(k, str) and isinstance(v, str)}
    nonce = {k: v for k, v in nonce.items() if isinstance(k, str) and isinstance(v, str)}
    return picks, nonce


def _write(picks, nonce):
    util_common.write_json_atomic(FILE, {"version": 1, "at": int(time.time()),
                                        "picks": picks, "nonce": nonce})


PICKS, NONCE = _read()


def _node(nid):
    return store_state.NODES.get(nid or "")


def _kids(nid):
    n = _node(nid)
    if not n:
        return []
    return [c for c in (n.get("children") or []) if c in store_state.NODES]


def _cover(nid):
    n = _node(nid)
    return n.get("cover") if n else None


def _first_cover_child(nid, order=None):
    """这一层「按当前视图排序的第一张有封面的卡」。

    排序由前端给（``order`` = {文件夹节点 id: [子项 id 按当前排序]}）：前端那一屏
    是按标题 A-Z（`localeCompare('zh-Hans-CN')` 拼音序）排的，后端 children 只是
    磁盘文件名的自然序 —— 两者对中文完全不同（某个中文标题在拼音序里可能排第一，
    在自然序里排第九）。“第一张卡”必须用界面上看到的那张，所以这里优先吃
    ``order``；没有排序信息（直接调接口 / 老客户端）才退回 children 原顺序。
    """
    kids = _kids(nid)
    if isinstance(order, dict):
        seq = order.get(nid)
        if isinstance(seq, list) and seq:
            seq = [c for c in seq if c in kids]
            if seq:
                kids = seq
    for c in kids:
        if _cover(c):
            return c
    return None


def _subtree_folders(nid):
    """子树里所有文件夹节点（含自身），按深度由深到浅 —— 重算必须先子后父。"""
    out = []
    stack = [(nid, 0)]
    while stack:
        cur, depth = stack.pop()
        n = _node(cur)
        if not n:
            continue
        if n.get("kind") in _FOLDER_KINDS:
            out.append((depth, cur))
        for c in _kids(cur):
            stack.append((c, depth + 1))
    out.sort(key=lambda t: -t[0])
    return [cur for _, cur in out]


def _depth(nid):
    """从节点走到书库根要几步（给 apply_overrides 排先后用）。"""
    d, cur, guard = 0, nid, 0
    while cur and guard < 64:
        cur = (_node(cur) or {}).get("parent")
        d += 1
        guard += 1
    return d


def _bump(nids):
    """给这些节点换一个封面缓存失效标记。

    前端拼 /api/thumb 的 URL 时带上它 —— URL 一变，浏览器那份长缓存就不再命中；
    后端缩略图 key 也带它 —— 磁盘那份重建。同一个页 id 也能换出一张新图。
    """
    now = int(time.time() * 1000)
    for nid in nids:
        val = str(now)
        while NONCE.get(nid) == val:          # 同一毫秒内重复点：往上错一位
            now += 1
            val = str(now)
        NONCE[nid] = val


def _purge_thumbs(pids):
    """把这批封面页在各档尺寸下的缩略图缓存从磁盘删掉（文件夹层专用，单本不动）。"""
    gone = 0
    uniq = []
    for p in pids:
        if p and p not in uniq:
            uniq.append(p)
    for p in uniq:
        gone += reader_image.purge_pid(p)
    return gone


def _recompute(keys, order):
    """把 keys 里这些文件夹层按 order 重算一遍（子层先算），并作废旧的手动指定。

    返回 (改了几层, 清掉几张缩略图)。调用方负责落盘。
    """
    old_pids = [_cover(f) for f in keys]
    changed = 0
    for f in keys:
        PICKS.pop(f, None)                 # 旧的手动指定在这一轮全部作废
        fn = store_state.NODES[f]
        chosen = _first_cover_child(f, order)
        cov = _cover(chosen) if chosen else None
        if (fn.get("cover") or None) != (cov or None):
            changed += 1
        fn["cover"] = cov
        if chosen:
            PICKS[f] = chosen              # 落成「指向这一张」的手动记录，重扫也保持

    gone = _purge_thumbs(old_pids + [_cover(f) for f in keys])
    _bump(keys)
    return changed, gone


def reload_cover(nid, order=None):
    """重载封面：子树里所有文件夹层按**当前视图排序**重算，手动指定作废，封面缓存重建。

    ``order`` = {文件夹节点 id: 该层子项按界面当前排序的 id 列表}（前端算好传来，
    见 web/js/shelf.js 的 coverOrderFor）。重算结果同时写进 `picks`：这样重扫 /
    重启之后封面还是这一张，不会被建树时的磁盘自然序又刷回去。
    """
    n = _node(nid)
    if not n:
        return {"ok": False, "msg": "找不到这个文件夹"}
    if n.get("kind") != "folder":
        return {"ok": False, "msg": "只有文件夹（还能再进去一层的）才有封面可重载"}

    keys = _subtree_folders(nid)
    changed, gone = _recompute(keys, order)
    _write(PICKS, NONCE)

    card_cover = store_state.NODES[nid].get("cover")
    msg = "已重载 %d 个文件夹的封面" % len(keys)
    if gone:
        msg += "，清掉 %d 张旧缓存" % gone
    if not changed:
        msg += "（封面与原来一致）"
    return {"ok": True, "covers": {f: _cover(f) for f in keys},
            "nonces": {f: NONCE.get(f) for f in keys},
            "card": nid, "cover": card_cover, "purged": gone,
            "changed": changed, "msg": msg}


def reload_all(order=None):
    """重载全部封面：整个书库的**文件夹层**按当前视图排序重算一遍。

    「全部」指所有文件夹卡（书库根这一层往下每层都算），**单本的封面一概不碰**
    （album / book 节点的 cover 不变，缓存也不删）—— 与右键「重载封面」同一套口径，
    只是范围从一棵子树换成整个库。书库根自身不参与（根不设封面）。
    返回不带逐节点结果（全库上千个节点，让前端重读 /api/tree 更省），只给统计。
    """
    keys = [f for f in _subtree_folders("root") if f != "root"]
    changed, gone = _recompute(keys, order)
    _write(PICKS, NONCE)

    msg = "已重载全库 %d 个文件夹的封面" % len(keys)
    if gone:
        msg += "，清掉 %d 张旧缓存" % gone
    if not changed:
        msg += "（封面与原来一致）"
    return {"ok": True, "folders": len(keys), "changed": changed,
            "purged": gone, "msg": msg}


def set_cover(nid):
    """设为封面：把这张卡的封面写给**上一级文件夹**，并落盘。"""
    c = _node(nid)
    if not c:
        return {"ok": False, "msg": "找不到这张卡"}
    if c.get("kind") == "root":
        return {"ok": False, "msg": "书库根目录不设封面"}
    pid = c.get("parent")
    parent = _node(pid)
    if not parent or pid == "root":
        return {"ok": False, "msg": "根目录这一层不设封面"}
    if parent.get("kind") not in _FOLDER_KINDS:
        return {"ok": False, "msg": "上一级不是文件夹"}
    cov = c.get("cover")
    if not cov:
        return {"ok": False, "msg": "这张卡还没有封面"}

    PICKS[pid] = nid
    parent["cover"] = cov
    _bump((pid,))                    # 上一级的卡面也换成新 URL，不吃旧缓存
    _write(PICKS, NONCE)
    return {"ok": True, "covers": {pid: cov}, "nonces": {pid: NONCE.get(pid)},
            "card": pid, "src": nid, "msg": "已设为上一级的封面"}


def remap(mapping):
    """改名识别（store_rename）用：picks 的键与源节点、nonce 的键一起换到新 id。

    必须先于 apply_overrides() 调用，否则「源节点不在树上」的记录会被当成失效删掉。
    """
    if not mapping:
        return 0
    moved = 0
    for old, new in mapping.items():
        if old == new:
            continue
        if old in PICKS:
            PICKS[new] = mapping.get(PICKS[old], PICKS[old])
            del PICKS[old]
            moved += 1
        if old in NONCE:
            NONCE[new] = NONCE.pop(old)
            moved += 1
    for key, src in list(PICKS.items()):
        if src in mapping and mapping[src] != src:
            PICKS[key] = mapping[src]
            moved += 1
    if moved:
        _write(PICKS, NONCE)
    return moved


def apply_overrides():
    """建树 / 增量重扫之后，把落盘的手动封面重新贴回去。

    源节点已经不在树上（被删 / 被移走 / 被改名）就丢掉这条记录；
    按深度从深到浅应用，保证「上一级用的是子文件夹自己的封面」这类链式选择顺序正确。
    失效标记（nonce）顺带按现存节点剪一遍，不让 covers.json 无限长。
    """
    dead_nonce = [k for k in NONCE if k not in store_state.NODES]
    if dead_nonce:
        for k in dead_nonce:
            NONCE.pop(k, None)
        _write(PICKS, NONCE)

    if not PICKS:
        return 0
    dead, applied = [], 0
    for f in sorted(PICKS, key=_depth, reverse=True):
        fn = _node(f)
        src = _node(PICKS[f])
        if (not fn or fn.get("kind") not in _FOLDER_KINDS or not src):
            dead.append(f)
            continue
        cov = src.get("cover")
        if not cov:
            dead.append(f)
            continue
        if (fn.get("cover") or None) != cov:
            fn["cover"] = cov
            applied += 1
    if dead:
        for d in dead:
            PICKS.pop(d, None)
        _write(PICKS, NONCE)
    return applied
