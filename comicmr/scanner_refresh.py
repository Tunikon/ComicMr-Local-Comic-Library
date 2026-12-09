"""增量重扫 —— 只重建「变化目录」那一棵子树。（从 scanner_folder.py 拆出）

全量 build_tree() 要重新登记 26 万页，约 10s；实际改动通常只落在某一本书 / 某一个文件夹上。
流程：差异集合收敛到最高层的变化目录 → 删掉这棵子树的旧节点 → scan_dir() 重扫这一棵
（新增 / 删除 / 改名都在这一步自然消化）→ 父节点 children / 封面 / childCount 沿祖先链回填
→ 页 id 只保留还被节点引用的（防止已删书的页描述留在 PAGES 里）。
库根本身变动（增删库根、库根层增删条目）语义不同（顶层条目直接挂 root），
以及找不到父节点时，一律退回全量重建，避免把子树挂错层。

依赖方向是单向的：本模块用 scanner_folder 的建树 / 扫描函数与 scanner_stamp 的快照，
反过来 scanner_folder 不 import 本模块（它在建树末尾用 scanner_stamp.save_stamp）。
"""
import os
import sys
import time

import config
from . import (store_state, store_roots, util_common, reader_epub, store_covers,
               store_rename, store_gc)
from .scanner_folder import build_tree, scan_dir, make_book_node
from .scanner_stamp import scan_stamp, save_stamp, _read_stamp, _root_entry_names


# 全量 build_tree() 要重新登记 26 万页，约 10s。实际改动通常只落在某一本书 /
# 某一个文件夹上，所以这里按快照差异只重建「变化目录」那一棵子树：
#   1. 差异集合收敛到最高层的变化目录（祖先也在变化里的子孙跳过）
#   2. 删掉这棵子树对应的旧节点，再 scan_dir() 重扫这一棵（新增 / 删除 / 改名
#      都在这一步自然消化）
#   3. 父节点的 children 重新排序、封面与 childCount 沿祖先链回填
#   4. 页 id 只保留还被节点引用的（防止已删书的页描述留在 PAGES 里）
# 库根本身变动（增删库根、库根层增删条目）语义不同（顶层条目直接挂 root），
# 以及找不到父节点时，一律退回全量重建，避免把子树挂错层。

def _top_dirs(paths):
    """把变化路径收敛成「最上层的那几个」：祖先也在变化集合里就跳过。"""
    norm = {os.path.normcase(p) for p in paths}
    out = []
    for p in sorted(paths, key=lambda x: (x.count(os.sep), x)):
        parent = os.path.dirname(os.path.normcase(p))
        hit = False
        while parent:
            if parent in norm:
                hit = True
                break
            up = os.path.dirname(parent)
            if up == parent:
                break
            parent = up
        if not hit:
            out.append(p)
    return out


def _dir_index():
    """normcase(目录路径) → 节点 id（root 节点不参与，它的 path 只是占位）。"""
    return {os.path.normcase(n.get("path")): nid
            for nid, n in store_state.NODES.items()
            if nid != "root" and n.get("path")}


def _parent_for(path, roots_nc, index):
    """往上找最近的、已存在于树里的父节点；找不到就返回 None（调用方退回全量）。"""
    d = os.path.dirname(os.path.normcase(path))
    while d:
        nid = index.get(d)
        if nid:
            return nid
        if d in roots_nc:
            # 库根自己的节点只有 SHOW_LIBRARY_ROOTS 时才存在，否则顶层条目挂 root
            return index.get(d) or "root"
        up = os.path.dirname(d)
        if up == d:
            break
        d = up
    return None


def _subtree_ids(path):
    key = os.path.normcase(path).rstrip("\\/")
    pref = key + os.sep
    out = []
    for nid, n in store_state.NODES.items():
        if nid == "root":
            continue
        np = os.path.normcase(n.get("path") or "")
        if np == key or np.startswith(pref):
            out.append(nid)
    return out


def _scan_entry(path, parent_nid):
    name = os.path.basename(path.rstrip("\\/"))
    if os.path.isdir(path):
        return scan_dir(path, name, parent_nid, 1)
    if os.path.isfile(path) and util_common.is_book_name(name):
        return make_book_node(path, name, parent_nid)
    return None


