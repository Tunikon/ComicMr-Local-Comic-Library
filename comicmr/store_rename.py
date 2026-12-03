# -*- coding: utf-8 -*-
"""改名识别 —— 路径变了但实体没变时，把持久记录迁到新节点 id。

节点 id 是路径的 md5（``util_common.short_id``），所以文件夹 / 文件一改名 id 就变：
``data/progress.json``（键 = 节点 id）、``data/covers.json``（picks / nonce 都是节点 id）
里的记录立刻变成孤儿 —— 界面上表现为「这本书变回未读」「手动选的封面没了」。
前端的「指定排序」（localStorage 的 ``comicmr-pins``，层 key 与列表项都是节点 id）
以及「设为背景」（``CM.S.shelfBg``）同理。

**判定依据**：rename 不改动被改名对象自身的 mtime（只改父目录的），所以
「消失的旧节点」与「新出现的节点」在下面这些签名相同时视为同一个实体：

    folder   (kind, mtime, 直接子项原名集合 [+是否带「本层图片」那张卡])
    album    (kind, mtime, 页数)
    book     (kind, mtime, 页数)

第二轮兜底只给 folder：结构与 mtime 都变了（某些工具改名会重写 mtime）时，
仍可按「直接子项原名集合完全相同」认。book / album 不做这一轮 —— 页数相同太容易撞。

命中一个改名后按**路径后缀**把整棵子树的 id 全部对出来（目录改名时，下面每一本
的 id 也都变了）。签名必须**一对一**才迁：一对多 / 多对一一律放弃 —— 宁可丢进度，
也不能把进度安到别人的书上。

跨会话：进程刚启动时内存里还没有上一棵树，所以每次重建完把签名落到
``data/tree_ids.json``，下次启动读它当「上一份」，关着软件改名同样能认出来。
"""
import os
import sys
import json
import time

from . import store_state, store_progress, store_covers, util_common

# 本进程内累积的 old_id -> new_id：随 /api/tree 下发，前端拿它改 localStorage
# 里的 comicmr-pins / shelfBg（见 web/js/toolbar.js 的 CM.remapIds）。
PENDING = {}


def _norm(path):
    """比较用的路径口径：全是小写 + 反斜杠（Windows 上只改大小写也算改名）。"""
    return os.path.normcase(os.path.normpath(path or ""))


def _kids_of(node):
    """folder 的结构签名：直接子项的原名（自然序无关，排序后比对），
    外加「自己还有一张本层图片卡」（id 以 __self 结尾）这个标记。"""
    names, self_album = [], False
    for cid in (node.get("children") or []):
        c = store_state.NODES.get(cid)
        if not c:
            continue
        if str(cid).endswith("__self"):
            self_album = True
            continue
        names.append(str(c.get("raw") or c.get("name") or ""))
    names.sort()
    if self_album:
        names.append("\x00self")
    return tuple(names)


def snapshot():
    """当前树里每个节点的身份签名：{id: (归一化路径, kind, mtime, 页数, 子项签名)}。

    只用节点上已经有的字段，不碰磁盘（2222 个节点几毫秒）。
    """
    out = {}
    for nid, n in store_state.NODES.items():
        if nid == "root" or not n.get("path"):
            continue
        out[nid] = (_norm(n.get("path")),
                    n.get("kind"),
                    round(float(n.get("added") or 0.0), 2),
                    int(n.get("pageCount") or 0),
                    _kids_of(n) if n.get("kind") == "folder" else ())
    return out


def before():
    """重建前拍「上一份」：进程里已有树就用内存，冷启动退回上次落盘的快照。"""
    snap = snapshot()
    return snap if snap else load_prev()


