# -*- coding: utf-8 -*-
"""图片数据层：页 id 注册、原图字节读取、缩略图生成（Pillow）。"""
import io
import os
import sys
import glob
import hashlib
import zipfile

from PIL import Image, ImageOps

import config
from . import store_state, util_common


def register_page(desc):
    """同一张图无论被多少个节点引用，都复用同一个 id。"""
    pid = util_common.short_id(desc["path"] + "|" + desc.get("member", ""))
    if pid not in store_state.PAGES:
        store_state.PAGES[pid] = desc
    return pid


def page_bytes(pid):
    """按页 id 返回 (字节, MIME)。散图直接读文件，EPUB 内页从 zip 取。"""
    pg = store_state.PAGES.get(pid)
    if not pg:
        return None, None
    return read_ref(pg.get("path"), pg.get("member"))


def read_ref(path, member=None):
    """按「文件路径 + 可选 zip 成员」读原始字节（页 id 与回收站封面共用）。"""
    if not path:
        return None, None
    if not member:
        try:
            with open(path, "rb") as f:
                return f.read(), util_common.mime_of(path)
        except OSError:
            return None, None
    try:
        with zipfile.ZipFile(path) as z:
            return z.read(member), util_common.mime_of(member)
    except Exception:
        return None, None


def _fit(key, raw, w, h):
    """把一张原图铺满 w×h（居中裁切）并写进缩略图缓存，返回 (字节, 'image/jpeg')。"""
    out = os.path.join(store_state.THUMBS, key)
    if os.path.isfile(out):
        with open(out, "rb") as f:
            return f.read(), "image/jpeg"
    try:
        im = Image.open(io.BytesIO(raw))
        im = im.convert("RGB")
        # 居中裁切填满，得到一张没有黑边的纯封面（比例与前端 .cover 的 2/3 一致）
        im = ImageOps.fit(im, (w, h), method=Image.LANCZOS, centering=(0.5, 0.5))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=82)
        data = buf.getvalue()
        try:
            util_common.write_atomic(out, data)
        except Exception as e:
            # 缓存盘写不进去（目录被清理、磁盘满）只是没缓存，图本身是好的，
            # 不能因此把 404 甩给界面 —— 那会让整个书架看起来「封面全没了」。
            print("thumb cache write failed:", key, e, file=sys.stderr)
        return data, "image/jpeg"
    except Exception as e:
        print("thumb failed:", key, e, file=sys.stderr)
        return None, None


def _cached(key):
    """缩略图缓存命中就直接回字节（不重新解码原图）。"""
    out = os.path.join(store_state.THUMBS, key)
    if os.path.isfile(out):
        try:
            with open(out, "rb") as f:
                return f.read(), "image/jpeg"
        except OSError:
            return None
    return None


def _fit(key, raw, w, h):
    """把一张原图铺满 w×h（居中裁切）并写进缩略图缓存，返回 (字节, 'image/jpeg')。

    缓存命中在这一层再看一次：调用方可能已经先查过一次，这里重复一次也不会解码原图。
    """
    hit = _cached(key)
    if hit:
        return hit
    try:
        im = Image.open(io.BytesIO(raw))
        im = im.convert("RGB")
        # 居中裁切填满，得到一张没有黑边的纯封面（比例与前端 .cover 的 2/3 一致）
        im = ImageOps.fit(im, (w, h), method=Image.LANCZOS, centering=(0.5, 0.5))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=82)
        data = buf.getvalue()
        try:
            util_common.write_atomic(os.path.join(store_state.THUMBS, key), data)
        except Exception as e:
            # 缓存盘写不进去（目录被清理、磁盘满）只是没缓存，图本身是好的，
            # 不能因此把 404 甩给界面 —— 那会让整个书架看起来「封面全没了」。
            print("thumb cache write failed:", key, e, file=sys.stderr)
        return data, "image/jpeg"
    except Exception as e:
        print("thumb failed:", key, e, file=sys.stderr)
        return None, None


THUMB_SIZES = ((260, 390), (520, 780), (600, 900))


