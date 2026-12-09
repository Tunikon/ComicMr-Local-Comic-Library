# -*- coding: utf-8 -*-
"""封面右键「删除」—— 把卡片挪进 **App 自己的回收站**（绝不进系统回收站）。

为什么不用系统回收站（$Recycle.Bin）：
    · 系统回收站按磁盘各存一份，清空 / 各种「清理工具」会连它一起扫掉；
    · 用户检查打包时要求系统回收站恒为 0 条 —— 我们的删除不能往那儿塞一条；
    · 只有自己管一份，才拿得到「原路径 + 批次 + 阅读进度」这些元数据，将来才能做
      「回收站页 → 恢复 / 彻底删除」，而不是只剩一堆不认得的文件名。

落在哪：**软件数据根里** —— `<BASE>/ComicMrTrash/<批次 id>/<原名>`（开发版 `D:\\ComicMr`，
    打包版 `%APPDATA%\\comicmr`）。盘根上不再另开 `X:\\ComicMrTrash`；跨盘删除时是复制 + 删源，
    同盘是重命名。BASE 写不了（只读安装）才退回 `<DATA>/trash`。
    历史版本留下来的盘根回收站由 `migrate()` 在启动时整批搬进来并改写记账里的落点。

规则（plan 里逐条挡）：
    · 不删 `root`（书库根不是真实目录）、不删 `__self`（文件夹里的散图，删它等于删整个文件夹）；
    · 路径必须在某个库根之内（防止前端传错 id 把库根外面的目录搬走），库根本身也不删；
    · 父子同时选中只删父（子项跟着父目录一起进回收站）；
    · 文件 / 目录都搬，不做任何内容判断。

可回溯：每次删除写一条记录到 `data/trash.json`（保留最近 200 条），记下每一项的
    from / to / 路径 / 名称，以及这些节点原来的阅读进度（按路径存，恢复时按新路径的
    short_id 重新算键）。恢复走 `restore()`：反序搬回，原位置父目录没了就列进 fails。

保留期：删除后**保留 3 天（72 小时）**（`config.TRASH_KEEP_DAYS`）。超过期限的批次在下次打开
    回收站、下次删除或 App 启动时由 `purge()` 直接**彻底删除**（rmtree 自己那份，
    不碰系统回收站），记录一并摘掉。
"""
import os
import sys
import json
import time
import uuid
import shutil

import config
from . import (store_state, store_roots, store_progress, util_common,
               reader_image, reader_epub)

JOURNAL_FILE = os.path.join(store_state.DATA, "trash.json")
MAX_OPS = 200
TRASH_DIR_NAME = config.TRASH_DIR_NAME        # 回收站目录名（放在软件数据根里，见 _trash_base）
KEEP_DAYS = config.TRASH_KEEP_DAYS            # 删除后保留几天，过期自动彻底删掉
# 回收站根：`<BASE>/ComicMrTrash`（开发版 D:\ComicMr、打包版 %APPDATA%\comicmr）
TRASH_ROOT = os.path.join(store_state.BASE, TRASH_DIR_NAME)


# ------------------------------------------------------------------ 日志读写
def _load():
    try:
        with open(JOURNAL_FILE, "r", encoding="utf-8") as f:
            j = json.load(f)
        if isinstance(j, dict) and isinstance(j.get("ops"), list):
            return j
    except Exception:
        pass
    return {"ops": []}


def _save(j):
    j["ops"] = j["ops"][-MAX_OPS:]
    util_common.write_json_atomic(JOURNAL_FILE, j)


def last_op():
    """最近一条还没恢复的记录。"""
    for op in reversed(_load()["ops"]):
        if not op.get("restored"):
            return {"id": op["id"], "at": op["at"], "n": len(op.get("items") or []),
                    "keepDays": KEEP_DAYS}
    return None


def list_ops(limit=60):
    """回收站列表（新→旧）。每项带名字与大小，够界面直接列出来。"""
    purge()                              # 先清到期的：列表里不该出现已经过期的东西
    ops = list(reversed(_load()["ops"]))
    return ops[:max(1, limit)]


# ------------------------------------------------------------------ 路径小工具
def _norm(p):
    return os.path.normcase(os.path.abspath(p))


def _under(path, root):
    """path 是否在 root 之内（不含 root 本身；跨盘 / 非法路径一律 False）。"""
    try:
        a, b = _norm(path), _norm(root)
        return a != b and a.startswith(b + os.sep)
    except (OSError, ValueError):
        return False


