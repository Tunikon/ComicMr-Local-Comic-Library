# -*- coding: utf-8 -*-
"""多选「移动到」—— 把选中的卡片（文件夹 / 散图相册 / epub）搬到另一个文件夹。

**为什么单独一个模块**：这是全项目唯一会改动用户磁盘布局的操作，
所以规则与进度迁移都收在这一个文件里，别处只调 `do_move()`。

规则（plan 里逐条挡）：
    · 只能搬到 `kind == "folder"` 的节点（它的 `path` 就是磁盘目录）；
    · 不搬 `root`（书库根不是真实目录）、不搬 `__self`（文件夹里直接摊着的散图，
      跟着它自己的文件夹一起走就行）；
    · 选中集合里同时有父与子时只搬父级（子项跳过，避免同一批搬两次）；
    · 不能搬进它自己或它的子孙目录（否则 equal 把树搬进自己）；
    · 目标就是当前所在文件夹时跳过（等于没动）。

没有撤销（用户口径：误点「撤销上次移动」会把库搞乱，所以这个入口整个删掉）：
    · 搬之前原地失败就原路回滚（见 `do_move()` 的 try/except）；
    · 但「搬完之后再撤回」不提供 —— 不写 `move_journal.json`，也没有 `/api/move/undo`。
    · 移动前后仍做**阅读进度迁移**（progress.json 的主键就是节点 id，id 由路径 md5 得来）：
      不迁移的话「搬一次，进度全丢」。
"""
import os
import time
import shutil

import config
from . import store_state, store_progress, store_roots, util_common

# 树上没有、但磁盘上确实存在的文件夹（= 一本书都没有的空文件夹）。
# 节点 id 一律带这个前缀，`/api/move` 收到后按路径处理，不走 NODES。
DISK_PREFIX = "disk:"
_DISK_TTL = 2.0                       # 空文件夹索引的缓存时长（秒）
_DISK_CACHE = {"at": 0.0, "roots": None, "dirs": None}
MAX_DEPTH = 12                        # 与 scanner_folder.scan_dir 的深度上限一致


# ------------------------------------------------------ 空文件夹（移动专用）
def _roots():
    try:
        return [r for r in store_roots.load() if os.path.isdir(r)]
    except Exception:
        return []


def _node_path_index():
    """{规范化路径: 节点 id}：文件夹 / 相册 / 书都算，用来判断「这层树上有没有」。"""
    out = {}
    for nid, n in store_state.NODES.items():
        p = n.get("path")
        if p:
            try:
                out.setdefault(_norm(p), nid)
            except (OSError, ValueError):
                continue
    return out


def _walk_empty_dirs():
    """把库根下所有「树上没有」的文件夹走一遍（只 scandir，不读图，几十毫秒）。"""
    roots = _roots()
    if not roots:
        return []
    idx = _node_path_index()
    root_keys = set()
    for r in roots:
        try:
            root_keys.add(_norm(r))
        except (OSError, ValueError):
            pass

    found = []                        # [(path, raw_name)]
    for root in roots:
        stack = [(root, 1)]
        while stack:
            d, depth = stack.pop()
            if depth > MAX_DEPTH:
                continue
            try:
                entries = list(os.scandir(d))
            except OSError:
                continue
            for e in entries:
                if e.name in config.EXCLUDE_NAMES:
                    continue
                try:
                    if not e.is_dir():
                        continue
                except OSError:
                    continue
                try:
                    if _norm(e.path) in idx:
                        stack.append((e.path, depth + 1))   # 树上有的目录：只往下走，不收
                    else:
                        found.append((e.path, e.name))
                        stack.append((e.path, depth + 1))   # 空目录里可能还有空子目录
                except (OSError, ValueError):
                    continue

    ids = {p: DISK_PREFIX + util_common.short_id(p) for p, _ in found}
    dirs = []
    for path, raw in found:
        parent = None
        cur = os.path.dirname(path)
        for _ in range(MAX_DEPTH + 4):
            if not cur:
                break
            key = _norm(cur)
            if key in idx:
                parent = idx[key]
                break
            if cur in ids:
                parent = ids[cur]
                break
            if key in root_keys:            # 库根没做成节点时，直接挂到「书库」根
                parent = "root"
                break
            up = os.path.dirname(cur)
            if up == cur:
                break
            cur = up
        dirs.append({
            "id": ids[path], "path": path, "raw": raw,
            "name": util_common.display_name(raw, False, True, path),
            "parent": parent or "root",
        })
    return dirs


