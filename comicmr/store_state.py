# -*- coding: utf-8 -*-
"""路径常量与进程内全局状态。所有模块共享这里的对象，不各自复制一份。

**路径不能从 `__file__` 直接推**：打包后随包的 `comicmr/`、`web/`、`config.py`
都落在 `resources/backend` 里，而程序自己不能往那儿写。所以分两类：

    程序根（BASE）   外壳通过 COMICMR_BASE 指定（Electron = %APPDATA%/ComicMr）
    随包资源（BUNDLE）外壳通过 COMICMR_BUNDLE 指定（Electron = resources/backend）

没有外壳环境变量时（开发模式、直接跑 start_server.py），两者都退回 comicmr/ 的上一级。
可写数据一律落到 BASE（能备份、能迁移）；随包资源从 BUNDLE 读。
"""
import os
import sys
import threading


def is_frozen():
    """是否在打包后的进程里跑（旧 PyInstaller 单文件时代留下的判断，保留作兼容）。"""
    return bool(getattr(sys, "frozen", False))


BASE = (os.environ.get("COMICMR_BASE")      # 外壳（Electron）指定的可写数据根
        or (os.path.dirname(os.path.abspath(sys.executable))
            if is_frozen()
            else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BUNDLE = (os.environ.get("COMICMR_BUNDLE")  # 外壳指定的随包资源根（web / config.py）
          or getattr(sys, "_MEIPASS", None) or BASE)

# web：程序根下若放了一份 web/，就用它（改 CSS / JS 刷新即生效）；
# 没放才用打进包里的副本（单文件分发时就是这样）
WEB = os.path.join(BASE, "web")
if not os.path.isdir(WEB):
    WEB = os.path.join(BUNDLE, "web")
# 自制缓存一律放 store：**不能叫 cache / Cache**。Electron 的 userData 里已经有一个
# Chromium 磁盘缓存目录 `Cache`（Windows 文件名不区分大小写，与 `cache` 是同一个目录），
# 任何清理浏览器缓存的工具、以及 Chromium 自己的缓存回收，都会顺手把我们生成的
# 缩略图一起扫掉；扫掉后 write_atomic 写不进去，缩略图接口一路 404，界面表现为
# 「封面全空白」而图片本身完全正常。换到独立目录（store）彻底避开。
CACHE = os.path.join(BASE, "store")
THUMBS = os.path.join(CACHE, "thumbs")
DATA = os.path.join(BASE, "data")
PROGRESS_FILE = os.path.join(DATA, "progress.json")
# 手动封面：{文件夹节点 id: 封面来源节点 id}（右键「设为封面 / 重载封面」，见 store_covers）
COVERS_FILE = os.path.join(DATA, "covers.json")
EPUB_CACHE_FILE = os.path.join(DATA, "epub_cache.json")
ROOTS_FILE = os.path.join(DATA, "roots.json")
# 唯一的本地配置文件：优先用外置那份（用户可直接改），没有再退回包内副本
CONFIG_FILE = os.path.join(BASE, "config.py")
if not os.path.isfile(CONFIG_FILE):
    CONFIG_FILE = os.path.join(BUNDLE, "config.py")
# 页面几何：像素尺寸（智能页面排列）与裁边框（自动探测页面边界）
PAGEINFO_FILE = os.path.join(DATA, "page_info.json")
# 旧名 pageinfo.json：历史上写成驼峰合写，与其它 *_cache / tree_stamp 不一致，一次性搬过来
_OLD_PAGEINFO = os.path.join(DATA, "pageinfo.json")
if not os.path.isfile(PAGEINFO_FILE) and os.path.isfile(_OLD_PAGEINFO):
    try:
        os.replace(_OLD_PAGEINFO, PAGEINFO_FILE)
    except OSError:
        pass
CROP_FILE = os.path.join(DATA, "crop.json")
# 库目录 mtime 快照（自动刷新书库：先比快照，变了才重建）
STAMP_FILE = os.path.join(DATA, "tree_stamp.json")
# 节点身份快照（改名识别：上一份树的「路径 / kind / mtime / 页数 / 子项名单」，
# 下次重建后按它把改名前后认成同一个实体，见 store_rename）
IDS_FILE = os.path.join(DATA, "tree_ids.json")
CROPS = os.path.join(CACHE, "crop")

for d in (CACHE, THUMBS, DATA, CROPS):
    os.makedirs(d, exist_ok=True)

# 可重入：rebuild_tree() 持锁时会间接调用 reader_epub.save_cache()，
# 后者也要这把锁；用普通 Lock 会自锁死。
LOCK = threading.RLock()

PAGES = {}   # page_id -> 图片描述（前端永远拿不到绝对路径）
NODES = {}   # node_id -> 目录树节点
TREE = {"nodes": NODES, "root": "root", "built": 0.0, "roots": []}