def load_prev():
    try:
        with open(store_state.IDS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {}
    nodes = data.get("nodes") if isinstance(data, dict) else None
    if not isinstance(nodes, dict):
        return {}
    out = {}
    for nid, v in nodes.items():
        if not isinstance(v, list) or len(v) < 5:
            continue
        try:
            out[nid] = (str(v[0]), v[1], float(v[2] or 0.0),
                        int(v[3] or 0), tuple(str(x) for x in (v[4] or ())))
        except (TypeError, ValueError):
            continue
    return out


def save_snapshot(snap=None):
    """把签名落盘（每次建树 / 增量重扫之后调用），给下次冷启动做比对基准。"""
    snap = snapshot() if snap is None else snap
    payload = {"at": int(time.time()),
               "nodes": {k: [v[0], v[1], v[2], v[3], list(v[4])]
                         for k, v in snap.items()}}
    try:
        util_common.write_json_atomic(store_state.IDS_FILE, payload, indent=None)
    except OSError as e:
        print("tree_ids write failed:", e, file=sys.stderr)


def _sig(info, mode, only):
    """一档比对口径下的签名。mode:
        strong  改名前后的 mtime 与结构都对得上（最可靠）
        mtime   只有 mtime 对得上（用户在同一批里改了好几个名字、结构跟着变了）
        kids    只有结构对得上（某些工具改名会重写 mtime），只给 folder
    """
    kind, mtime, pages, kids = info[1], info[2], info[3], info[4]
    if only and kind not in only:
        return None
    if mode == "strong":
        if kind == "folder":
            return (kind, mtime, kids)
        if kind == "book":
            return (kind, mtime, pages)
        if kind == "album":
            return (kind, mtime, pages)
        return None
    if mode == "mtime":
        # 只给 folder 用：一本书仅凭 mtime 认人太危险（同批下载常常落在同一秒）
        return (kind, mtime) if kind == "folder" else None
    if mode == "kids":
        return (kind, kids) if kind == "folder" else None
    return None


def _pair(prev, now, gone, born, mode, only=None):
    """按签名一对一配对；同一签名出现多个候选就整组放弃。"""
    olds, news = {}, {}
    for nid in gone:
        k = _sig(prev[nid], mode, only)
        if k:
            olds.setdefault(k, []).append(nid)
    for nid in born:
        k = _sig(now[nid], mode, only)
        if k:
            news.setdefault(k, []).append(nid)
    pairs = []
    for k, a in olds.items():
        b = news.get(k)
        if b and len(a) == 1 and len(b) == 1:
            pairs.append((a[0], b[0]))
    return pairs


def _infer_parents(prev, now, prev_idx, now_idx, pairs, prev_ids, now_ids):
    """由已经认出的孩子反推父文件夹的对应关系。

    用户常常「改文件夹名的同时把里面的某本也改了名」：父目录自己的 mtime 会跟着变
    （改子项会刷新父目录），结构签名也就变了，前几档全对不上。但孩子本身是按
    mtime + 页数认出来的，它的父目录换了名字这件事就能反推出来：
        旧父目录（这次消失） ↔ 新父目录（这次新出现），支持数 = 认出的孩子个数。
    一个旧父目录只接受一个证据足够的候选；一对多的全部放弃。
    """
    for _ in range(6):
        cands = {}
        for old_id, new_id in pairs.items():
            op = os.path.dirname(prev[old_id][0])
            np_ = os.path.dirname(now[new_id][0])
            if not op or not np_ or op == np_:
                continue
            o = prev_idx.get(op)
            n = now_idx.get(np_)
            o = o[0] if o else None
            n = n[0] if n else None
            if not o or not n or prev[o][1] != "folder" or now[n][1] != "folder":
                continue
            if o in pairs or n in pairs.values():
                continue
            if o not in prev_ids or n in prev_ids or o in now_ids:
                continue
            cands.setdefault((o, n), set()).add(old_id)

        # 一对一：一个旧父目录只对一个新父目录，反之亦然；任何一头撞车就整组放弃
        fwd, rev, bad = {}, {}, set()
        for (o, n), kids in cands.items():
            gone_kids = sum(1 for nid, info in prev.items()
                            if os.path.dirname(info[0]) == os.path.dirname(prev[o][0])
                            and nid not in now_ids)
            if len(kids) < 2 and gone_kids > 1:
                continue                       # 只有 1 个证据、又不止它一个变了：证据不够
            if o in fwd or n in rev:
                bad.add(o)
                if n in rev:
                    bad.add(rev[n])
                continue
            fwd[o] = n
            rev[n] = o
        fresh = {o: n for o, n in fwd.items() if o not in bad}
        if not fresh:
            break
        pairs.update(fresh)
    return pairs


def _expand(prev, now, idx, old_id, new_id, out):
    """把一个改名对摊成整棵子树：老路径前缀换成新路径前缀，按路径后缀找新 id。

    目录改名时下面每一本的 id 也都变了，只迁顶层那一个不够。
    以 __self 结尾的节点（文件夹自带的「本层图片」卡）路径与父目录相同，单独对齐。
    """
    old_path = prev[old_id][0]
    new_path = now[new_id][0]
    sep = os.sep
    for nid, info in prev.items():
        p = info[0]
        if p == old_path:
            rel = ""
        elif p.startswith(old_path + sep):
            rel = p[len(old_path):]
        else:
            continue
        tgt = idx.get(new_path + rel)
        if not tgt:
            continue
        base, self_id = tgt
        want = self_id if str(nid).endswith("__self") else base
        if want:
            out[nid] = want


def _build_index(now):
    """归一化路径 -> (普通节点 id, __self 节点 id)：同一路径上可能挂着两个节点。"""
    idx = {}
    for nid, info in now.items():
        p = info[0]
        slot = idx.setdefault(p, [None, None])
        if str(nid).endswith("__self"):
            slot[1] = nid
        else:
            slot[0] = nid
    return {p: tuple(v) for p, v in idx.items()}


def _remember(mapping):
    """累积到 PENDING（顺带把链式改名 a→b→c 折叠成 a→c）。"""
    for old, new in mapping.items():
        if old == new:
            continue
        for k, v in list(PENDING.items()):
            if v == old:
                PENDING[k] = new
        PENDING[old] = new


def pending():
    return dict(PENDING) if PENDING else None


def reconcile(prev=None):
    """重建之后调用：识别改名并把 progress / covers 迁到新 id，返回迁移的节点数。

    必须在 ``store_covers.apply_overrides()`` 之前调用 —— 否则它会把「源节点不在树上」
    的手动封面记录当成失效直接删掉。
    """
    if not prev:
        return 0
    try:
        now = snapshot()
        gone = [n for n in prev if n not in now]
        born = [n for n in now if n not in prev]
        if not gone or not born:
            return 0
        prev_ids, now_ids = set(prev), set(now)
        prev_idx = _build_index(prev)
        now_idx = _build_index(now)
        # 三档由严到宽，逐档消化还没有主的节点；同签名多候选一律跳过（宁缺勿错）
        #   strong  全签名（folder = mtime + 子项名单；book / album = mtime + 页数）
        #   mtime   只给 folder：工具改名把 mtime 重写了
        #   kids    只给 folder：结构还在、mtime 变了
        pairs = {}
        rest_gone, rest_born = gone, born
        for mode in ("strong", "mtime", "kids"):
            got = _pair(prev, now, rest_gone, rest_born, mode,
                        only=("folder",) if mode == "kids" else None)
            if not got:
                continue
            for old_id, new_id in got:
                pairs[old_id] = new_id
            used_old = {o for o, _ in got}
            used_new = {n for _, n in got}
            rest_gone = [x for x in rest_gone if x not in used_old]
            rest_born = [x for x in rest_born if x not in used_new]
            if not rest_gone or not rest_born:
                break
        # 孩子认出来了、父目录的名字与 mtime 都跟着变的那批，用孩子反推父目录
        pairs = _infer_parents(prev, now, prev_idx, now_idx, pairs, prev_ids, now_ids)
        mapping = {}
        for old_id, new_id in pairs.items():
            _expand(prev, now, now_idx, old_id, new_id, mapping)
        if not mapping:
            return 0
        store_progress.remap(mapping)
        store_covers.remap(mapping)
        _remember(mapping)
        return len(mapping)
    except Exception as e:                     # 任何异常都不能拖垮建树
        print("rename detect failed:", e, file=sys.stderr)
        return 0
