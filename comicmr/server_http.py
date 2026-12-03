# -*- coding: utf-8 -*-
"""HTTP 层：静态资源 + 全部 /api 接口。

业务分别委托给 scanner_folder / scanner_browse / store_roots / reader_image /
store_progress；本文件只做参数解析、调用与响应，不放业务规则。
"""
import os
import sys
import json
import time
import importlib
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import config
from . import (store_state, store_roots, scanner_folder, scanner_refresh, scanner_browse,
               reader_image, reader_pages, store_progress, util_reveal,
               store_jmcomic, mover, trash, store_covers, store_rename)


def rebuild_tree():
    """库根或规则变化后重建目录树；线程锁避免并发请求同时改全局状态。"""
    with store_state.LOCK:
        return scanner_folder.build_tree()

STATIC_MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


def static_file(url_path):
    """只允许读 web/ 目录内的文件，返回 (字节, MIME) 或 None。"""
    rel = url_path.lstrip("/").replace("/", os.sep)
    path = os.path.normpath(os.path.join(store_state.WEB, rel))
    try:
        if os.path.commonpath([path, store_state.WEB]) != store_state.WEB:
            return None
    except ValueError:
        return None
    if not os.path.isfile(path):
        return None
    ext = os.path.splitext(path)[1].lower()
    if ext not in STATIC_MIME:
        return None
    try:
        with open(path, "rb") as f:
            return f.read(), STATIC_MIME[ext]
    except OSError:
        return None


def book_counts():
    """每张卡片的「本数」= 它整棵子树里所有单本（hasPages 节点）的总和。
    外层文件夹卡片显示的是「里面一共还有几本漫画」，不是「直接下一级有几个子项」：
    中间层的分类文件夹本身不算一本，只把下面的书往上累加。
    用显式栈做后序遍历（不递归），树再深也不会撞递归上限。"""
    counts = {}
    nodes = store_state.NODES
    for nid in nodes:
        if nid in counts:
            continue
        stack = [(nid, False)]
        while stack:
            cur, done = stack.pop()
            n = nodes.get(cur)
            if n is None:
                counts[cur] = 0
                continue
            if done or cur in counts:
                if cur not in counts:
                    if n.get("hasPages"):
                        counts[cur] = 1
                    else:
                        counts[cur] = sum(counts.get(c, 0)
                                          for c in (n.get("children") or []))
                continue
            stack.append((cur, True))
            for c in (n.get("children") or []):
                if c not in counts:
                    stack.append((c, False))
    return counts


