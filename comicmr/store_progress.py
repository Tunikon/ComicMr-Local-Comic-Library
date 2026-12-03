# -*- coding: utf-8 -*-
"""阅读进度：按目录树节点 id 记页号，存在 data/progress.json。"""
import json
import time

from . import store_state, util_common


def load():
    try:
        with open(store_state.PROGRESS_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save(data):
    with store_state.LOCK:
        util_common.write_json_atomic(store_state.PROGRESS_FILE, data)


def remap(mapping):
    """改名识别（store_rename）用：把整批记录从旧节点 id 搬到改名后的新 id。

    目标 id 上已经有记录时不覆盖（保留新的那份），旧键照样摘掉，免得留孤儿。
    """
    if not mapping:
        return 0
    with store_state.LOCK:
        data = load()
        moved = 0
        for old, new in mapping.items():
            if old == new or old not in data:
                continue
            rec = data.pop(old)
            if new not in data:
                data[new] = rec
                moved += 1
        if moved:
            save(data)
        return moved


def update(node_id, page):
    # 读-改-写必须整体加锁：ThreadingHTTPServer 下密集翻页会有多个 POST 并发，
    # 若只在 save() 里加锁，多个线程会同时写同一个 .tmp 并先后 os.replace，
    # 第二次 replace 找不到 tmp 会抛异常，前端就收到 ERR_EMPTY_RESPONSE。
    # store_state.LOCK 是 RLock，嵌套调用 save() 安全。
    #
    # page < 0（或 null）表示「恢复未读」：直接把这条记录删掉，而不是留一个 0。
    with store_state.LOCK:
        data = load()
        if page is None or int(page) < 0:
            data.pop(node_id, None)
        else:
            data[node_id] = {"page": int(page), "at": time.time()}
        save(data)
