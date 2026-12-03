# -*- coding: utf-8 -*-
"""页面几何：像素尺寸 + 内容包围盒（自动探测页面边界）。

两块能力都只服务「阅读器按需」，不在扫描阶段跑：

1. 尺寸（智能页面排列用）：双页模式要判断某页是不是「跨页」（一张图横跨两页），
   判断依据就是宽高比。这里给出一本书每页的 [w, h]，落 data/page_info.json。
2. 裁边（自动探测页面边界）：找页面内容的包围盒，把扫描白边 / 黑边裁掉，
   落 data/crop.json；裁好的字节缓存在 cache/crop/<hash>.jpg。

读图统一走 reader_image.page_bytes()：散图读文件、EPUB 读 zip 成员，
本模块不碰 WIC，也不向浏览器暴露任何绝对路径。
"""
import os
import sys
import json
import time
import hashlib
import threading
import zipfile

from PIL import Image, ImageChops, ImageFilter, ImageStat

from . import store_state, reader_image, util_common

_LOCK = threading.Lock()
_INFO = None    # page_id -> [w, h]
_BOX = None     # page_id -> [l, t, r, b]（原图坐标）

# 裁边版本：改算法时 +1，磁盘缓存与「已算过的框」一起作废
CROP_VERSION = 2

# 灰度容差：与背景色的灰度差超过它就算「有内容」
_TOL = 16
# 分析时把页面缩到最大这个宽度（只为快，不影响结果精度）
_ANALYZE_W = 640
# 安全边：裁完再向外留这么多像素，避免把贴边画面切掉
_PAD = 3


# ------------------------------------------------------------------ 缓存读写
def _read_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _write_json(path, obj):
    try:
        util_common.write_atomic(path, json.dumps(obj))
    except OSError as e:
        print("page cache write failed:", path, e, file=sys.stderr)


def _load():
    global _INFO, _BOX
    with _LOCK:
        if _INFO is None:
            _INFO = _read_json(store_state.PAGEINFO_FILE)
            _BOX = _read_json(store_state.CROP_FILE)
    return _INFO, _BOX


def save_info():
    _load()
    _write_json(store_state.PAGEINFO_FILE, _INFO)


def save_box():
    _load()
    _write_json(store_state.CROP_FILE, _BOX)


# ------------------------------------------------------------------ 尺寸
def _dims_batch(items):
    """items: [(page_id, desc)] → {page_id: [w, h]}。

    同一个 path 只开一次 zip；EPUB 只做「按需读取成员头」，不做整张解压。
    以前是 z.read(member) 把整张图读进内存再 Image.open(io.BytesIO(...))，
    大 EPUB 每页几百 KB 到几 MB，一本几百页就会把 6 秒预算吃满、返回残缺尺寸；
    改成 z.open(member) 直接让 Pillow 从 ZipExtFile 读图片头，只解压到 SOF 附近。
    """
    out = {}
    groups = {}
    for pid, desc in items:
        groups.setdefault(desc["path"], []).append((pid, desc))
    for path, group in groups.items():
        if any(d.get("member") for _, d in group):
            try:
                with zipfile.ZipFile(path) as z:
                    for pid, d in group:
                        member = d.get("member")
                        if not member:
                            continue
                        try:
                            with z.open(member) as fp:
                                with Image.open(fp) as im:
                                    out[pid] = [im.width, im.height]
                        except Exception:
                            pass
            except Exception as e:
                print("dims epub failed:", path, e, file=sys.stderr)
        else:
            for pid, d in group:
                try:
                    with Image.open(path) as im:
                        out[pid] = [im.width, im.height]
                except Exception:
                    pass
    return out


def dims_of(pids, budget=6.0, chunk=48):
    """返回 (dims 列表, 是否全部算完)。只补算缺的那些，且不超时间预算。"""
    info, _ = _load()
    result = []
    missing = []
    for pid in pids:
        if pid in info:
            result.append(info[pid])
        else:
            missing.append(pid)
            result.append(None)
    if not missing:
        return result, True

    t0 = time.time()
    made = {}
    i = 0
    while i < len(missing):
        if time.time() - t0 > budget:
            break
        batch = [(pid, store_state.PAGES[pid]) for pid in missing[i:i + chunk]
                 if pid in store_state.PAGES]
        i += chunk
        if not batch:
            continue
        made.update(_dims_batch(batch))
    if made:
        with _LOCK:
            info.update(made)
        save_info()

    result = [info.get(pid) for pid in pids]
    return result, all(pid in info for pid in pids)


