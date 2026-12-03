# -*- coding: utf-8 -*-
"""失效数据 / 缓存自动清理（纯后端：无接口、无界面、无提示）。

动机：整个项目拿「路径 md5」当实体身份（``util_common.short_id``），书一旦被删、
改名、搬家，旧 id 上的记录就永远查不到；缩略图 / 裁边图 / 页尺寸也按页 id 记账。
这些孤儿没有任何代码回收，data 与 store 会一路变大（实测真实档案里
334 条进度有 316 条对不上现存文件、epub 索引 1483 条、页尺寸 14119 条）。

清理时机：每次建树 / 增量重扫的末尾（``scanner_folder.build_tree``、
``scanner_refresh.incremental_refresh``），频率由 ``data/gc.json`` 里的时间戳闸住。

三层保险 —— 任何一层不满足就整轮跳过，宁可不清也不误删：

    库根保险    roots.json 里每个库根都必须存在、能 scandir；开了「显示库根」时
                树里必须有对应节点（空目录除外）。U 盘没插 / 盘符变了时不清，
                否则一次扫描就会把整个书库的进度当成孤儿删光。
    进度宽限    progress.json 的孤儿记录要持续消失 ≥ ``GRACE_DAYS`` 天才删，
                误扫、临时挪走、改个名又改回来都不会立刻丢进度。
    频率闸门    两次清理至少间隔 ``MIN_INTERVAL`` 秒（重建书库很频繁，
                清理没必要每次都跟着跑）。

清理口径：

    progress.json     键不在当前树上、且超过宽限期 → 删（形状坏掉的立即删）
    epub_cache.json   键 = md5(路径|大小|mtime)，不再由任何现存 .epub 生成 → 删
    page_info.json    页 id 不在当前树上任何节点的 pages 里 → 删
    crop.json         同上 → 删，连带删掉对应的裁边图文件
    store\\thumbs     文件名里的页 id 不在树上 → 删；老口径 32 位纯 md5（回收站
                      封面 / 旧版遗留）过了回收站保留期 → 删；总量超 ``THUMB_CAP``
                      按 mtime 从旧到新删到 ``THUMB_KEEP`` 比例
    store\\crop       超过 ``CROP_MAX_AGE`` 天的裁边图 → 删；总量超 ``CROP_CAP``
                      同上（裁边图是整页尺寸，最容易把磁盘吃满）

刻意不碰的东西（各自已经有边界，重复处理只增加风险）：

    covers.json       apply_overrides() 每次建树后已按「节点还在不在」剪过
    trash.json        trash.purge() 按 TRASH_KEEP_DAYS 到期彻底删批次
    jmcomic_cache.json  JM 判定结论的镜像，体积跟外部数据源走，不随书库增长
    tree_ids.json     改名识别的上一份签名，固定一份、整份重写
"""
import hashlib
import json
import os
import re
import sys
import time

import config
from . import (reader_epub, reader_pages, store_progress, store_roots,
               store_state, util_common)

STATE_FILE = os.path.join(store_state.DATA, "gc.json")

# 两次清理的最小间隔（秒）
MIN_INTERVAL = 6 * 3600
# progress.json 孤儿记录的宽限期（秒）：消失不满这么多天先留着
GRACE_DAYS = 7 * 86400
# 缩略图总量上限与超限后保留比例
THUMB_CAP = 256 * 1024 * 1024
THUMB_KEEP = 0.8
# 裁边图总量上限 / 最长保留期 / 超限后保留比例
CROP_CAP = 256 * 1024 * 1024
CROP_KEEP = 0.8
CROP_MAX_AGE = 30 * 86400
# 老口径（32 位纯 md5）缩略图的保留期：回收站封面要活过保留期，再多留两天余量
REF_AGE = (max(int(getattr(config, "TRASH_KEEP_DAYS", 7)), 1) + 2) * 86400
# 崩溃残留的 .tmp 至少放一天，避免和正在写的临时文件抢
TMP_AGE = 86400

# 当前口径：<12 位页 id>_<宽>x<高>_<校验>.jpg
_THUMB_RE = re.compile(r"^([0-9a-f]{12})_\d+x\d+_[0-9a-f]+\.jpg$")
# 老口径：纯 32 位 md5（回收站封面 thumb_ref 也是这个形状）
_LEGACY_RE = re.compile(r"^[0-9a-f]{32}\.jpg$")


