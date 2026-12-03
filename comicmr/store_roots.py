# -*- coding: utf-8 -*-
"""库根目录管理 —— 用户在界面里添加/移除的根目录，存在 data/roots.json。

用户自己挑一个本机文件夹作为库根，该文件夹下的内容按目录树逐级展开。
config.py 的 DEFAULT_ROOTS 只在 roots.json 尚不存在时播种一次，之后一律以
roots.json 为准；删空了也不会被配置重新填回来。
"""
import json
import os
import threading

from . import store_state, util_common

_LOCK = threading.Lock()
ROOTS_FILE = store_state.ROOTS_FILE


def _norm(path):
    raw = (path or "").strip().strip('"').strip("'")
    return os.path.normpath(os.path.abspath(raw)) if raw else ""


def _seed():
    """播种用的初始库根（只读配置，不写文件）。"""
    import config
    out = []
    for p in getattr(config, "DEFAULT_ROOTS", []):
        n = _norm(p)
        if n and n.lower() not in [x.lower() for x in out]:
            out.append(n)
    return out


def _read():
    try:
        with open(ROOTS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, list):
            return [n for n in (_norm(p) for p in data
                                if isinstance(p, str)) if n]
    except (OSError, ValueError):
        pass
    return None


def _write(paths):
    os.makedirs(store_state.DATA, exist_ok=True)
    util_common.write_json_atomic(ROOTS_FILE, paths)


def _current():
    """当前库根；文件不存在时用配置播种一次并落盘。调用方需持有 _LOCK。"""
    cur = _read()
    if cur is None:
        cur = _seed()
        _write(cur)
    return cur


def load():
    with _LOCK:
        return list(_current())


def count_books(root_path):
    """这个库根下有多少本可读的书（= 目录树里 hasPages 的那些节点）。

    主界面平铺库根内容后，节点自身的 path 仍是完整磁盘路径，所以直接按前缀数；
    只有界面要显示「N 本漫画」，树里不带 path（体积太大），因此在这里算好再给。
    """
    base = os.path.normcase((root_path or "").rstrip("\\/"))
    if not base:
        return 0
    sep = os.sep
    n = 0
    for nd in list(store_state.NODES.values()):
        if not nd.get("hasPages"):
            continue
        p = nd.get("path") or ""
        if not p:
            continue
        pn = os.path.normcase(p)
        if pn == base or pn.startswith(base + sep):
            n += 1
    return n


def describe():
    """给界面看的库根列表，带存在状态与「N 本漫画」的册数。"""
    out = []
    for p in load():
        out.append({"path": p, "name": os.path.basename(p) or p,
                    "exists": os.path.isdir(p), "books": count_books(p)})
    return out


def add(path):
    p = _norm(path)
    if not p:
        return False, "路径不能为空"
    if not os.path.isdir(p):
        return False, "文件夹不存在或无法访问：" + p
    with _LOCK:
        cur = _current()
        if any(x.lower() == p.lower() for x in cur):
            return False, "这个文件夹已经在库里了"
        cur.append(p)
        _write(cur)
    return True, "已添加：" + (os.path.basename(p) or p)


def remove(path):
    p = _norm(path)
    with _LOCK:
        cur = _current()
        left = [x for x in cur if x.lower() != p.lower()]
        if len(left) == len(cur):
            return False, "库里没有这个文件夹"
        _write(left)
    return True, "已移除：" + (os.path.basename(p) or p)