def _ancestors(nid):
    out, cur, nodes = [], nid, store_state.NODES
    while True:
        par = (nodes.get(cur) or {}).get("parent")
        if not par:
            return out
        out.append(par)
        cur = par


def _trash_base(src=None):
    """回收站根：**软件数据目录内**（`<BASE>/ComicMrTrash`），不再往每个盘根另开一份。

    BASE 就是程序自己那一份数据根：开发版是 `D:\\ComicMr`，打包版是
    `%APPDATA%\\comicmr`。代价是删除跨盘时要复制一遍（库在 E:、程序在 D:/C: 时），
    换来的是「只占软件自己的目录」：盘根上不再出现 ComicMrTrash，卸载 / 迁移程序时
    回收站跟着一起走。BASE 写不了（极少数只读安装）才退回 `<DATA>/trash`。
    """
    root = TRASH_ROOT
    try:
        os.makedirs(root, exist_ok=True)
        return root
    except OSError:
        return os.path.join(store_state.DATA, "trash")


# ------------------------------------------------------------------ 保留期（3 天 = 72 小时）
def _can_purge(to, root):
    """只允许删「回收站里自己那一批」：to 必须是 <root>/<批次 id>/<原名> 且 root 是登记过的回收站根。"""
    if not (to and root):
        return False
    try:
        nto, nroot = _norm(to), _norm(root)
        batch = os.path.dirname(nto)
        return nto != nroot and os.path.normcase(os.path.dirname(batch)) == nroot
    except (OSError, ValueError):
        return False


def purge(days=None, now=None):
    """把超过保留期（默认 3 天 / 72 小时）的批次**彻底删掉**，并把记录摘掉。

    调用点：打开回收站（`list_books`）、再次删除（`trash`）、App 启动。
    只删 `<回收站根>/<批次 id>/` 这一层自己搬进去的东西（`_can_purge` 校验），
    绝不碰库根、也绝不调用系统回收站；某一项删不掉（被占用 / 权限）时这一批
    记录继续留着，下次再试，不会出现「记录没了、文件还在」。
    """
    days = KEEP_DAYS if days is None else days
    if not days or days <= 0:
        return {"ok": True, "days": 0, "n": 0, "items": 0}
    cut = (time.time() if now is None else now) - days * 86400
    with store_state.LOCK:
        j = _load()
        keep, gone, gone_items = [], [], 0
        rec_drop = 0                          # 只摘掉账本记录（已恢复、无文件可删）的条数
        for op in j["ops"]:
            if (op.get("at") or 0) >= cut:
                keep.append(op)
                continue
            if op.get("restored"):
                # 已恢复的批次只剩一条账本记录（文件早搬回原处了）：过了保留期就一起摘掉，
                # 账本里不该长期躺着和回收站无关的旧条目。只动 json，不碰磁盘。
                rec_drop += 1
                continue
            failed = False
            for it in (op.get("items") or []):
                to, root = it.get("to"), it.get("trashRoot")
                if not _can_purge(to, root):
                    continue
                try:
                    if os.path.isdir(to):
                        shutil.rmtree(to)
                    elif os.path.isfile(to):
                        os.remove(to)
                except OSError as e:
                    failed = True
                    print("trash purge failed:", to, e, file=sys.stderr)
            if failed:
                keep.append(op)          # 留着，下次继续试
                continue
            # 批次目录空了顺手收掉（它的父目录是回收站根，不动根）
            for it in (op.get("items") or []):
                b = os.path.dirname(it.get("to") or "")
                if b and os.path.isdir(b) and not os.listdir(b):
                    try:
                        os.rmdir(b)
                    except OSError:
                        pass
            gone.append(op["id"])
            gone_items += len(op.get("items") or [])
        if gone or rec_drop:
            j["ops"] = keep
            _save(j)
    if gone or rec_drop:
        print("trash purge: 到期彻底删除 %d 批（另摘掉 %d 条已恢复记录）"
              % (len(gone), rec_drop), file=sys.stderr)
    return {"ok": True, "days": days, "n": len(gone), "items": gone_items}


# ------------------------------------------------------------------ 老位置迁移
def _uniq(dest):
    """目标已存在就落 `名字 (2)`，和恢复时的防撞名同一套。"""
    if not os.path.exists(dest):
        return dest
    d, base = os.path.split(dest)
    stem, ext = os.path.splitext(base)
    for i in range(2, 1000):
        cand = os.path.join(d, "%s (%d)%s" % (stem, i, ext))
        if not os.path.exists(cand):
            return cand
    return dest