def slim_nodes():
    """给前端的精简树：不含页 id 列表，26 万条不会塞进浏览器。
    bookCount 是递归统计出来的总本数（children 里只有直接子项数）。"""
    counts = book_counts()
    return {
        nid: {"id": nid, "name": n["name"], "raw": n.get("raw") or n["name"],
              "kind": n["kind"],
              "parent": n["parent"], "children": n["children"],
              "cover": n["cover"], "childCount": n["childCount"],
              "bookCount": counts.get(nid, 0),
              "pageCount": n["pageCount"], "hasPages": n["hasPages"],
              "added": n.get("added", 0),
              # 封面缓存失效标记：文件夹层「重载封面」后会换一个，前端拿它拼进
              # /api/thumb 的 URL，浏览器那份长缓存跟着作废（见 store_covers.NONCE）
              "nonce": store_covers.NONCE.get(nid)}
        for nid, n in store_state.NODES.items()
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def send_raw(self, code, data, ctype, cache=False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=86400" if cache else "no-store")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_json(self, obj, code=200):
        self.send_raw(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                      "application/json; charset=utf-8")

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        path = u.path

        if path in ("/", "/index.html"):
            got = static_file("/index.html")
            if not got:
                self.send_raw(404, b"index.html missing", "text/plain; charset=utf-8")
            else:
                self.send_raw(200, got[0], got[1])
            return

        if path == "/favicon.ico":
            self.send_raw(204, b"", "image/x-icon")
            return

        if path == "/api/tree":
            self.send_json({
                "nodes": slim_nodes(),
                "root": "root",
                "built": store_state.TREE["built"],
                "roots": store_state.TREE["roots"],
                "progress": store_progress.load(),
                # 改名识别攒下的 old_id -> new_id：前端拿它把 localStorage 里的
                # comicmr-pins / shelfBg 一起改到新 id（见 web/js/toolbar.js 的 CM.remapIds）。
                # 重复下发无害 —— 前端按旧键查、查不到就是原值，天然幂等。
                "remap": store_rename.pending(),
                "rules": {
                    "showLibraryRoots": config.SHOW_LIBRARY_ROOTS,
                    "hideEmptyFolders": config.HIDE_EMPTY_FOLDERS,
                    "sort": config.SORT_MODE,
                    "coverIndex": config.COVER_INDEX,
                    "imageExts": sorted(config.IMAGE_EXTS),
                    "bookExts": sorted(config.BOOK_EXTS),
                    "thumbVersion": config.THUMB_VERSION,
                    "stackEnabled": config.STACK_ENABLED,
                    "stackMinChildren": config.STACK_MIN_CHILDREN,
                    "stackMaxLayers": config.STACK_MAX_LAYERS,
                    "stackColors": list(config.STACK_COLORS),
                    "tiltLongPressMs": config.TILT_LONG_PRESS_MS,
                    "tiltAngleDeg": config.TILT_ANGLE_DEG,
                    "tiltCornerRatio": config.TILT_CORNER_RATIO,
                    "keyLeftRightLiteral": config.KEY_LEFT_RIGHT_LITERAL,
                    "keyUpDownFollowDirection": config.KEY_UP_DOWN_FOLLOW_DIRECTION,
                    "readerChromeStartVisible": config.READER_CHROME_START_VISIBLE,
                    "readerBackdropBlur": config.READER_BACKDROP_BLUR,
                    "cropVersion": reader_pages.CROP_VERSION,
                },
            })
            return

        if path == "/api/roots":
            self.send_json({"roots": store_roots.describe(),
                            "file": store_roots.ROOTS_FILE})
            return

        if path == "/api/browse":
            self.send_json(scanner_browse.browse(q.get("path", [""])[0]))
            return

        # 「移动到」的目标清单（含树上看不见的空文件夹）：书架不显示空目录，
        # 但搬书时必须能选到 —— 否则想往一个刚建好的空文件夹里放书就成了死路。
        if path == "/api/move/folders":
            t0 = time.time()
            try:
                dirs = mover.disk_folders()
            except Exception as e:
                self.send_json({"ok": False, "msg": "扫描空文件夹失败：%s" % e}, 500)
                return
            self.send_json({"ok": True, "dirs": dirs,
                            "seconds": round(time.time() - t0, 3)})
            return

        if path == "/api/pages":
            nid = q.get("id", [""])[0]
            # 回收站里的书也能直接打开看：id 形如 trash:<批次>:<条目>，页路径指向回收站落点
            if nid.startswith("trash:"):
                parts = nid.split(":", 2)
                d = trash.pages_of(parts[1], parts[2]) if len(parts) == 3 else None
                if not d:
                    self.send_json({"error": "trash book not found"}, 404)
                else:
                    self.send_json({"id": nid, "name": d.get("name"),
                                    "raw": d.get("raw") or d.get("name"),
                                    "kind": d.get("kind"), "pages": d.get("pages") or [],
                                    "cover": d.get("cover")})
                return
            n = store_state.NODES.get(nid)
            if not n:
                self.send_json({"error": "node not found"}, 404)
            else:
                self.send_json({"id": n["id"], "name": n["name"],
                                "raw": n.get("raw") or n["name"],
                                "kind": n["kind"], "pages": n["pages"]})
            return

        # 智能页面排列要判断「跨页」：一本书每页的像素宽高，按需算、算过的存盘
        if path == "/api/pageinfo":
            nid = q.get("id", [""])[0]
            if nid.startswith("trash:"):
                parts = nid.split(":", 2)
                d = trash.pages_of(parts[1], parts[2]) if len(parts) == 3 else None
                if not d:
                    self.send_json({"error": "trash book not found"}, 404)
                    return
                dims, complete = reader_pages.dims_of(d.get("pages") or [])
                self.send_json({"dims": dims, "complete": complete,
                                "count": len(d.get("pages") or [])})
                return
            n = store_state.NODES.get(nid)
            if not n:
                self.send_json({"error": "node not found"}, 404)
            else:
                dims, complete = reader_pages.dims_of(n["pages"])
                self.send_json({"dims": dims, "complete": complete,
                                "count": len(n["pages"])})
            return

        if path == "/api/config":
            try:
                with open(store_state.CONFIG_FILE, "r", encoding="utf-8") as f:
                    self.send_json({"text": f.read(), "file": store_state.CONFIG_FILE})
            except OSError as e:
                self.send_json({"error": str(e)}, 500)
            return

        # 兼容旧地址，前端可继续用 /api/rules
        if path == "/api/rules":
            self.do_GET_config()
            return

        if path == "/api/page":
            pid = q.get("id", [""])[0]
            if q.get("crop", [""])[0] in ("1", "true"):
                data, ctype = reader_pages.cropped_bytes(pid)
                fresh = q.get("v", [""])[0] == str(reader_pages.CROP_VERSION)
            else:
                data, ctype = reader_image.page_bytes(pid)
                fresh = True
            if data is None:
                self.send_raw(404, b"", "text/plain")
            else:
                self.send_raw(200, data, ctype, cache=fresh)
            return

        if path == "/api/thumb":
            pid = q.get("id", [""])[0]
            try:
                w = min(600, max(80, int(q.get("w", ["260"])[0])))
                h = min(900, max(120, int(q.get("h", ["380"])[0])))
            except ValueError:
                w, h = 260, 380
            # nonce = 「重载封面」给文件夹层换的缓存失效标记（见 store_covers.NONCE）：
            # 同一个封面页 id 也能靠它换出一张新 URL / 新磁盘缓存键
            nonce = q.get("n", [""])[0]
            # 只有带「当前缩略图版本号」的 URL 才允许浏览器长缓存。
            # 不带版本 / 版本过时的旧地址一律 no-store：否则算法改了以后，
            # 浏览器在 24 小时内会一直用旧 JPEG，出现「服务端已修、界面没变」。
            fresh = q.get("v", [""])[0] == str(config.THUMB_VERSION)
            data, ctype = reader_image.thumb_bytes(pid, w, h, nonce)
            if data is None:
                self.send_raw(404, b"", "text/plain")
            else:
                self.send_raw(200, data, ctype, cache=fresh)
            return

        if path == "/api/health":
            self.send_json({"ok": True, "base": store_state.BASE,
                            "nodes": len(store_state.NODES),
                            "pages": len(store_state.PAGES),
                            "geometry": reader_pages.stats()})
            return

        # App 自建回收站：列出现有的批次（保留期外的信息也在这里）
        if path == "/api/trash":
            self.send_json({"ops": trash.list_ops(),
                            "last": trash.last_op(),
                            "keepDays": trash.KEEP_DAYS,
                            "dir": trash._trash_base()})
            return

        # 回收站页：所有未恢复批次里「每一本被删的单本」平铺列表（无文件夹结构）
        if path == "/api/trash/books":
            self.send_json({"books": trash.list_books(), "keepDays": trash.KEEP_DAYS})
            return

        # 回收站页的封面：文件已经搬离目录树，页 id 全没了，只能按「批次 + 条目」取路径
        if path == "/api/trash/cover":
            got = trash.cover_of(q.get("op", [""])[0], q.get("key", [""])[0])
            if not got:
                self.send_raw(404, b"", "text/plain")
                return
            try:
                w = min(600, max(80, int(q.get("w", ["260"])[0])))
                h = min(900, max(120, int(q.get("h", ["390"])[0])))
            except ValueError:
                w, h = 260, 390
            data, ctype = reader_image.thumb_ref(got[0], got[1], w, h,
                                                 token="%s:%s" % (
                                                     q.get("op", [""])[0],
                                                     q.get("key", [""])[0]))
            if data is None:
                self.send_raw(404, b"", "text/plain")
            else:
                self.send_raw(200, data, ctype, cache=True)
            return

        # JMComic 规则：缓存概况 + 当前配置（前端进设置页时对齐用）
        if path == "/api/jmcomic":
            self.send_json({"cache": store_jmcomic.status(),
                            "config": store_jmcomic.load_config(),
                            "fields": list(store_jmcomic.FIELDS),
                            "labels": store_jmcomic.LABELS})
            return

        # 切分预览：?name=xxx[&multi=1][&path=xxx] 返回七个字段与按当前配置拼出的名字
        # 带上 path 才会按 JMComic 生效范围判断；不带 path 视为在范围内（旧行为）
        if path == "/api/jmcomic/split":
            name = q.get("name", [""])[0]
            multi = q.get("multi", ["0"])[0] in ("1", "true", "True")
            jm_ok = (store_jmcomic.in_scope(q["path"][0])
                     if q.get("path") else True)
            self.send_json(store_jmcomic.preview(name, None, multi, jm_ok))
            return

        got = static_file(path)
        if got:
            self.send_raw(200, got[0], got[1])
        else:
            self.send_raw(404, b"not found", "text/plain; charset=utf-8")

    def do_GET_config(self):
        try:
            with open(store_state.CONFIG_FILE, "r", encoding="utf-8") as f:
                self.send_json({"text": f.read(), "file": store_state.CONFIG_FILE})
        except OSError as e:
            self.send_json({"error": str(e)}, 500)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        length = int(self.headers.get("Content-Length", 0) or 0)
        body = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
        except Exception:
            payload = {}

        if u.path == "/api/refresh":
            # 自动刷新书库：先比目录 mtime 快照。没变化直接返回；
            # 有变化时只重扫变化目录所在的子树（scanner_refresh.incremental_refresh），
            # 库根增删 / 找不到父节点等无法安全增量的情况内部会退回全量重建。
            # 传 {auto:false} 或 {full:true} 可强制全量。
            auto = bool(payload.get("auto"))
            full = bool(payload.get("full"))
            with store_state.LOCK:
                r = scanner_refresh.incremental_refresh() if not full else None
                if full or r is None:
                    data = rebuild_tree()
                    r = {"changed": True, "mode": "full", "rescanned": 0,
                         "nodes": len(data["nodes"]),
                         "pages": len(store_state.PAGES)}
            if auto and not r.get("changed"):
                self.send_json({"ok": True, "changed": False, "dirs": 0,
                                "mode": "none", "nodes": r["nodes"],
                                "pages": r["pages"], "remapped": 0})
                return
            self.send_json({"ok": True, "changed": r.get("changed", True),
                            "dirs": r.get("rescanned", 0),
                            "mode": r.get("mode", "incremental"),
                            "seconds": r.get("seconds", 0),
                            "nodes": r["nodes"], "pages": r["pages"],
                            # 这一轮认出几个改名（节点数），排查用
                            "remapped": r.get("remapped", 0)})
            return

        if u.path == "/api/rescan":
            # 热重载配置：改完 config.py 点「重新扫描」立即生效，不用重启服务
            importlib.reload(config)
            data = rebuild_tree()
            self.send_json({"ok": True, "nodes": len(data["nodes"]),
                            "pages": len(store_state.PAGES)})
            return

        if u.path in ("/api/roots/add", "/api/roots/remove"):
            fn = store_roots.add if u.path.endswith("/add") else store_roots.remove
            ok, msg = fn(payload.get("path", ""))
            if not ok:
                self.send_json({"ok": False, "msg": msg})
                return
            data = rebuild_tree()
            self.send_json({"ok": True, "msg": msg,
                            "nodes": len(data["nodes"]),
                            "pages": len(store_state.PAGES)})
            return

        if u.path == "/api/rename/config":
            # 浮层里的开关 / 排序落盘到 data/rename.json。
            # 这些配置只影响显示名，所以只重算标题、不重扫磁盘（3–5 s → 毫秒级）
            cfg = store_jmcomic.save_config(payload)
            with store_state.LOCK:
                renamed = scanner_folder.refresh_names()
            self.send_json({"ok": True, "config": cfg, "renamed": renamed,
                            "nodes": len(store_state.NODES)})
            return

        if u.path == "/api/jmcomic/refresh":
            # 从本地 JMComic 客户端的 cache 目录重新导出字段缓存，然后重扫
            r = store_jmcomic.export_from_source()
            if not r.get("ok"):
                self.send_json(r, 500)
                return
            data = rebuild_tree()
            self.send_json({"ok": True, "count": r["count"], "file": r["file"],
                            "source": r["source"],
                            "nodes": len(data["nodes"]),
                            "pages": len(store_state.PAGES)})
            return

        if u.path == "/api/progress":
            nid = payload.get("node")
            if nid:
                store_progress.update(nid, payload.get("page", 0))
            self.send_json({"ok": True})
            return

        # 封面右键的两项：{op:"reload"|"set", node}
        #   reload = 重载封面（子树里所有文件夹层按「下一级文件夹里的第一个封面」重算）
        #   set    = 设为封面（把这张卡的封面写成上一级文件夹的封面，并落盘）
        # 只改内存里的 cover 字段 + 一份 data/covers.json，不重建整棵树
        if u.path == "/api/cover":
            op = payload.get("op")
            nid = payload.get("node") or ""
            with store_state.LOCK:
                if op == "reload":
                    # order = 前端按当前视图排序算好的 {文件夹 id: [子项 id…]}：
                    # 「第一张卡」必须跟界面上看到的一致（标题 A-Z 是拼音序）
                    r = store_covers.reload_cover(nid, payload.get("order"))
                elif op == "reload-all":
                    # ⋯ 菜单「重载全部封面」：整库文件夹层，口径同 reload，单本一概不碰
                    r = store_covers.reload_all(payload.get("order"))
                elif op == "set":
                    r = store_covers.set_cover(nid)
                else:
                    r = {"ok": False, "msg": "未知的封面操作"}
            self.send_json(r)
            return

        # 多选「移动到」：把选中的卡片搬到目标文件夹（mover.do_move 负责规则 / 进度迁移）。
        # 搬完必须重建目录树 —— 节点 id 是路径的 md5，位置一变 id 全变。
        # 没有「撤销移动」接口（这个入口已按用户要求整体删掉）。
        if u.path == "/api/move":
            r = mover.do_move(payload.get("ids") or [], payload.get("target") or "")
            if r.get("ok"):
                data = rebuild_tree()
                r["nodes"] = len(data["nodes"])
                r["pages"] = len(store_state.PAGES)
            self.send_json(r)
            return

        # 封面右键「删除」：挪进 App 自己的回收站（trash.trash 负责规则 / 记录 / 进度快照）。
        # 删完必须重建目录树 —— 节点 id 是路径的 md5，文件一挪 id 就废了。
        if u.path == "/api/delete":
            r = trash.trash(payload.get("ids") or [])
            if r.get("ok"):
                data = rebuild_tree()
                r["nodes"] = len(data["nodes"])
                r["pages"] = len(store_state.PAGES)
            self.send_json(r)
            return

        # 从回收站恢复某一批（默认最近一批）
        if u.path == "/api/trash/restore":
            r = trash.restore(payload.get("id") or "last")
            if r.get("ok"):
                data = rebuild_tree()
                r["nodes"] = len(data["nodes"])
                r["pages"] = len(store_state.PAGES)
            self.send_json(r)
            return

        # 只恢复回收站里的一本（卡片右键「恢复」）：{op, key}，batch 的其余内容留在回收站
        if u.path == "/api/trash/restore_book":
            r = trash.restore_book(payload.get("op") or "", payload.get("key") or "")
            if r.get("ok"):
                data = rebuild_tree()
                r["nodes"] = len(data["nodes"])
                r["pages"] = len(store_state.PAGES)
            self.send_json(r)
            return

        # 回收站页多选后点「恢复」：{items:[{op,key}, …]}，一次搬完只重建一次树
        if u.path == "/api/trash/restore_books":
            r = trash.restore_books(payload.get("items") or [])
            if r.get("ok"):
                data = rebuild_tree()
                r["nodes"] = len(data["nodes"])
                r["pages"] = len(store_state.PAGES)
            self.send_json(r)
            return

        if u.path == "/api/reveal":
            # 顶部「在资源管理器中打开文件夹」：只认后端自己扫描出来的路径，
            # 前端传的是节点 id，拿不到也传不了绝对路径。
            n = store_state.NODES.get(payload.get("node", ""))
            # 只认节点自己的路径：root 节点在扫描时已指向第一个库根，
            # 传错 id 一律拒绝，避免误弹出一个无关的资源管理器窗口。
            path = (n or {}).get("path")
            if not path or not os.path.exists(path):
                self.send_json({"ok": False, "msg": "路径不存在"})
                return
            try:
                # 服务进程在后台，explorer 自己开出来的窗口会被压在浏览器后面；
                # util_reveal 负责开窗并把窗口前置（见该模块的说明）。
                util_reveal.open_and_focus(path)
            except OSError as e:
                self.send_json({"ok": False, "msg": str(e)})
                return
            self.send_json({"ok": True})
            return

        self.send_json({"error": "unknown endpoint"}, 404)


def serve():
    # 回收站现在放在软件数据根里（<BASE>/ComicMrTrash）：启动时先把历史位置
    # （盘根 X:\ComicMrTrash / <DATA>/trash）里的批次整体搬进来，再清到期的。
    try:
        got = trash.migrate()
        if got.get("moved") or got.get("fails"):
            print("trash migrate on start:", got, file=sys.stderr)
    except Exception as e:
        print("trash migrate on start failed:", e, file=sys.stderr)
    # App 一启动就把回收站里超过保留期（默认 7 天）的批次彻底删掉；
    # 删不掉（文件被占用 / 权限）的批次留到下次打开回收站时再试。
    try:
        got = trash.purge()
        if got.get("n"):
            print("trash purge on start:", got, file=sys.stderr)
    except Exception as e:
        print("trash purge on start failed:", e, file=sys.stderr)
    server = ThreadingHTTPServer((config.HOST, config.PORT), Handler)
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
