# -*- coding: utf-8 -*-
"""ComicMr 启动入口 —— 只负责把服务跑起来，其它逻辑都在 comicmr/ 里。"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import config
from comicmr import store_state, scanner_folder, server_http


def main():
    data = scanner_folder.build_tree()
    print("Tree: %d nodes, %d pages" % (len(data["nodes"]), len(store_state.PAGES)))
    url = "http://%s:%d" % (config.HOST, config.PORT)
    print("Serving at", url, flush=True)
    server_http.serve()


if __name__ == "__main__":
    main()