def disk_folders(force=False):
    """空文件夹清单（给「移动到」面板用；书架照旧看不见它们）。"""
    roots = _roots()
    key = tuple(_norm(r) for r in roots)
    now = time.time()
    c = _DISK_CACHE
    if (not force and c["dirs"] is not None and c["roots"] == key
            and now - c["at"] < _DISK_TTL):
        return c["dirs"]
    dirs = _walk_empty_dirs()
    c.update({"at": now, "roots": key, "dirs": dirs})
    return dirs


def disk_folder_by_id(target_id):
    """`disk:xxxx` → 那一条目录；找不到返回 None（可能已被搬走 / 改名）。"""
    for d in disk_folders(force=True):
        if d["id"] == target_id:
            return d
    return None


# ------------------------------------------------------------------ 路径小工具
def _norm(p):
    return os.path.normcase(os.path.abspath(p))


def _under(path, root):
    """path 是否在 root 之内（含 root 本身）。跨盘 / 非法路径一律 False。"""
    try:
        a, b = _norm(path), _norm(root)
        return a == b or a.startswith(b + os.sep)
    except (OSError, ValueError):
        return False


def _unique(dest):
    """目标已存在时改名为 `名字 (2).ext / 名字 (2)`，直到不撞。"""
    if not os.path.exists(dest):
        return dest
    d, base = os.path.split(dest)
    stem, ext = os.path.splitext(base)
    for i in range(2, 1000):
        cand = os.path.join(d, "%s (%d)%s" % (stem, i, ext))
        if not os.path.exists(cand):
            return cand
    raise OSError("目标目录里同名项太多了")


def _ancestors(nid):
    out, cur = [], nid
    nodes = store_state.NODES
    while True:
        n = nodes.get(cur) or {}
        par = n.get("parent")
        if not par:
            return out
        out.append(par)
        cur = par


def _movable(n):
    if not n:
        return False, "节点不存在"
    nid = n.get("id") or ""
    if nid == "root":
        return False, "书库根不是磁盘目录"
    if nid.endswith("__self"):
        return False, "文件夹里的散图会跟着文件夹一起走"
    p = n.get("path")
    if not p or not os.path.exists(p):
        return False, "磁盘上找不到它"
    if n.get("kind") not in ("folder", "album", "book"):
        return False, "这个类型不支持移动"
    return True, ""


# ------------------------------------------------------------------ 编计划
def _resolve_target(target_id):
    """目标 → (id, 名字, 磁盘路径, 错误)。

    普通目标是树上的 folder 节点；`disk:` 开头的是「树上看不见的空文件夹」，
    路径由 disk_folders() 现算（一样要过「在库根之下、磁盘上还在」这两条）。
    """
    if not target_id:
        return None, None, None, "没有选择目标文件夹"
    if target_id.startswith(DISK_PREFIX):
        d = disk_folder_by_id(target_id)
        if not d:
            return None, None, None, "目标文件夹不在了（可能刚被改名 / 移动）"
        p = d["path"]
        if not os.path.isdir(p):
            return None, None, None, "目标文件夹在磁盘上不存在"
        if not any(_under(p, r) for r in _roots()):
            return None, None, None, "目标文件夹不在书库目录里"
        return target_id, d["name"], p, ""

    t = store_state.NODES.get(target_id)
    if not t:
        return None, None, None, "目标文件夹不存在"
    if t.get("kind") != "folder" or t.get("id") == "root":
        return None, None, None, "只能移动到文件夹"
    tpath = t.get("path")
    if not tpath or not os.path.isdir(tpath):
        return None, None, None, "目标文件夹在磁盘上不存在"
    return t["id"], t.get("name"), tpath, ""