def _rebase(path, old_to, new_to):
    """把落在 old_to（含它自己）之下的某个落点换算到 new_to 之下；不在就不动。"""
    if not path:
        return path
    try:
        if _norm(path) == _norm(old_to):
            return new_to
        if _under(path, old_to):
            rel = os.path.relpath(os.path.abspath(path), os.path.abspath(old_to))
            return os.path.join(new_to, rel)
    except (OSError, ValueError):
        pass
    return path


def _is_legacy_root(root):
    """只认**历史格式**的回收站根，别的数据目录的 ComicMrTrash 一律不搬。

    历史只有两种：盘根 `X:\\ComicMrTrash`，以及只读安装时退回的
    `<DATA>/trash`。`<BASE>/ComicMrTrash` 是当前格式；如果拿一份别的 profile
    的 trash.json 启动（比如复制测试档案），它的 trashRoot 正是这种当前格式，
    旧逻辑会把这些**真实文件**搬到当前 profile 里 —— 用户原本的回收站就空了。
    """
    try:
        n = _norm(root)
        if os.path.basename(n) == TRASH_DIR_NAME.lower():       # _norm 在 Windows 上会小写
            parent = os.path.dirname(n)
            return os.path.dirname(parent) == parent       # parent 是盘根
        if os.path.basename(n) == "trash" and os.path.basename(os.path.dirname(n)) == "data":
            return True
    except (OSError, ValueError):
        pass
    return False


def migrate():
    """把旧位置的回收站整批搬进 `<BASE>/ComicMrTrash`（启动时跑一次）。

    旧位置是历史写法：每个盘的盘根各开一份 `X:\\ComicMrTrash`，或者退回 `<DATA>/trash`。
    这里按「批次 id」在新根下重建同构目录，把 items 的 `to / trashRoot` 与 books / cover
    的 `trashPath` 一起改写；搬完把空掉的旧批次目录、旧根目录顺手删掉。
    已经在可选的新根里的条目直接跳过 —— 可以反复跑，不会重复搬。

    只搬 `_is_legacy_root()` 认的历史根。当前格式的 `<BASE>/ComicMrTrash` 即使属于
    另一个 profile，也绝不跨 profile 搬：那不是“旧位置”，而是另一份正在使用的回收站。
    """
    root = _trash_base()
    moved, fails = 0, []
    old_roots, old_batches = set(), set()
    with store_state.LOCK:
        j = _load()
        changed = False
        for op in j["ops"]:
            for it in (op.get("items") or []):
                to, old_root = it.get("to"), (it.get("trashRoot") or "")
                if not to or not os.path.exists(to):
                    continue
                if _norm(old_root) == _norm(root) or _under(to, root):
                    continue                      # 已经在新根里
                if not _is_legacy_root(old_root) or not _under(to, old_root):
                    continue                      # 别的 profile / 非法落点，绝不搬
                batch = os.path.join(root, op["id"])
                try:
                    os.makedirs(batch, exist_ok=True)
                except OSError as e:
                    fails.append({"to": to, "msg": "新目录建不出来：%s" % e})
                    continue
                dest = _uniq(os.path.join(batch, os.path.basename(to)))
                try:
                    shutil.move(to, dest)         # 跨盘时是复制 + 删源，慢一些但不会失败
                except Exception as e:
                    fails.append({"to": to, "msg": str(e)})
                    continue
                for bk in (op.get("books") or []):
                    bk["trashPath"] = _rebase(bk.get("trashPath"), to, dest)
                    cov = bk.get("cover") or {}
                    if cov.get("trashPath"):
                        cov["trashPath"] = _rebase(cov.get("trashPath"), to, dest)
                it["to"], it["trashRoot"] = dest, root
                changed = True
                moved += 1
                old_batches.add(os.path.dirname(to))
                if old_root:
                    old_roots.add(old_root)
        if changed:
            _save(j)

    # 旧批次目录空了就收掉；旧根空了也收掉 —— 盘根上不该继续留一个空壳
    for b in old_batches:
        try:
            if b and os.path.isdir(b) and not os.listdir(b):
                os.rmdir(b)
        except OSError:
            pass
    for r in old_roots:
        try:
            if r and os.path.isdir(r) and not os.listdir(r) and _norm(r) != _norm(root):
                os.rmdir(r)
        except OSError:
            pass
    if moved:
        print("trash migrate: 老位置搬进 %s，%d 项" % (root, moved), file=sys.stderr)
    return {"ok": not fails, "root": root, "moved": moved, "fails": fails}


