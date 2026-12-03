# -*- coding: utf-8 -*-
"""ComicMr 后端包。每个文件只负责一件事，见 config.py 顶部的模块地图。"""
import os
import sys

# 打包后 __file__ 在临时解包目录，程序根要取 exe 同级（详见 store_state.py）
BASE = (os.path.dirname(os.path.abspath(sys.executable))
        if getattr(sys, "frozen", False)
        else os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if BASE not in sys.path:
    sys.path.insert(0, BASE)
