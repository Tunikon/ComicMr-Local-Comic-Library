# -*- coding: utf-8 -*-
"""目录树扫描 —— 本项目的结构核心。

节点只有三种：
    folder  进去还是一层封面网格
    album   散图，进去就是阅读器
    book    .epub，进去就是阅读器
不做任何「作品 / 章节 / 卷」语义解析，标题一律用文件夹 / 文件原名。

每个节点额外记两个仅供本地使用的字段：
    path   真实磁盘路径，只留在后端（slim_nodes 不下发），供 /api/reveal 打开资源管理器
    added  文件 / 文件夹的 mtime（秒），作为「添加日期」的本地近似，
           只供顶部功能栏的「添加日期」两档排序使用（「最近添加」筛选已删除）
"""
import os
import sys
import time

import config
from . import (store_state, store_roots, util_common, reader_image, reader_epub,
               store_covers, store_rename, store_gc, store_jmcomic)
from .scanner_stamp import save_stamp   # 建树末尾写一份 mtime 快照给增量重扫用


def cover_of(pages):
    if not pages:
        return None
    return pages[min(max(0, config.COVER_INDEX), len(pages) - 1)]


def new_node(nid, name, kind, parent, children=None, cover=None, pages=None,
             path=None, added=None, raw=None):
    if added is None:
        try:
            added = os.path.getmtime(path) if path else 0.0
        except OSError:
            added = 0.0
    store_state.NODES[nid] = {
        "id": nid, "name": name, "kind": kind, "parent": parent,
        "children": children or [], "cover": cover,
        "pages": pages or [],
        "childCount": len(children or []),
        "pageCount": len(pages or []),
        "hasPages": bool(pages),
        "path": path, "added": added,
        # raw = 磁盘上的原名（书去掉扩展名）。「智能重命名」关掉时界面用它，
        "raw": raw or name,
    }
    return nid


def make_book_node(path, filename, parent):
    """一个 .epub 就是一张封面卡片，点进去直接读。"""
    pages = reader_epub.pages(path)
    if not pages and config.HIDE_EMPTY_FOLDERS:
        return None
    nid = util_common.short_id(path)
    return new_node(nid, util_common.display_name(filename, True, False, path), "book", parent,
                    cover=cover_of(pages), pages=pages, path=path,
                    # 原名保留扩展名：关掉「智能重命名」时才看得出与清洗名的差别，
                    raw=filename)


def scan_dir(path, raw_name, parent, depth=0):
    """把「一个文件夹」变成一个节点：有子项就是封面网格，只有图片就是可读节点。"""
    if depth > 12:
        return None
    try:
        entries = list(os.scandir(path))
    except OSError as e:
        print("scan failed:", path, e, file=sys.stderr)
        return None

    dirs, files = [], []
    for e in entries:
        if e.name in config.EXCLUDE_NAMES:
            continue
        try:
            if e.is_dir():
                dirs.append(e)
            elif e.is_file():
                files.append(e)
        except OSError:
            continue
    dirs = util_common.nat_sorted(dirs, key=lambda e: e.name)
    files = util_common.nat_sorted(files, key=lambda e: e.name)

    images_files = [e for e in files
                    if util_common.is_image_name(e.name)]
    books = [e for e in files
             if util_common.is_book_name(e.name)]

    nid = util_common.short_id(path)
    # 两种口径各算一次：多本（下面还有子项）只换连接符，单本认卷号出「第 N 卷」
    name_single = util_common.display_name(raw_name, False, False, path)
    name_multi = util_common.display_name(raw_name, False, True, path)

    # 子项按名字统一自然排序，文件夹与书籍混排时顺序与资源管理器一致
    items = ([(e.name, "dir", e.path) for e in dirs] +
             [(e.name, "book", e.path) for e in books])
    items.sort(key=lambda t: util_common.sort_key(t[0]))
    children = []
    for child_name, kind, child_path in items:
        child = (scan_dir(child_path, child_name, nid, depth + 1)
                 if kind == "dir" else
                 make_book_node(child_path, child_name, nid))
        if child:
            children.append(child)

    image_pages = [reader_image.register_page({"kind": "file", "path": e.path})
                   for e in images_files]
    image_cover = cover_of(image_pages)

    # 文件夹里直接放着的图片，单独做一张卡片（标题用文件夹原名）
    if image_pages and children:
        self_name = (name_single if config.SELF_ALBUM_NAME_MODE == "folder"
                     else config.SELF_ALBUM_NAME)
        self_id = nid + "__self"
        new_node(self_id, self_name, "album", nid,
                 cover=image_cover, pages=image_pages, path=path, raw=raw_name)
        children.insert(0, self_id)

    if not children and not image_pages and config.HIDE_EMPTY_FOLDERS:
        return None

    # 父级封面沿用第一张可用的子项封面，避免重复递归扫描
    cover = image_cover
    if not cover:
        cover = next((store_state.NODES[c]["cover"] for c in children
                      if store_state.NODES[c].get("cover")), None)

    if children:
        return new_node(nid, name_multi, "folder", parent,
                        children=children, cover=cover, path=path, raw=raw_name)
    return new_node(nid, name_single, "album", parent,
                    cover=image_cover, pages=image_pages, path=path, raw=raw_name)


