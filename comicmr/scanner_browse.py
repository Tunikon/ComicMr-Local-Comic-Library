# -*- coding: utf-8 -*-
"""文件夹选择器后端 —— 给界面提供「此电脑 / 子文件夹」列表，只列目录。

与 scanner_folder.py 分开：那个负责把库变成目录树，这个只负责让用户挑文件夹。
浏览器不能拿到本地绝对路径，所以由本地服务代劳，前端只显示与回传路径文本。
"""
import os
import string

from . import util_common


def drives():
    out = []
    for letter in string.ascii_uppercase:
        p = letter + ":\\"
        if os.path.isdir(p):
            out.append({"name": letter + ":", "path": p, "hasChildren": True})
    return out


def parent_of(path):
    p = os.path.normpath(path)
    parent = os.path.dirname(p)
    return "" if parent == p else parent


def browse(path):
    """path 为空 = 列磁盘；否则列该文件夹下的子文件夹。"""
    raw = (path or "").strip()
    if not raw:
        return {"path": "", "parent": "", "kind": "drives",
                "folders": drives(), "error": ""}

    p = os.path.normpath(os.path.abspath(raw))
    parent = parent_of(p)
    if not os.path.isdir(p):
        return {"path": p, "parent": parent, "kind": "folder",
                "folders": [], "error": "文件夹不存在或无法访问"}

    folders = []
    error = ""
    try:
        entries = util_common.nat_sorted(list(os.scandir(p)),
                                         key=lambda e: e.name)
        for e in entries:
            if e.name.startswith("."):
                continue
            try:
                if not e.is_dir():
                    continue
            except OSError:
                continue
            has_children = False
            try:
                with os.scandir(e.path) as it:
                    has_children = any(True for _ in it)
            except OSError:
                pass
            folders.append({"name": e.name, "path": e.path,
                            "hasChildren": has_children})
    except OSError as ex:
        error = str(ex)
    return {"path": p, "parent": parent, "kind": "folder",
            "folders": folders, "error": error}