# --------------------------------------------------------------- 记账（data/gc.json）
def _state():
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save_state(stats):
    try:
        util_common.write_json_atomic(STATE_FILE, stats, indent=None)
    except OSError as e:
        print("gc state write failed:", e, file=sys.stderr)


# --------------------------------------------------------------- 保险
def _roots_reason():
    """库根是否都可信；返回 None 表示可以清理，否则返回跳过原因。"""
    roots = store_roots.load()
    if not roots:
        return "no-roots"
    nodes = store_state.NODES
    if not nodes or "root" not in nodes:
        return "no-tree"
    for root in roots:
        try:
            if not os.path.isdir(root):
                return "root-missing"
            with os.scandir(root) as it:
                has_entries = next(it, None) is not None
        except OSError:
            return "root-unreadable"
        # 开了「显示库根」时，库根自己有节点；有内容的库根却找不到节点 = 扫描没成
        if getattr(config, "SHOW_LIBRARY_ROOTS", True) and has_entries:
            if util_common.short_id(root) not in nodes:
                return "root-not-scanned"
    return None


# --------------------------------------------------------------- 各存储的清理
def _prune_progress(live, now):
    """删掉「已经不在树上、且超过宽限期」的进度；形状坏掉的记录立即删。"""
    data = store_progress.load()
    if not isinstance(data, dict):
        return 0
    dead = []
    for key, rec in data.items():
        if key in live:
            continue
        if not isinstance(rec, dict) or not isinstance(rec.get("page"), int):
            dead.append(key)
            continue
        at = rec.get("at")
        if not isinstance(at, (int, float)) or at <= 0 or now - at >= GRACE_DAYS:
            dead.append(key)
    for key in dead:
        data.pop(key, None)
    if dead:
        store_progress.save(data)
    return len(dead)


def _prune_epub(nodes):
    """epub 索引的键里混了路径、大小、mtime：现存文件重新算一遍，算不出来的删。"""
    keys = set()
    for node in nodes.values():
        if node.get("kind") != "book":
            continue
        path = node.get("path")
        if not path:
            continue
        try:
            st = os.stat(path)
        except OSError:
            continue
        keys.add(hashlib.md5(("%s|%d|%d" % (path, st.st_size, int(st.st_mtime)))
                             .encode("utf-8", "replace")).hexdigest())
    cache = reader_epub.CACHE
    if not isinstance(cache, dict) or not cache:
        return 0
    # 扫描期间别的线程可能正在往 CACHE 里插条目（_members 不加锁），
    # 迭代中途变长会抛 RuntimeError；这里只取一份快照，取不稳就这轮不清。
    try:
        dead = [k for k in list(cache) if k not in keys]
    except RuntimeError:
        return 0
    if not dead:
        return 0
    with store_state.LOCK:
        for k in dead:
            cache.pop(k, None)
        reader_epub.save_cache()
    return len(dead)


def _prune_pages(live_pids):
    """页尺寸 / 裁框按页 id 记账：树里已经没有的页整条删，并删对应裁边图。

    返回 (删掉的尺寸条数, 删掉的裁框条数, 删掉的裁边图文件数)。
    """
    reader_pages._load()
    with reader_pages._LOCK:
        info = reader_pages._INFO
        box = reader_pages._BOX
        if not isinstance(info, dict) or not isinstance(box, dict):
            return 0, 0, 0
        dead_info = [k for k in info if k not in live_pids]
        dead_box = [k for k in box if k not in live_pids]
        for k in dead_info:
            info.pop(k, None)
        for k in dead_box:
            box.pop(k, None)
        if dead_info:
            reader_pages._write_json(store_state.PAGEINFO_FILE, info)
        if dead_box:
            reader_pages._write_json(store_state.CROP_FILE, box)
    gone = 0
    for pid in dead_box:
        path = os.path.join(store_state.CROPS, reader_pages._crop_key(pid))
        try:
            os.remove(path)
            gone += 1
        except FileNotFoundError:
            pass
        except OSError:
            pass
    return len(dead_info), len(dead_box), gone


def _trim(kept, cap, ratio):
    """总量超上限时按 mtime 从旧到新删到 ``cap * ratio``，返回 (个数, 字节)。"""
    total = sum(size for _, size, _ in kept)
    if total <= cap:
        return 0, 0
    kept.sort()
    limit = int(cap * ratio)
    gone = freed = 0
    for _mtime, size, path in kept:
        if total <= limit:
            break
        try:
            os.remove(path)
            total -= size
            gone += 1
            freed += size
        except OSError:
            pass
    return gone, freed