def plan(ids, target_id):
    """把一次移动算成 (计划, 错误)；不碰磁盘、不碰树。"""
    nodes = store_state.NODES
    tid, tname, tpath, err = _resolve_target(target_id)
    if err:
        return None, err

    idset = set(ids or [])
    items, skipped, seen = [], [], set()
    for nid in (ids or []):
        n = nodes.get(nid)
        ok, why = _movable(n)
        if not ok:
            skipped.append({"id": nid, "name": (n or {}).get("name") or nid, "reason": why})
            continue
        if any(a in idset for a in _ancestors(nid)):
            skipped.append({"id": nid, "name": n["name"], "reason": "所选父文件夹已包含它"})
            continue
        src = n["path"]
        if _under(tpath, src):
            skipped.append({"id": nid, "name": n["name"], "reason": "不能搬到自己或自己的子文件夹里"})
            continue
        if _norm(os.path.dirname(os.path.abspath(src))) == _norm(tpath):
            skipped.append({"id": nid, "name": n["name"], "reason": "它已经在这个文件夹里"})
            continue
        items.append({"id": nid, "name": n["name"], "from": src, "kind": n.get("kind")})
        seen.add(nid)
    return {"targetId": tid, "targetName": tname, "targetPath": tpath,
            "items": items, "skipped": skipped}, ""


# ------------------------------------------------------------------ id 迁移
def _remap_ids(pairs):
    """按 [(旧路径, 新路径)] 算出 {旧节点 id: 新节点 id}。

    节点 id = md5(路径)[:12]（`__self` 再挂个后缀），所以路径一变 id 就变了；
    子项跟着父目录一起走，所以按「路径前缀」整棵子树一起映射。
    """
    out = {}
    canon = [(_norm(a), os.path.abspath(b)) for a, b in pairs]
    for nid, n in list(store_state.NODES.items()):
        p = n.get("path")
        if not p:
            continue
        pa = os.path.abspath(p)
        for old, new in canon:
            if _norm(pa) == old:
                rel = ""
            elif _norm(pa).startswith(old + os.sep):
                rel = os.path.relpath(pa, os.path.abspath(old))
            else:
                continue
            dest = new if not rel else os.path.join(new, rel)
            new_id = util_common.short_id(dest) + ("__self" if nid.endswith("__self") else "")
            if new_id != nid:
                out[nid] = new_id
            break
    return out


def _migrate_progress(idmap):
    """阅读进度跟着 id 一起搬（progress.json 的主键是节点 id）。"""
    if not idmap:
        return 0
    data = store_progress.load()
    if not data:
        return 0
    moved = 0
    for old, new in idmap.items():
        if old in data and new not in data:
            data[new] = data.pop(old)
            moved += 1
    if moved:
        store_progress.save(data)
    return moved


# ------------------------------------------------------------------ 真搬
def do_move(ids, target_id):
    with store_state.LOCK:
        pl, err = plan(ids, target_id)
        if err:
            return {"ok": False, "msg": err}
        if not pl["items"]:
            return {"ok": False, "msg": "没有可移动的项目",
                    "skipped": pl["skipped"]}

        done, fails = [], []
        try:
            for it in pl["items"]:
                dest = _unique(os.path.join(pl["targetPath"], os.path.basename(it["from"])))
                shutil.move(it["from"], dest)
                done.append({"id": it["id"], "name": it["name"], "from": it["from"],
                             "to": dest, "kind": it["kind"]})
        except Exception as e:
            for d in reversed(done):        # 中途失败：已经搬过去的先原路搬回
                try:
                    shutil.move(d["to"], d["from"])
                except Exception:
                    pass
            return {"ok": False, "msg": "移动失败：%s" % e, "skipped": pl["skipped"]}

        idmap = _remap_ids([(d["from"], d["to"]) for d in done])
        moved_progress = _migrate_progress(idmap)

        return {"ok": True, "moved": len(done), "to": pl["targetName"],
                "title": "已移动 %d 项到「%s」" % (len(done), pl["targetName"]),
                "skipped": pl["skipped"], "progress": moved_progress,
                "items": [{"name": d["name"], "to": d["to"]} for d in done]}
