# -*- coding: utf-8 -*-
"""EPUB 解析：按 spine 顺序取出图片路径，并按文件大小 + 修改时间缓存索引。

只支持图片型 EPUB（images-only EPUB），纯文字小说不在范围内。
"""
import os
import re
import sys
import json
import hashlib
import zipfile
import posixpath
import urllib.parse

from . import store_state, util_common, reader_image

CACHE = {}


def load_cache():
    global CACHE
    try:
        with open(store_state.EPUB_CACHE_FILE, "r", encoding="utf-8") as f:
            CACHE = json.load(f)
    except Exception:
        CACHE = {}


def save_cache():
    with store_state.LOCK:
        util_common.write_json_atomic(store_state.EPUB_CACHE_FILE, CACHE, indent=None)


def _members(path):
    try:
        st = os.stat(path)
        key = hashlib.md5(("%s|%d|%d" % (path, st.st_size, int(st.st_mtime)))
                          .encode("utf-8", "replace")).hexdigest()
        if key in CACHE:
            return CACHE[key]
        members = []
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            opf = None
            if "META-INF/container.xml" in names:
                xml = z.read("META-INF/container.xml").decode("utf-8", "ignore")
                m = re.search(r'full-path=["\']([^"\']+)["\']', xml)
                if m:
                    opf = m.group(1)
            if opf and opf in names:
                base = posixpath.dirname(opf)
                data = z.read(opf).decode("utf-8", "ignore")
                manifest = {}
                for tag in re.findall(r"<item\b[^>]*>", data):
                    i = re.search(r'id=["\']([^"\']+)["\']', tag)
                    h = re.search(r'href=["\']([^"\']+)["\']', tag)
                    if i and h:
                        manifest[i.group(1)] = h.group(1)
                spine = re.findall(r'<itemref\b[^>]*idref=["\']([^"\']+)["\']', data)
                for idref in spine:
                    href = manifest.get(idref)
                    if not href:
                        continue
                    xhtml = posixpath.normpath(posixpath.join(base, href))
                    if xhtml not in names:
                        continue
                    html = z.read(xhtml).decode("utf-8", "ignore")
                    for src in re.findall(r'<img\b[^>]*src=["\']([^"\']+)["\']', html, re.I):
                        img = posixpath.normpath(posixpath.join(
                            posixpath.dirname(xhtml), urllib.parse.unquote(src)))
                        if img in names:
                            members.append(img)
            if not members:
                members = util_common.nat_sorted(
                    [n for n in names if util_common.is_image_name(n)])
        CACHE[key] = members
        return members
    except Exception as e:
        print("EPUB parse failed:", path, e, file=sys.stderr)
    return []


def pages(path):
    """一本书的全部页，注册后返回页 id 列表。"""
    return [reader_image.register_page({"kind": "epub", "path": path, "member": m})
            for m in _members(path)]


load_cache()