# ------------------------------------------------------------------ 编计划
def plan(ids):
    """算出这次要删哪些（不动磁盘）。返回 (计划, 错误)。"""
    nodes = store_state.NODES
    try:
        roots = [r for r in store_roots.load() if r]
    except Exception:
        roots = []
    idset = set(ids or [])
    items, skipped = [], []
    for nid in (ids or []):
        n = nodes.get(nid)
        if not n:
            skipped.append({"id": nid, "name": nid, "reason": "节点不存在"})
            continue
        if nid == "root":
            skipped.append({"id": nid, "name": n["name"], "reason": "书库根不是磁盘目录"})
            continue
        if nid.endswith("__self"):
            skipped.append({"id": nid, "name": n["name"],
                            "reason": "这些散图属于所在文件夹，请删那个文件夹"})
            continue
        if any(a in idset for a in _ancestors(nid)):
            skipped.append({"id": nid, "name": n["name"], "reason": "所选父文件夹已包含它"})
            continue
        p = n.get("path")
        if not p or not os.path.exists(p):
            skipped.append({"id": nid, "name": n["name"], "reason": "磁盘上找不到它"})
            continue
        if n.get("kind") not in ("folder", "album", "book"):
            skipped.append({"id": nid, "name": n["name"], "reason": "这个类型不支持删除"})
            continue
        if not roots:
            skipped.append({"id": nid, "name": n["name"], "reason": "没有库根目录，拒绝删除"})
            continue
        if not any(_under(p, r) for r in roots):
            skipped.append({"id": nid, "name": n["name"], "reason": "不在库根目录内，拒绝删除"})
            continue
        items.append({"id": nid, "name": n["name"], "from": p, "kind": n.get("kind")})
    return {"items": items, "skipped": skipped}, ""


# ------------------------------------------------------------------ 进度快照
def _snapshot(planned):
    """把要删的这些路径（含各自整棵子树）的阅读进度按**路径**记下来。

    必须在搬动**之前**取：progress.json 的键是节点 id（= md5(路径)），路径一变键就废；
    恢复时用新路径的 short_id 重新算键，才能把「读到第几页」带回去。
    """
    nodes, prog = store_state.NODES, store_progress.load()
    snap, drop = [], []
    for it in planned:
        src = it["from"]
        for nid, n in nodes.items():
            p = n.get("path")
            if not p:
                continue
            pa = os.path.abspath(p)
            if _norm(pa) == _norm(src) or _under(pa, src):
                rec = prog.get(nid)
                if rec:
                    snap.append({"path": pa, "page": rec.get("page", 0),
                                 "at": rec.get("at", 0)})
                drop.append(nid)
    return snap, drop


def _drop_progress(ids):
    if not ids:
        return 0
    with store_state.LOCK:
        data = store_progress.load()
        n = 0
        for k in ids:
            if k in data:
                data.pop(k, None)
                n += 1
        if n:
            store_progress.save(data)
        return n


# ------------------------------------------------------------------ 可读项快照
def _cover_ref(n):
    """节点封面对应的「文件 + 可选 zip 成员」；EPUB 的封面在 zip 里。"""
    pid = n.get("cover")
    pg = store_state.PAGES.get(pid) if pid else None
    if not pg:
        return None
    return {"path": pg.get("path"), "member": pg.get("member")}


def _leaves(planned):
    """把要删的子树里所有**可直接阅读**的节点（相册 / EPUB 单本）拍成一份快照。

    回收站页要「每本被删的单本平铺罗列」，不能只留顶层那一项 —— 删掉一个文件夹时，
    里面几十本单本都要各自出现在列表里。这里存的路径全是**删除前**的：
    封面文件长什么样、在第几册，都是删之前才拿得到（rebuild_tree 之后页 id 全没了）。
    """
    nodes = store_state.NODES
    out, seen = [], set()
    for it in planned:
        src = it["from"]
        for nid, n in nodes.items():
            if nid in seen or not n.get("hasPages"):
                continue
            p = n.get("path")
            if not p:
                continue
            pa = os.path.abspath(p)
            if _norm(pa) == _norm(src) or _under(pa, src):
                seen.add(nid)
                out.append({"id": nid, "name": n["name"],
                            "kind": n.get("kind") or "album",
                            "pageCount": n.get("pageCount", 0),
                            "added": n.get("added", 0),
                            "path": pa, "cover": _cover_ref(n)})
    out.sort(key=lambda b: (b["name"].lower(), b["id"]))
    return out