def _recompute_up(nid):
    """父节点的 children / childCount / cover 沿祖先链回填（album 保留自己的封面）。"""
    cur = nid
    while cur and cur in store_state.NODES:
        n = store_state.NODES[cur]
        kids = [i for i in (n.get("children") or []) if i in store_state.NODES]
        n["children"] = kids
        n["childCount"] = len(kids)
        if kids and n.get("kind") != "album":
            n["cover"] = next((store_state.NODES[i]["cover"] for i in kids
                               if store_state.NODES[i].get("cover")), None)
        cur = n.get("parent")


def _stats(changed, mode, rescanned, t0):
    return {"changed": bool(changed), "mode": mode, "rescanned": rescanned,
            "nodes": len(store_state.NODES), "pages": len(store_state.PAGES),
            "remapped": store_state.TREE.get("remapped", 0),
            "seconds": round(time.time() - t0, 2)}


def _refresh_root_entries(root, index, changed_nc):
    """库根目录自身 mtime 变了：只重扫「新增 / 变化的直接子项」，删掉已消失的。

    不能把库根当普通候选直接 scan_dir：`SHOW_LIBRARY_ROOTS=False` 时库根本身没有
    节点，它的直接子项才是书架上的卡片，扫库根会凭空造出一个库根节点。
    返回重扫 / 删除的条目数。
    """
    parent = index.get(os.path.normcase(root)) or "root"
    if parent not in store_state.NODES:
        return 0
    try:
        current = {}
        for e in os.scandir(root):
            if e.name in config.EXCLUDE_NAMES:
                continue
            try:
                if e.is_dir() or (e.is_file() and
                                  util_common.is_book_name(e.name)):
                    current[os.path.normcase(e.path)] = e.path
            except OSError:
                continue
    except OSError as e:
        print("root scan failed:", root, e, file=sys.stderr)
        return 0

    root_nc = os.path.normcase(root)
    kids = store_state.NODES[parent]["children"]
    handled = 0

    # 1) 已消失的直接子项：整棵子树删掉
    for nid in list(kids):
        nd = store_state.NODES.get(nid)
        if not nd:
            continue
        p = os.path.normcase(nd.get("path") or "")
        if os.path.dirname(p) != root_nc:
            continue
        if p not in current:
            for x in _subtree_ids(nd.get("path")):
                store_state.NODES.pop(x, None)
            handled += 1
    kids[:] = [i for i in kids if i in store_state.NODES]

    # 2) 新增 / 变化的直接子项：逐棵重扫
    existing = {}
    for nid in kids:
        p = os.path.normcase(store_state.NODES[nid].get("path") or "")
        if os.path.dirname(p) == root_nc:
            existing[p] = nid
    for np, real in current.items():
        if np in existing and np not in changed_nc:
            continue
        for x in _subtree_ids(real):
            store_state.NODES.pop(x, None)
        new_id = _scan_entry(real, parent)
        if new_id and new_id not in kids:
            kids.append(new_id)
        handled += 1

    kids[:] = [i for i in kids if i in store_state.NODES]
    kids.sort(key=lambda i: util_common.sort_key(store_state.NODES[i]["name"]))
    store_state.NODES[parent]["childCount"] = len(kids)
    _recompute_up(parent)
    return handled


def _drop_missing():
    """兜底：删掉磁盘上已经不存在的节点（连带子树）。

    目录 mtime 偶尔会在同一秒内不刷新，靠 mtime 的快照会漏掉删除；每次增量末尾
    用一次 exists 检查（1600 多个节点，约几毫秒）把残留节点清掉。
    """
    dropped = 0
    for nid, n in list(store_state.NODES.items()):
        if nid == "root":
            continue
        p = n.get("path")
        if not p:
            continue
        if os.path.isdir(p) or (n.get("kind") == "book" and os.path.isfile(p)):
            continue
        parent = n.get("parent")
        for x in _subtree_ids(p):
            store_state.NODES.pop(x, None)
            dropped += 1
        if parent in store_state.NODES:
            _recompute_up(parent)
    if dropped:
        for n in store_state.NODES.values():
            n["children"] = [i for i in (n.get("children") or []) if i in store_state.NODES]
            n["childCount"] = len(n["children"])
    return dropped


