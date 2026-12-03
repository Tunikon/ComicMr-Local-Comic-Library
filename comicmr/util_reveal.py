# -*- coding: utf-8 -*-
"""在资源管理器里打开路径，并把弹出的窗口提到最前面。

为什么需要这一步：/api/reveal 是由 Python 服务进程代发的，而服务进程永远在后台。
explorer.exe 收到请求后确实会开窗，但 Windows 的前台锁只允许「正在前台的进程」把
新窗口提到最前，于是资源管理器被压在浏览器后面 —— 点了菜单却看不见窗口。

这里的做法是先记下列表里现有的资源管理器窗口，开窗后等新窗口出现（或等标题里
带上目标文件夹名的那一个，考虑窗口复用），然后 ShowWindow(RESTORE) + 一次 Alt
键击（借「刚有键盘输入」绕过前台锁）+ SetForegroundWindow 把它拉到最前。

只负责这一件事；接口层只调 open_and_focus()，不关心实现。
"""
import ctypes
import ctypes.wintypes as wt
import os
import subprocess
import threading
import time

user32 = ctypes.WinDLL("user32", use_last_error=True)

SW_RESTORE = 9
SW_SHOW = 5
VK_MENU = 0x12
KEYEVENTF_KEYUP = 0x0002
EXPLORER_CLASS = "CabinetWClass"     # 资源管理器主窗口的窗口类
FOCUS_WAIT = 1.6                     # 等新窗口出现的上限（秒）
POLL = 0.05


def _class_name(hwnd):
    buf = ctypes.create_unicode_buffer(64)
    user32.GetClassNameW(hwnd, buf, 64)
    return buf.value


def _window_text(hwnd):
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def _explorer_windows():
    """当前所有资源管理器主窗口的句柄。"""
    found = []
    callback_type = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

    def _each(hwnd, _lparam):
        if _class_name(hwnd) == EXPLORER_CLASS:
            found.append(int(hwnd))
        return True

    user32.EnumWindows(callback_type(_each), 0)
    return found


def _focus(hwnd):
    """把窗口复原并拉到最前。"""
    user32.ShowWindow(hwnd, SW_RESTORE)
    user32.ShowWindow(hwnd, SW_SHOW)
    # 前台锁：先模拟一次 Alt 键按下 / 抬起，系统认作「用户刚有输入」，
    # 紧接着的 SetForegroundWindow 就不会被静默拒绝。
    user32.keybd_event(VK_MENU, 0, 0, 0)
    user32.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0)
    user32.SetForegroundWindow(hwnd)
    user32.BringWindowToTop(hwnd)


def _wait_and_focus(before, name, deadline):
    low = (name or "").casefold()
    while time.time() < deadline:
        current = _explorer_windows()
        fresh = [h for h in current if h not in before]
        if not fresh and low:
            # 窗口被复用时不会有「新」句柄，退一步按标题里的文件夹名找
            fresh = [h for h in current if low in _window_text(h).casefold()]
        if fresh:
            _focus(fresh[-1])
            return True
        time.sleep(POLL)
    return False


def open_and_focus(path):
    """打开文件所在目录（文件会给它选中）或直接打开文件夹，并前置窗口。"""
    path = os.path.normpath(path)
    before = _explorer_windows()
    if os.path.isfile(path):
        # /select 打开的是文件所在的那一层，标题里出现的是父文件夹名
        name = os.path.basename(os.path.dirname(path))
        subprocess.Popen(["explorer", "/select," + path])
    else:
        name = os.path.basename(path) or path
        subprocess.Popen(["explorer", path])
    # 开窗与前置放到后台线程：接口立刻返回，窗口出现后再抢前台
    threading.Thread(target=_wait_and_focus,
                     args=(before, name, time.time() + FOCUS_WAIT),
                     daemon=True).start()