def _trashed_path(p, done):
    """把删除前的绝对路径换算成回收站里的落点（按 done 里的 from→to 前缀替换）。"""
    if not p:
        return None
    for d in done:
        src, dst = d["from"], d["to"]
        if _norm(p) == _norm(src):
            return dst
        if _under(p, src):
            return os.path.join(dst, os.path.relpath(p, src))
    return None


# ------------------------------------------------------------------ 真删（进回收站）
def trash(ids):
    purge()                              # 顺手清掉到期的批次（在拿锁之前，避免自锁）
    with store_state.LOCK:
        pl, err = plan(ids)
        if err:
            return {"ok": False, "msg": err}
        if not pl["items"]:
            return {"ok": False, "msg": "没有可删除的项目", "skipped": pl["skipped"]}

        # 先取进度快照与「可读单本」快照（此时路径还是原路径），再搬
        snap, drop_ids = _snapshot(pl["items"])
        books = _leaves(pl["items"])

        op_id = uuid.uuid4().hex[:10]
        done = []
        try:
            for it in pl["items"]:
                base = _trash_base(it["from"])
                batch = os.path.join(base, op_id)
                os.makedirs(batch, exist_ok=True)
                dest = os.path.join(batch, os.path.basename(it["from"]))
                shutil.move(it["from"], dest)
                done.append({"id": it["id"], "name": it["name"], "from": it["from"],
                             "to": dest, "kind": it["kind"], "trashRoot": base})
        except Exception as e:
            for d in reversed(done):          # 中途失败：已经挪走的先搬回原处
                try:
                    shutil.move(d["to"], d["from"])
                except Exception:
                    pass
            return {"ok": False, "msg": "删除失败：%s" % e, "skipped": pl["skipped"]}

        dropped = _drop_progress(drop_ids)

        # 把「可读单本」的原路径换算成回收站里的落点 —— 回收站页要凭它画封面、
        # 恢复时也要按它判断还能不能用。
        for bk in books:
            bk["trashPath"] = _trashed_path(bk["path"], done)
            if bk.get("cover"):
                bk["cover"]["trashPath"] = _trashed_path(bk["cover"].get("path"), done)

        op = {"id": op_id, "at": time.time(), "items": done,
              "progress": snap, "books": books, "restored": False}
        j = _load()
        j["ops"].append(op)
        _save(j)
        where = done[0].get("trashRoot") if done else None
        return {"ok": True, "id": op_id, "n": len(done),
                "title": "已移到回收站 %d 项" % len(done),
                "trash": where, "progress": dropped,
                "skipped": pl["skipped"],
                "items": [{"name": d["name"], "to": d["to"]} for d in done]}