def incremental_refresh():
    t0 = time.time()
    # 改名识别要拿「重扫前」的节点签名；下面的删除 / 重扫会把它抹掉，所以先拍一份。
    prev = store_rename.before()
    old, old_roots, old_entries = _read_stamp()
    roots = store_roots.load()
    roots_nc = {os.path.normcase(os.path.normpath(r)) for r in roots}
    new = scan_stamp()

    # 没有旧快照 / 库根列表变了（增删库根）→ 一次全量，把新快照写对
    if not old or old_roots is None or \
            sorted(os.path.normcase(os.path.normpath(r)) for r in old_roots) != sorted(roots_nc):
        build_tree(prev)
        return _stats(True, "full", 0, t0)

    changed, added, removed = set(), set(), set()
    for k, v in new.items():
        if k not in old:
            added.add(k)
        elif old[k] != v:
            changed.add(k)
    for k in old:
        if k not in new:
            removed.add(k)

    # 库根的直接子项名单也参与比对：同一秒内增删时目录 mtime 可能没刷新
    if old_entries:
        cur_entries = _root_entry_names(roots)
        for r in roots:
            if cur_entries.get(r) != old_entries.get(r):
                changed.add(r)

    if not (changed or added or removed):
        return _stats(False, "none", 0, t0)

    # 整个库根被外部删掉：没有可用的新祖先，退回全量
    for p in _top_dirs(removed):
        if not any(os.path.normcase(p).startswith(os.path.normcase(r) + os.sep)
                   for r in roots):
            build_tree(prev)
            return _stats(True, "full", 0, t0)

    changed_nc = {os.path.normcase(p) for p in (changed | added)}
    index = _dir_index()
    rescanned = 0

    # 库根层的变化单独处理：只动它的直接子项，不把库根自己变成节点
    roots_changed = {os.path.normcase(os.path.normpath(p)) for p in (changed | added)
                     if os.path.normcase(os.path.normpath(p)) in roots_nc}
    handled_entries = set()
    for rp in roots:                      # 用真实路径扫，保持大小写
        if os.path.normcase(os.path.normpath(rp)) not in roots_changed:
            continue
        rescanned += _refresh_root_entries(rp, index, changed_nc)
        try:
            for e in os.scandir(rp):
                handled_entries.add(os.path.normcase(e.path))
        except OSError:
            pass

    # 其余变化按「最高层的变化目录」重建子树；刚在库根层处理过的直接子项跳过
    generic = {p for p in (changed | added)
               if os.path.normcase(os.path.normpath(p)) not in roots_nc}
    for path in _top_dirs(generic):
        if os.path.normcase(path) in handled_entries:
            continue
        if not os.path.isdir(path):
            continue
        parent = _parent_for(path, roots_nc, index)
        if not parent:
            build_tree(prev)
            return _stats(True, "full", 0, t0)
        # 旧子树整棵删掉：页描述稍后统一回收，节点 id 由路径决定，重扫后不变
        for nid in _subtree_ids(path):
            del store_state.NODES[nid]
        new_id = _scan_entry(path, parent)
        kids = store_state.NODES[parent]["children"]
        kids[:] = [i for i in kids if i in store_state.NODES]
        if new_id and new_id not in kids:
            kids.append(new_id)
        kids.sort(key=lambda i: util_common.sort_key(store_state.NODES[i]["name"]))
        _recompute_up(parent)
        rescanned += 1

    # 兜底清理：磁盘上已不存在的节点（漏掉的删除）一并摘掉
    rescanned += _drop_missing()

    # 只保留仍被节点引用的页 id
    live = set()
    for n in store_state.NODES.values():
        live.update(n.get("pages") or [])
    for pid in [p for p in store_state.PAGES if p not in live]:
        del store_state.PAGES[pid]

    # 增量重扫里 _recompute_up 会按「第一个有封面的子项」回填祖先，
    # 手动「设为封面」的记录在这里贴回来（节点 id 由路径决定，重扫后不变）
    # 改名识别先跑：把这批记录里被改名节点的旧 id 换成新 id，否则下面会把它们当失效删掉。
    remapped = store_rename.reconcile(prev)
    store_covers.apply_overrides()

    reader_epub.save_cache()
    store_state.TREE.update({"built": time.time(), "roots": roots,
                             "remapped": remapped})
    save_stamp()
    store_rename.save_snapshot()
    # 增量结束后树也是完整的：顺手清孤儿进度与失效缓存（频率由 store_gc 闸住）
    store_gc.maybe_run()
    return _stats(True, "incremental", rescanned, t0)