# ------------------------------------------------------------------ 裁边
def _bounds(im):
    """找内容包围盒（原图坐标）；返回 None 表示「不该裁」。"""
    g = im.convert("L")
    ow, oh = g.size
    scale = 1.0
    w, h = ow, oh
    if w > _ANALYZE_W:
        scale = float(_ANALYZE_W) / w
        w = _ANALYZE_W
        h = max(1, int(oh * scale))
        g = g.resize((w, h), Image.BILINEAR)

    # 背景色取四条边（各 3px）的平均灰度
    edges = [g.crop((0, 0, w, 3)), g.crop((0, h - 3, w, h)),
             g.crop((0, 0, 3, h)), g.crop((w - 3, 0, w, h))]
    means = [ImageStat.Stat(e).mean[0] for e in edges]
    bg = int(sum(means) / len(means))

    diff = ImageChops.difference(g, Image.new("L", g.size, bg))
    mask = diff.point(lambda v: 255 if v > _TOL else 0)
    # 去掉 1px 噪点（扫描件的灰尘、JPEG 振铃），否则包围盒会被单个亮斑撑大
    mask = mask.filter(ImageFilter.MinFilter(3))
    box = mask.getbbox()
    if not box:
        return None
    l, t, r, b = box
    # 回原坐标
    inv = 1.0 / scale if scale != 1.0 else 1.0
    l = max(0, int(l * inv) - _PAD)
    t = max(0, int(t * inv) - _PAD)
    r = min(ow, int(round(r * inv)) + _PAD)
    b = min(oh, int(round(b * inv)) + _PAD)
    if r - l < ow * 0.3 or b - t < oh * 0.3:
        return None                     # 结果离谱（整页偏色 / 纯色页），别裁
    if (r - l) * (b - t) >= ow * oh * 0.995:
        return None                     # 几乎没有留白
    return [l, t, r, b]


def bounds_of(pid):
    """命中缓存就直接返回；否则解码一次算包围盒并写入缓存。"""
    _, box = _load()
    if pid in box:
        return box[pid]
    raw, _ = reader_image.page_bytes(pid)
    if not raw:
        return None
    try:
        im = Image.open(io.BytesIO(raw))
        got = _bounds(im)
        im.close()
    except Exception as e:
        print("crop bounds failed:", pid, e, file=sys.stderr)
        return None
    with _LOCK:
        box[pid] = got
    save_box()
    return got


def _crop_key(pid):
    return hashlib.md5(("v%d|%s" % (CROP_VERSION, pid)).encode()).hexdigest() + ".jpg"


def cropped_bytes(pid):
    """裁边后的页面字节；没算到框（或不该裁）时原样返回，保证不会白屏。"""
    out = os.path.join(store_state.CROPS, _crop_key(pid))
    if os.path.isfile(out):
        try:
            with open(out, "rb") as f:
                return f.read(), "image/jpeg"
        except OSError:
            pass
    raw, ctype = reader_image.page_bytes(pid)
    if not raw:
        return None, None
    box = bounds_of(pid)
    if not box:
        return raw, ctype
    try:
        im = Image.open(io.BytesIO(raw))
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        im = im.crop(tuple(box))
        if im.mode != "RGB":
            im = im.convert("RGB")
        buf = io.BytesIO()
        # JPEG q88：编码耗时几毫秒，体积与原图基本持平；WebP 更小但要 200~600ms，
        # 翻页时等不起，所以裁边结果统一走 JPEG。
        im.save(buf, "JPEG", quality=88)
        data = buf.getvalue()
        util_common.write_atomic(out, data)
        return data, "image/jpeg"
    except Exception as e:
        print("crop failed:", pid, e, file=sys.stderr)
        return raw, ctype


def stats():
    """给 /api/health 用的轻量统计。"""
    info, box = _load()
    return {"dims": len(info), "crop": len(box)}