def _stamp_of(pid):
    """封面源文件的「指纹」：mtime + 字节数。

    缩略图缓存以前只按页 id（= 路径 md5）记账，**同名文件被替换成别的内容时
    页 id 不变、缓存永远命中旧的**（用户看到的就是「封面换了内容也不更新」）。
    把指纹并进 key：文件一改，key 就变，旧图自然失效。
    """
    pg = store_state.PAGES.get(pid) or {}
    path = pg.get("path")
    try:
        st = os.stat(path)
        return "%d|%d" % (int(st.st_mtime), st.st_size)
    except OSError:
        return "-"


def _thumb_key(pid, w, h, nonce=""):
    """缓存文件名形如 ``<页 id>_<宽>x<高>_<校验>.jpg``。

    把页 id / 尺寸放进文件名，是为了**能按页 id 反查并删除**（文件夹右键
    「重载封面」要清掉这一层封面缓存，见 purge_pid）；校验段里混了版本号、
    源文件指纹与 nonce，三者任意一个变，文件名就变、旧图自然失效。
    """
    sig = hashlib.md5(("v%d|%s|%d|%d|%s|%s"
                       % (config.THUMB_VERSION, pid, w, h, _stamp_of(pid), nonce))
                      .encode()).hexdigest()[:16]
    return "%s_%dx%d_%s.jpg" % (pid, w, h, sig)


def _legacy_key(pid, w, h):
    """2026-11-30 之前的 key 口径（纯 md5，只有版本 + 页 id + 尺寸）。"""
    return hashlib.md5(("v%d|%s|%d|%d" % (config.THUMB_VERSION, pid, w, h))
                       .encode()).hexdigest() + ".jpg"


def purge_pid(pid):
    """把这张页在各档尺寸下的缩略图缓存全部删掉，返回删掉的个数。

    封面右键「重载封面」用它清文件夹层的旧图：删掉以后下一次请求会重新解码原图。
    老口径（纯 md5 文件名）与当前口径（`<pid>_<w>x<h>_<sig>.jpg`）一起清，
    所以反复重载不会在 store\\thumbs 里越堆越多。
    """
    if not pid:
        return 0
    gone = 0
    for w, h in THUMB_SIZES:
        path = os.path.join(store_state.THUMBS, _legacy_key(pid, w, h))
        if os.path.isfile(path):
            try:
                os.remove(path)
                gone += 1
            except OSError:
                pass
    for path in glob.glob(os.path.join(store_state.THUMBS, "%s_*.jpg" % pid)):
        try:
            os.remove(path)
            gone += 1
        except OSError:
            pass
    return gone


def thumb_bytes(pid, w=260, h=380, nonce=""):
    """生成并缓存封面缩略图。

    缓存 key = 版本号 + 页 id + 尺寸 + **源文件指纹** + **nonce**：
      · 源文件换了内容 → 指纹变 → 自动重建（不再有「永远显示旧封面」）；
      · 「重载封面」会给文件夹层换一个 nonce → URL 与磁盘 key 同时换新，
        浏览器那份长缓存也一起失效。

    缩略图一律铺满目标比例：不再用深色画布 + 居中粘贴，否则非 2:3 的封面
    上下会留下两条 (24,26,30) 的黑色边，而且黑边已经是 JPEG 像素的一部分，
    前端 object-fit 无法消除。
    """
    key = _thumb_key(pid, w, h, nonce)
    hit = _cached(key)
    if hit:
        return hit
    raw, _ = page_bytes(pid)
    if not raw:
        return None, None
    return _fit(key, raw, w, h)


def thumb_ref(path, member=None, w=260, h=380, token=""):
    """不经过页 id 的缩略图：直接给「文件路径 + 可选 zip 成员」。

    回收站页用它在**文件已经搬离目录树之后**仍然画出封面（那些页 id 早就跟着
    rebuild_tree 一起没了）。缓存 key 里带 token（调用方传「批次 + 条目 id」）
    与源文件指纹，同一个封面每次命中同一张缓存，文件被换掉也能自动重建。
    """
    if not path:
        return None, None
    try:
        st = os.stat(path)
        stamp = "%d|%d" % (int(st.st_mtime), st.st_size)
    except OSError:
        stamp = "-"
    key = hashlib.md5(("v%d|ref|%s|%s|%s|%s|%d|%d"
                       % (config.THUMB_VERSION, path, member or "", token, stamp, w, h))
                      .encode()).hexdigest() + ".jpg"
    hit = _cached(key)
    if hit:
        return hit
    raw, _ = read_ref(path, member)
    if not raw:
        return None, None
    return _fit(key, raw, w, h)
