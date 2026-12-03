"""库目录 mtime 快照 —— 「书库有没有变」的快速判定。（从 scanner_folder.py 拆出）

「自动刷新书库」不是常驻监听，而是启动 / 回前台时按目录比对一次，有变化才去合并。
这里同样只 stat 每个目录的 mtime：新增 / 删除 / 改名 / 往某目录里放进新文件，都会改动该目录的
mtime。只做「有没有变」的快速判定，至于「变了以后怎么重建」在 scanner_refresh.py。

这一层故意不认识节点：读写的就是 {目录路径: mtime} 和「库根直接子项名单」两样东西，
所以放在最底层，建树与增量重扫都能直接用它，不会和 scanner_folder 互相 import。
"""
import os
import sys
import json

import config
from . import store_state, store_roots, util_common


# ------------------------------------------------ 库目录 mtime 快照（自动刷新书库）
# 有变化才去合并书库。这里同样只 stat 每个目录的 mtime：
#   新增 / 删除 / 改名 / 往某目录里放进新文件，都会改动该目录的 mtime。
# 只做「有没有变」的快速判定；判定为「变了」之后仍然走一次完整重建
# （rebuild_tree 约 10s，但只在真的有变化时发生）。
def scan_stamp():
    snap = {}
    for lib_root in store_roots.load():
        if not os.path.isdir(lib_root):
            continue
        for dirpath, _dirnames, _files in os.walk(lib_root):
            try:
                snap[dirpath] = int(os.stat(dirpath).st_mtime)
            except OSError:
                continue
    return snap


def _root_entry_names(roots):
    """库根的直接子项名单。Windows 上目录 mtime 可能延迟刷新（同一秒内的增删识别
    不到），所以库根层额外存一份条目名单，比对名单比比对 mtime 可靠。"""
    out = {}
    for root in roots:
        names = []
        try:
            for e in os.scandir(root):
                if e.name in config.EXCLUDE_NAMES:
                    continue
                try:
                    if e.is_dir() or (e.is_file() and
                                      util_common.is_book_name(e.name)):
                        names.append(e.name)
                except OSError:
                    continue
        except OSError:
            continue
        out[root] = sorted(names)
    return out


def _read_stamp():
    """返回 (目录快照, 快照时记录的库根列表, 库根直接子项名单)。
    兼容早期「只有目录、没有 roots」的扁平格式，也兼容没有 entries 的旧格式。"""
    try:
        with open(store_state.STAMP_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {}, None, None
    if isinstance(data, dict) and "dirs" in data:
        return data.get("dirs") or {}, data.get("roots"), data.get("entries")
    return (data if isinstance(data, dict) else {}), None, None


def save_stamp():
    roots = store_roots.load()
    snap = scan_stamp()
    payload = {"roots": roots, "dirs": snap, "entries": _root_entry_names(roots)}
    try:
        util_common.write_json_atomic(store_state.STAMP_FILE, payload, indent=None)
    except OSError as e:
        print("stamp write failed:", e, file=sys.stderr)
    return snap