def _root_entries(lib_root, parent):
    """扫描一个库根下的第一级条目，返回节点 id 列表。"""
    kids = []
    try:
        entries = util_common.nat_sorted(list(os.scandir(lib_root)),
                                   key=lambda e: e.name)
    except OSError:
        return kids
    for e in entries:
        if e.name in config.EXCLUDE_NAMES:
            continue
        try:
            if e.is_dir():
                c = scan_dir(e.path, e.name, parent, 1)
            elif (e.is_file() and
                  util_common.is_book_name(e.name)):
                c = make_book_node(e.path, e.name, parent)
            else:
                c = None
        except OSError:
            c = None
        if c:
            kids.append(c)
    return kids


def build_tree(prev=None):
    """重建整棵树。``prev`` = 重建前的节点签名（见 store_rename）：只有增量重扫
    已经删过一部分节点时才需要外面传进来；否则这里自己拍/自己读上次落盘的快照。

    整轮扫描（含 5000 多个显示名）只用一份配置与结论缓存，开扫前后各开关一次会话。"""
    store_jmcomic.begin_scan()
    try:
        return _build_tree(prev)
    finally:
        store_jmcomic.end_scan()


def _build_tree(prev=None):
    prev = store_rename.before() if prev is None else prev
    store_state.PAGES.clear()
    store_state.NODES.clear()
    root_children = []
    roots = store_roots.load()
    for lib_root in roots:
        if not os.path.isdir(lib_root):
            print("library root missing:", lib_root, file=sys.stderr)
            continue
        base = os.path.basename(os.path.normpath(lib_root))
        if config.SHOW_LIBRARY_ROOTS:
            rid = util_common.short_id(lib_root)
            kids = _root_entries(lib_root, rid)
            cov = next((store_state.NODES[c]["cover"] for c in kids
                        if store_state.NODES[c].get("cover")), None)
            if kids or not config.HIDE_EMPTY_FOLDERS:
                new_node(rid, util_common.display_name(base, False, True, lib_root), "folder", "root",
                         children=kids, cover=cov, path=lib_root, raw=base)
                root_children.append(rid)
        else:
            root_children.extend(_root_entries(lib_root, "root"))

    root_cover = next((store_state.NODES[c]["cover"] for c in root_children
                       if store_state.NODES[c].get("cover")), None)
    # 书库根节点没有自己的目录，资源管理器就打开第一个库根
    new_node("root", "书库", "root", None,
             children=root_children, cover=root_cover,
             path=roots[0] if roots else None)

    # 手动「设为封面」落盘的条目最后贴回来：自动口径只管第一遍，
    # 用户选过的封面优先级更高（源节点已经不在树上的记录在这里被丢掉）
    # 改名识别必须先跑：它把这批记录的旧 id 换成新 id，apply_overrides 才不会
    # 把「源节点不在树上」误判成失效。
    remapped = store_rename.reconcile(prev)
    store_covers.apply_overrides()

    reader_epub.save_cache()
    store_state.TREE.update({"built": time.time(), "roots": roots,
                             "remapped": remapped})
    save_stamp()
    store_rename.save_snapshot()
    # 树是完整的，此刻才敢判断「谁不在树上」：清孤儿进度 / 失效缓存，
    # 频率由 store_gc 里的时间戳闸住，库根不可信时整轮跳过（见 store_gc）
    store_gc.maybe_run()
    return store_state.TREE


def refresh_names():
    """只按当前「智能重命名」配置重算节点标题，不重扫磁盘。

    改一个开关就全量重扫（走一遍 scandir + 分页 + 封面）要 3–5 s，而这些
    配置只影响**显示名**，目录结构、分页、封面都没变。所以这里直接拿节点
    上已有的 ``raw`` 重算 ``name``：条目数、顺序、封面、阅读进度全部原地保留。

    单本 / 多本口径与建树时一致：
        book（.epub） → 单本
        album（散图） → 单本
        folder（有子项）→ 多本
        ``__self``（文件夹自带散图那张卡）与「书库」根节点 → 名字固定，不参与
    """
    store_jmcomic.begin_scan()      # 5000 多个名字共用一份配置，别逐个读盘
    try:
        return _refresh_names()
    finally:
        store_jmcomic.end_scan()


def _refresh_names():
    changed = 0
    for nid, node in store_state.NODES.items():
        kind = node.get("kind")
        raw = node.get("raw")
        if not raw or nid == "root" or nid.endswith("__self"):
            continue
        if kind == "book":
            name = util_common.display_name(raw, True, False, node.get("path"))
        elif kind == "folder":
            name = util_common.display_name(raw, False, True, node.get("path"))
        elif kind == "album":
            name = util_common.display_name(raw, False, False, node.get("path"))
        else:
            continue
        if name != node.get("name"):
            node["name"] = name
            changed += 1
    store_state.TREE["namesAt"] = time.time()
    return changed
