# -*- coding: utf-8 -*-
"""通用小工具：排序、哈希、MIME、标题清洗。不包含任何业务逻辑。"""
import os
import re
import json
import hashlib
import mimetypes
import threading

import config


def write_atomic(path, data):
    """写文件统一走这里：先写唯一临时名再 os.replace。

    ThreadingHTTPServer 下同一个缓存文件可能被多个请求同时生成，
    固定 .tmp 名会互相截断、目标文件也可能被读到半截；
    每题一个临时名 + 原子替换，读到的永远是完整文件。
    """
    payload = data if isinstance(data, bytes) else data.encode("utf-8")
    parent = os.path.dirname(path)

    def _once():
        tmp = "%s.%d.%d.tmp" % (path, os.getpid(), threading.get_ident())
        try:
            with open(tmp, "wb") as f:
                f.write(payload)
            os.replace(tmp, path)
        except Exception:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise

    try:
        _once()
    except FileNotFoundError:
        # 缓存目录被外部清理掉（磁盘清理工具、手动删 cache）时自愈：建好目录再写一次。
        # 不自愈的话这里会一直抛，缩略图经 thumb_bytes 的兜底变成 404，
        # 表现为「书架和开书动画的封面全空白」，但图片本身其实是好的。
        if parent:
            os.makedirs(parent, exist_ok=True)
        _once()


def natural_key(s):
    # 只认真正的十进制数字。`isdigit()` 会把上标 / 圈号（'⁹'、'²'、'①'）也算成数字，
    # 但 `int()` 解析不了它们 —— 目录名里只要有一个这种字符，整次建树就会抛
    # `ValueError: invalid literal for int()`，表现为「后端起不来、软件停在加载页」。
    # `isdecimal()` 对这些字符返回 False，会乖乖按文本比较。
    return [int(t) if t.isdecimal() else t.lower()
            for t in re.split(r"(\d+)", str(s))]


def sort_key(s):
    return natural_key(s) if config.SORT_MODE == "natural" else str(s).lower()


def nat_sorted(items, key=None):
    return sorted(items, key=lambda x: sort_key(key(x) if key else x))


def short_id(s):
    return hashlib.md5(s.encode("utf-8", "replace")).hexdigest()[:12]


def mime_of(name):
    e = os.path.splitext(name)[1].lower()
    return {
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
        ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp",
    }.get(e, mimetypes.guess_type(name)[0] or "application/octet-stream")


def display_name(raw, is_file=False, multi=False, path=None):
    """文件夹原名 / 文件名（去扩展名），再套用 config.NAME_RULES。

    最后过一道「智能重命名」：
      · JMComic 规则只在 config.JMCOMIC_SCOPE_DIR（本子库）范围内生效，
        命中 → 七字段按配置拼名；
      · 未命中 / 范围外 → 默认预设：单本（multi=False）认出卷号就显示「第 N 卷」
        （本子库内不做这套编号），多本（multi=True）只把连接符换成空格。
    磁盘目录名一个字节都不动；配置在 data/rename.json，关掉即回原名。
    """
    name = os.path.splitext(raw)[0] if is_file else raw
    original = name
    for pat, rep in config.NAME_RULES:
        name = re.sub(pat, rep, name)
    try:
        from . import store_jmcomic          # 局部导入：避免模块循环依赖
        alt = store_jmcomic.display(original, multi, store_jmcomic.in_scope(path))
    except Exception:
        alt = None
    return alt or name


def write_json_atomic(path, obj, indent=2):
    """把对象写成 JSON 并原子替换；非 ASCII 不转义，默认带缩进便于人工查看。

    所有 data/*.json 统一走这里：改缩进 / 改编码只在一处，
    而且 write_atomic 的临时名带 pid + 线程号，并发写不会互相截断。
    """
    write_atomic(path, json.dumps(obj, ensure_ascii=False, indent=indent))


def is_image_name(name):
    """扩展名是否属于可读图片（config.IMAGE_EXTS，大小写不敏感）。"""
    return os.path.splitext(name)[1].lower() in config.IMAGE_EXTS


def is_book_name(name):
    """扩展名是否属于可读单文件书（config.BOOK_EXTS，大小写不敏感）。"""
    return os.path.splitext(name)[1].lower() in config.BOOK_EXTS