# ------------------------------------------------------------------ 恢复
def list_books():
    """回收站页的数据源：**所有还没恢复的批次里、每一本被删的单本**都平铺列出来。

    一堆「文件夹」被删时它里面几十本单本会各自成为一项（book 快照见 `_leaves()`）：
    回收站页不做文件夹结构，所以这里直接摊平，顺序是「最近删的在最前」。
    """
    out = []
    purge()                              # 到期批次先彻底删掉，回收站页只显示还在保留期里的
    now = time.time()
    for op in reversed(_load()["ops"]):
        if op.get("restored"):
            continue
        left = max(0, int((op.get("at", 0) + KEEP_DAYS * 86400 - now + 86399) // 86400)) if KEEP_DAYS > 0 else None
        for bk in (op.get("books") or []):
            cover = bk.get("cover") or {}
            out.append({
                "key": "%s:%s" % (op["id"], bk.get("id")),
                "op": op["id"], "at": op.get("at", 0),
                "name": bk.get("name"), "kind": bk.get("kind"),
                "pageCount": bk.get("pageCount", 0),
                "added": bk.get("added", 0),
                "daysLeft": left, "keepDays": KEEP_DAYS,
                "hasCover": bool(cover.get("trashPath") and os.path.isfile(cover["trashPath"])),
            })
    return out


def cover_of(op_id, key):
    """回收站里某一本的封面「文件 + 可选 zip 成员」；越界一律返回 None。"""
    op = next((o for o in _load()["ops"] if o["id"] == op_id), None)
    if not op:
        return None
    for bk in (op.get("books") or []):
        if bk.get("id") != key:
            continue
        cover = bk.get("cover") or {}
        p = cover.get("trashPath")
        if not p or not os.path.isfile(p):
            return None
        # 只允许读回收站里真实存在的落点：防止拼出一个目录树外的绝对路径
        if not any(_under(p, it["to"]) or _norm(p) == _norm(it["to"])
                   for it in (op.get("items") or [])):
            return None
        return p, cover.get("member")
    return None


# ------------------------------------------------------------------ 打开预览
def _book_of(op_id, key):
    """找「批次 + 单本」这条记录；找不到返回 (None, None)。"""
    op = next((o for o in _load()["ops"] if o["id"] == op_id), None)
    if not op:
        return None, None
    bk = next((b for b in (op.get("books") or []) if b.get("id") == key), None)
    return op, bk


def _in_trash(op, p):
    """这个路径是不是这批真的搬进回收站的东西（防止拼出目录树外的绝对路径）。"""
    if not p:
        return False
    try:
        return any(_under(p, it["to"]) or _norm(p) == _norm(it["to"])
                   for it in (op.get("items") or []))
    except (OSError, ValueError):
        return False


def pages_of(op_id, key):
    """回收站里某一本的页 id 列表 —— 让「回收站里的书也能直接打开阅读」。

    和 `/api/pages` 同一套页 id（`short_id(path|member)`），只是路径指向回收站里的
    **落点**：这里现场把每一页 `register_page()` 注册回 `store_state.PAGES`，
    注册之后 `/api/page`、`/api/thumb`、`/api/pageinfo` 对这些页就照常出图 / 出尺寸，
    阅读器整条链路不用改。

    只读：不往目录树里加节点、不涉及阅读进度（回收站里的书没有进度可写）。
    找不到 / 已损坏 / 越界一律返回 None。
    """
    op, bk = _book_of(op_id, key)
    if not bk:
        return None
    src = bk.get("trashPath")
    if not src or not os.path.exists(src) or not _in_trash(op, src):
        return None

    if os.path.isdir(src):
        try:
            entries = util_common.nat_sorted(list(os.scandir(src)),
                                             key=lambda e: e.name)
        except OSError:
            return None
        pids = [reader_image.register_page({"kind": "file", "path": e.path})
                for e in entries
                if e.is_file() and util_common.is_image_name(e.name)]
    else:
        pids = reader_epub.pages(src)          # 回收站里的 .epub 照样从 zip 里取页

    # 封面转成正常页 id：阅读器中央信息层 / 底栏那张小封面都用它（/api/thumb 认这个 id）
    cover_pid = None
    cov = bk.get("cover") or {}
    cp = cov.get("trashPath")
    if cp and os.path.isfile(cp) and _in_trash(op, cp):
        cover_pid = reader_image.register_page({"kind": "file", "path": cp,
                                                "member": cov.get("member") or ""})

    return {"id": "trash:%s:%s" % (op_id, key), "name": bk.get("name"),
            "raw": bk.get("name"), "kind": bk.get("kind") or "album",
            "pages": pids, "cover": cover_pid}


def restore(op_id="last"):
    """把某一批（默认最近一批未恢复的）从回收站搬回原处。"""
    with store_state.LOCK:
        j = _load()
        ops = j["ops"]
        if op_id in (None, "", "last"):
            cand = [o for o in ops if not o.get("restored")]
            if not cand:
                return {"ok": False, "msg": "回收站里没有可恢复的记录"}
            op = cand[-1]
        else:
            op = next((o for o in ops if o["id"] == op_id), None)
            if not op:
                return {"ok": False, "msg": "找不到这条删除记录"}
            if op.get("restored"):
                return {"ok": False, "msg": "这一批已经恢复过了"}

        restored, fails = [], []
        for it in reversed(op["items"]):           # 反序：先搬走的最后回
            if not os.path.exists(it["to"]):
                fails.append({"name": it["name"], "reason": "回收站里已找不到它"})
                continue
            parent = os.path.dirname(it["from"])
            if not os.path.isdir(parent):
                fails.append({"name": it["name"], "reason": "原位置所在的文件夹已不存在"})
                continue
            dest = it["from"]
            if os.path.exists(dest):
                d, base = os.path.split(dest)
                stem, ext = os.path.splitext(base)
                for i in range(2, 1000):
                    cand = os.path.join(d, "%s (%d)%s" % (stem, i, ext))
                    if not os.path.exists(cand):
                        dest = cand
                        break
            try:
                shutil.move(it["to"], dest)
            except Exception as e:
                fails.append({"name": it["name"], "reason": str(e)})
                continue
            restored.append({"orig": it["from"], "from": it["to"], "to": dest})

        if not restored:
            return {"ok": False, "msg": "没能恢复", "fails": fails}

        # 进度按路径回填：快照里存的是**原路径**，这里按「原路径 → 恢复后的落点」做前缀替换，
        # 再用 short_id 重算节点 id（id 就是路径的 md5，名字变成「X (2)」时 id 也随之变）。
        prog_data = store_progress.load()
        pairs = [(_norm(r["orig"]), os.path.abspath(r["to"])) for r in restored]
        back = 0
        for rec in (op.get("progress") or []):
            pa = os.path.abspath(rec.get("path") or "")
            for old, new in pairs:
                if _norm(pa) == old:
                    dest = new
                elif _norm(pa).startswith(old + os.sep):
                    dest = os.path.join(new, os.path.relpath(pa, os.path.abspath(old)))
                else:
                    continue
                new_id = util_common.short_id(dest)
                if new_id not in prog_data:
                    prog_data[new_id] = {"page": rec.get("page", 0), "at": rec.get("at", 0)}
                    back += 1
                break
        if back:
            store_progress.save(prog_data)

        op["restored"] = True
        op["restoreAt"] = time.time()
        _save(j)
        return {"ok": True, "id": op["id"], "n": len(restored), "fails": fails,
                "progress": back, "title": "已从回收站恢复 %d 项" % len(restored)}


def _restore_book_in(op, bk):
    """把这一本从回收站搬回原处（调用方持锁、负责 _save）。

    返回 {ok, to, progress, name, msg}：只做「建父目录 → 防撞名 → 搬 → 回填进度」，
    不动账本；从 books / items 里摘掉这一步交给 `_drop_book()`。
    """
    src, dest = bk.get("trashPath"), bk.get("path")
    if not src or not os.path.exists(src):
        return {"ok": False, "name": bk.get("name"), "msg": "回收站里已经找不到它的文件"}
    # 只允许放回库根之内：和删除时的规则对称，别让一条坏记录把文件丢到盘上任意位置
    try:
        roots = [r for r in store_roots.load() if r]
    except Exception:
        roots = []
    if not any(_under(dest, r) or _norm(dest) == _norm(r) for r in roots):
        return {"ok": False, "name": bk.get("name"), "msg": "原位置不在任何库根里，已跳过"}

    parent = os.path.dirname(dest)
    try:
        if not os.path.isdir(parent):
            os.makedirs(parent, exist_ok=True)     # 原父文件夹还在回收站里时按需补出来
    except OSError as e:
        return {"ok": False, "name": bk.get("name"), "msg": "建不回上一层文件夹：%s" % e}
    target = dest
    if os.path.exists(target):
        d, base = os.path.split(target)
        stem, ext = os.path.splitext(base)
        for i in range(2, 1000):
            cand = os.path.join(d, "%s (%d)%s" % (stem, i, ext))
            if not os.path.exists(cand):
                target = cand
                break
    try:
        shutil.move(src, target)
    except Exception as e:
        return {"ok": False, "name": bk.get("name"), "msg": "恢复失败：%s" % e}

    # 进度按路径回填（只回这一本子树里的记录）
    back = 0
    prog_data = store_progress.load()
    for rec in (op.get("progress") or []):
        pa = os.path.abspath(rec.get("path") or "")
        if _norm(pa) == _norm(bk.get("path")) or _under(pa, bk.get("path")):
            rel = os.path.relpath(pa, os.path.abspath(bk.get("path")))
            np = target if rel == "." else os.path.join(target, rel)
            new_id = util_common.short_id(np)
            if new_id not in prog_data:
                prog_data[new_id] = {"page": rec.get("page", 0), "at": rec.get("at", 0)}
                back += 1
    if back:
        store_progress.save(prog_data)
    return {"ok": True, "name": bk.get("name"), "to": target, "progress": back}


def _drop_book(op, bk):
    """把搬走的那一本从账本里摘掉；这一批顶层条目全空了就标成已恢复。

    顺手收掉「刚刚被搬空」的目录：回收站把一本放回去之后，它原来待的那层文件夹、
    再上一层批次目录如果已经空了就一起删掉 —— 否则回收站里会留下一串空壳目录，
    条目又因为「目录还存在」而永远算活着，记录要等 7 天到期才清。
    """
    key = bk.get("id")
    op["books"] = [b for b in (op.get("books") or []) if b.get("id") != key]
    touches = [os.path.dirname(it.get("to") or "") for it in (op.get("items") or [])]
    alive = []
    for it in (op.get("items") or []):
        to = it.get("to")
        if not to or not os.path.exists(to):
            continue
        if os.path.isdir(to):
            try:
                if not os.listdir(to):
                    os.rmdir(to)
                    _prune_empty_parent(os.path.dirname(to))
                    continue
            except OSError:
                pass
        alive.append(it)
    op["items"] = alive
    # 搬空了的那本原来待的文件夹、以及它上面的批次目录，只要空了就一起收掉
    for d in touches:
        if d:
            _prune_empty_parent(d, TRASH_ROOT)
            _prune_empty_parent(os.path.dirname(d), TRASH_ROOT)
    if not alive:
        op["restored"] = True
        op["restoreAt"] = time.time()


def _prune_empty_parent(d, stop=None):
    """把空掉的祖先目录往上收一层（到回收站根就停）。"""
    try:
        if not d or not os.path.isdir(d):
            return
        if stop and _norm(d) == _norm(stop):
            return
        if not os.listdir(d):
            os.rmdir(d)
    except OSError:
        pass


def restore_book(op_id, key):
    """只恢复**一本**（保留的单本恢复入口：`/api/trash/restore_book`）。

    和 `restore()` 的整批搬回不同，这里只搬这一本自己的目录 / 文件：原父目录可能
    还躺在回收站里（当初删的是它上面那层文件夹），那就按需把父目录建出来，把这一本
    放回去；同一批里其余的仍留在回收站。
    """
    with store_state.LOCK:
        j = _load()
        op = next((o for o in j["ops"] if o["id"] == op_id), None)
        if not op:
            return {"ok": False, "msg": "找不到这条删除记录"}
        if op.get("restored"):
            return {"ok": False, "msg": "这一批已经恢复过了"}
        bk = next((b for b in (op.get("books") or []) if b.get("id") == key), None)
        if not bk:
            return {"ok": False, "msg": "回收站里找不到这一本"}
        r = _restore_book_in(op, bk)
        if not r.get("ok"):
            return {"ok": False, "msg": r.get("msg")}
        _drop_book(op, bk)
        _save(j)
        return {"ok": True, "id": op["id"], "key": key, "to": r["to"],
                "progress": r.get("progress", 0), "name": bk.get("name"),
                "title": "已恢复「%s」" % (bk.get("name") or "这本书")}


def restore_books(pairs):
    """多选批量恢复：`pairs` = [{op, key}, …]（回收站页多选后点「恢复」）。

    和单本恢复同样的搬运规则，但**只加一次锁、只落一次盘** —— 页面一次勾十几本时
    不会反复改写 trash.json；搬完由接口统一 `rebuild_tree()` 一次。
    """
    ok, fails = [], []
    with store_state.LOCK:
        j = _load()
        for p in (pairs or []):
            op_id = (p or {}).get("op") or ""
            key = (p or {}).get("key") or ""
            op = next((o for o in j["ops"] if o["id"] == op_id), None)
            if not op:
                fails.append({"name": key, "msg": "找不到这条删除记录"})
                continue
            if op.get("restored"):
                fails.append({"name": key, "msg": "这一批已经恢复过了"})
                continue
            bk = next((b for b in (op.get("books") or []) if b.get("id") == key), None)
            if not bk:
                fails.append({"name": key, "msg": "回收站里找不到这一本"})
                continue
            r = _restore_book_in(op, bk)
            if not r.get("ok"):
                fails.append({"name": bk.get("name") or key, "msg": r.get("msg")})
                continue
            _drop_book(op, bk)
            ok.append({"name": bk.get("name"), "to": r["to"], "progress": r.get("progress", 0)})
        if ok:
            _save(j)
    n = len(ok)
    return {"ok": bool(ok), "n": n, "names": [x["name"] for x in ok], "fails": fails,
            "progress": sum(x.get("progress", 0) for x in ok),
            "msg": None if ok else "没能恢复",
            "title": ("已恢复 %d 本" % n) if ok else "没能恢复"}