def _sweep_thumbs(live_pids, now):
    """缩略图：页 id 不在树上 → 删；老口径过期 → 删；总量超限 → 删最旧的。"""
    kept = []
    gone = freed = 0
    try:
        entries = list(os.scandir(store_state.THUMBS))
    except OSError:
        entries = []
    for e in entries:
        try:
            if not e.is_file():
                continue
            st = e.stat()
        except OSError:
            continue
        name = e.name
        m = _THUMB_RE.match(name)
        if m:
            if m.group(1) not in live_pids:
                try:
                    os.remove(e.path)
                    gone += 1
                    freed += st.st_size
                except OSError:
                    continue
            else:
                kept.append((st.st_mtime, st.st_size, e.path))
            continue
        if _LEGACY_RE.match(name):
            if st.st_mtime < now - REF_AGE:
                try:
                    os.remove(e.path)
                    gone += 1
                    freed += st.st_size
                except OSError:
                    pass
            else:
                kept.append((st.st_mtime, st.st_size, e.path))
            continue
        if name.endswith(".tmp") and st.st_mtime < now - TMP_AGE:
            try:
                os.remove(e.path)
                gone += 1
                freed += st.st_size
            except OSError:
                pass
    n, f = _trim(kept, THUMB_CAP, THUMB_KEEP)
    return gone + n, freed + f


def _sweep_crops(now):
    """裁边图：超过最长保留期 → 删；总量超限 → 删最旧的。"""
    kept = []
    gone = freed = 0
    try:
        entries = list(os.scandir(store_state.CROPS))
    except OSError:
        entries = []
    for e in entries:
        try:
            if not e.is_file():
                continue
            st = e.stat()
        except OSError:
            continue
        old = st.st_mtime < now - CROP_MAX_AGE
        tmp = e.name.endswith(".tmp") and st.st_mtime < now - TMP_AGE
        if old or tmp:
            try:
                os.remove(e.path)
                gone += 1
                freed += st.st_size
            except OSError:
                pass
        else:
            kept.append((st.st_mtime, st.st_size, e.path))
    n, f = _trim(kept, CROP_CAP, CROP_KEEP)
    return gone + n, freed + f


# --------------------------------------------------------------- 入口
def maybe_run(force=False):
    """建树 / 重扫末尾调用一次。返回清理统计（跳过时带 ``skipped`` 原因）。

    ``force=True`` 只给测试用：绕过频率闸门，保险照旧生效。
    """
    now = time.time()
    last = _state().get("at") or 0
    try:
        last = float(last)
    except (TypeError, ValueError):
        last = 0
    if not force and now - last < MIN_INTERVAL:
        return {"skipped": "recent"}

    reason = _roots_reason()
    if reason:
        return {"skipped": reason}

    t0 = time.time()
    live = set(store_state.NODES)
    live_pids = set()
    for node in store_state.NODES.values():
        live_pids.update(node.get("pages") or ())
    stats = {
        "at": now,
        "progress": _prune_progress(live, now),
        "epub": _prune_epub(store_state.NODES),
    }
    info_n, box_n, files_n = _prune_pages(live_pids)
    stats.update({"pageinfo": info_n, "cropbox": box_n, "cropfiles": files_n})
    thumbs_n, thumbs_free = _sweep_thumbs(live_pids, now)
    crops_n, crops_free = _sweep_crops(now)
    stats.update({"thumbs": thumbs_n, "crops": crops_n,
                  "freed": thumbs_free + crops_free,
                  "ms": int((time.time() - t0) * 1000)})
    _save_state(stats)

    removed = (stats["progress"] + stats["epub"] + stats["pageinfo"] +
               stats["cropbox"] + stats["thumbs"] + stats["crops"])
    if removed:
        print("gc: 进度 %d / epub %d / 页尺寸 %d / 裁框 %d / 缩略图 %d / 裁边图 %d，"
              "释放 %.1f MB（%d ms）"
              % (stats["progress"], stats["epub"], stats["pageinfo"],
                 stats["cropbox"], stats["thumbs"], stats["crops"],
                 stats["freed"] / 1048576.0, stats["ms"]), file=sys.stderr)
    return stats
