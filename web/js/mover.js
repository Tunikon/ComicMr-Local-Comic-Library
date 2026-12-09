/* mover.js —— 多选「移动到」：把选中的卡片搬到另一个文件夹。

   为什么这么设计（推荐方案）：
     ① 入口只有一颗：多选态下横栏那颗「移动到」（#ct-move，落在排序/筛选/全屏收起来后的位置）。
        常态它不存在，不会让日常界面多出一个按钮。
     ② 目标用**文件夹面板**而不是拖拽：库根可能分在不同磁盘，跨层拖拽还要处理滚动与
        自动收合；面板把「能搬去哪」一次列清楚，也顺手把非法目标（自己 / 自己的子文件夹 /
        已经就在里面的）直接置灰并写明原因，点错也搬不动。
     ③ 面板是**可展开的树**（不是扁平的「只有第一层」）：每行左侧箭头点一下展开下一层，
        点名字才是「选这个文件夹当目标」；默认全部收起，所以第一眼仍只有最外层那几十项。
     ④ 搬完立刻**清空多选 + 重读书库**，用 toast 报告结果。**不提供撤销**（用户要求删掉
        「撤销上次移动」：误点会把库搞乱），后端也不再写 data/move_journal.json。
     ⑤ 真搬家在后端做（comicmr/mover.py）：规则校验、撞名改名、阅读进度迁移都在那里，
        前端只负责选目标与显示结果。

   样式在 move.css；接口是 comicmr/server_http.py 的 /api/move。 */
(function () {
  const CM = window.CM, $ = CM.$;

  const pop = $('#move-pop'), list = $('#move-pop-list'), q = $('#move-pop-q');
  const sub = $('#move-pop-sub'), hint = $('#move-pop-hint');
  const okBtn = $('#move-pop-ok');

  let targetId = null;      // 面板里选中的目标文件夹（可能是 disk: 开头的空文件夹）
  let folders = {};         // 全库文件夹树（含禁步原因），只在开面板时建一次
  let expanded = new Set(); // 已展开的文件夹 id
  let selIds = [];

  // 与后端 nat_sorted 同一个口味：数字按数值比，中文按拼音
  const natCmp = (a, b) => String(a).localeCompare(String(b), 'zh-Hans-CN', { numeric: true });

  const FOLDER_ICO = '<span class="move-row-ico"><svg viewBox="0 0 20 20" aria-hidden="true">'
    + '<path d="M2.6 6.2c0-.7.55-1.2 1.2-1.2h3.3l1.5 1.7h6.9c.7 0 1.2.55 1.2 1.2v7c0 .7-.55 1.2-1.2 1.2H3.8c-.7 0-1.2-.55-1.2-1.2z"/>'
    + '</svg></span>';
  // 展开箭头：竖向两个线段的小尖角，展开时转 90°（纯 CSS 控制，见 move.css）
  const TWIST = '<span class="move-twist"><svg viewBox="0 0 10 10" aria-hidden="true">'
    + '<path d="M3.4 1.8L6.6 5 3.4 8.2"/></svg></span>';
  const TWIST_GAP = '<span class="move-twist is-leaf"></span>';   // 没有子文件夹时占位，保证名字对齐

  /* ------------------------------------------------------------ 文件夹树
     一次遍历 NODES 建出「只含文件夹」的树；再把后端给的**空文件夹**（树上看不见、
     但磁盘上存在）并进来 —— 不然想往一个刚建好的空文件夹里放书就成了死路。
     顺带算好三种不能去的格子：自己 / 自己选中项的子文件夹 / 所有选中项原本就在的那个文件夹。 */
  function buildFolders(ids, disk) {
    const N = CM.TREE.nodes;
    const blocked = new Set(ids);
    ids.forEach(id => {
      (function walk(nid) {
        const n = N[nid];
        if (!n) return;
        (n.children || []).forEach(c => { blocked.add(c); walk(c); });
      })(id);
    });
    // 选中项原本的父文件夹：只有一个共同父时才置灰（来源分散时它仍可能是合法目标）
    const parents = new Set(ids.map(id => (N[id] || {}).parent).filter(Boolean));
    const homeOnly = parents.size === 1 ? [...parents][0] : null;

    const map = {};
    for (const id in N) {
      const n = N[id];
      // root 只用来当树的挂载点（自己不参与渲染、也不能当目标），文件夹才是候选项
      if (!n || (n.kind !== 'folder' && n.kind !== 'root')) continue;
      map[id] = {
        id, name: CM.dispName(n) || n.raw || id, raw: n.raw || n.name || id,
        parent: n.parent || '',
        books: n.bookCount || 0, kids: [], depth: 0, trail: [], reason: '',
      };
    }
    // 空文件夹：id 形如 disk:<12位哈希>，后端按路径解析，节点 id 体系里没有它
    (disk || []).forEach(d => {
      if (!d || !d.id || map[d.id]) return;
      map[d.id] = {
        id: d.id, name: d.name || d.raw || d.id, raw: d.raw || d.name || d.id,
        parent: d.parent || 'root', books: 0, kids: [], depth: 0, trail: [],
        reason: '', disk: true,
      };
    });
    for (const id in map) {
      const par = map[id].parent;
      if (map[par] && par !== id) map[par].kids.push(id);     // children 顺序沿用后端扫描顺序
    }
    /* 每层的文件夹顺序跟随书架顶栏的「排序」口径（CM.viewOrder：名称升降 / 日期升降，
       并套这一层的「指定排序」锁定）。空文件夹在书架上看不见、没有 added / 进不了锁定，
       不参与软件排序，统一按名字顺序排到同层末尾 —— 用户口径：空文件夹直接顺序排到末尾。 */
    function orderKids(parentId) {
      const f = map[parentId];
      if (!f) return;
      const normal = f.kids.filter(id => !(map[id] || {}).disk);
      const empty = f.kids.filter(id => (map[id] || {}).disk);
      let ordered = normal;
      if (normal.length && CM.viewOrder) {
        try { ordered = CM.viewOrder(normal.slice(), parentId); } catch (e) { ordered = normal; }
      }
      if (!ordered || !ordered.length) ordered = normal.slice()
        .sort((a, b) => natCmp(map[a].name, map[b].name));
      // 兜底：CM.viewOrder 理论上会原样返回，真漏了也不能让文件夹从树里消失
      const seen = new Set(ordered);
      normal.forEach(id => { if (!seen.has(id)) ordered.push(id); });
      empty.sort((a, b) => natCmp(map[a].name, map[b].name));
      f.kids = ordered.concat(empty);
    }
    for (const id in map) orderKids(id);
    // depth / 面包屑：从 root 的直接子文件夹开始算
    function seed(id, depth, trail) {
      const f = map[id];
      if (!f) return;
      f.depth = depth;
      f.trail = trail;
      f.kids.forEach(k => seed(k, depth + 1, trail.concat(f.name)));
    }
    ((map['root'] || {}).kids || []).forEach(id => seed(id, 0, []));

    // 被禁用的格子：自己 / 自己选中项的子文件夹（空文件夹没进 children，要沿父链看）
    function blockedAncestor(id) {
      let cur = map[id] ? map[id].parent : '', hops = 0;
      while (cur && map[cur] && hops++ < 64) {
        if (blocked.has(cur)) return cur;
        cur = map[cur].parent;
      }
      return null;
    }
    for (const id in map) {
      const f = map[id];
      if (blocked.has(id)) {
        f.reason = id === homeOnly ? '已经在这个文件夹里'
          : (ids.includes(id) ? '就是它自己' : '在它自己的子文件夹里');
      } else if (id === homeOnly) {
        f.reason = '已经在这个文件夹里';
      } else if (blockedAncestor(id)) {
        f.reason = '在它自己的子文件夹里';
      }
    }
    return map;
  }

  function breadcrumb(id) {
    const parts = [];
    let cur = id, hops = 0;
    while (cur && hops++ < 64) {
      const f = folders[cur];
      if (f) { parts.unshift(f.name); cur = f.parent; continue; }
      const n = CM.TREE.nodes[cur];
      if (!n) break;
      parts.unshift(CM.dispName(n) || n.raw || cur);
      cur = n.parent;
    }
    return parts.join(' / ');
  }

  /* 把某个目标的所有祖先展开（搜索后点中深层项、或重开后仍能看见它） */
  function expandTo(id) {
    let cur = (folders[id] || {}).parent;
    while (cur && folders[cur]) {
      expanded.add(cur);
      cur = folders[cur].parent;
    }
  }

  /* 命中片段标蓝：搜索时能一眼看出来是哪几个字撞上了，其余字符不动。 */
  function markName(name, kw) {
    if (!kw) return CM.esc(name);
    const i = name.toLowerCase().indexOf(kw);
    if (i < 0) return CM.esc(name);
    return CM.esc(name.slice(0, i))
      + '<span class="move-hit">' + CM.esc(name.slice(i, i + kw.length)) + '</span>'
      + CM.esc(name.slice(i + kw.length));
  }

  /* kind：'tree' 普通树行 / 'hit' 搜索命中的行 / 'context' 搜索时只用来撑结构的祖先行。
     搜索态一律不画展开箭头（结构已经按命中路径摊开了，再点开反而乱）。 */
  function rowHtml(f, depth, kind, kw) {
    const open = expanded.has(f.id);
    const hit = kind === 'hit';
    const ctx = kind === 'context';
    const pad = 12 + depth * 16;
    const tail = f.reason
      ? `<span class="move-row-reason">${CM.esc(f.reason)}</span>`
      : f.disk ? `<span class="move-row-empty">空文件夹</span>`
        : (hit && f.books ? `<span class="move-row-count">${f.books} 本</span>` : '');
    return `<button class="move-row${f.reason ? ' is-disabled' : ''}${f.id === targetId ? ' is-sel' : ''}`
      + `${open ? ' is-open' : ''}${hit ? ' is-hit' : ''}${ctx ? ' is-context' : ''}"`
      + ` data-id="${CM.esc(f.id)}" style="padding-left:${pad}px;--lvl:${depth}">`
      + (kind === 'tree' && f.kids.length ? TWIST : TWIST_GAP)
      + FOLDER_ICO
      + `<span class="move-row-name">${markName(f.name, hit ? kw : '')}</span>${tail}</button>`;
  }

  /* 渲染：
     无关键字 → 普通可展开的树（只铺已展开的层级）。
     有关键字 → **保持原有文件夹结构**：命中的文件夹 + 它们的全部祖先一起画出来，
                祖先行压暗当「路径背景」，命中行正常亮度并高亮撞上的字；
                不相关的兄弟目录一律不收，所以结果是「一棵瘦下来的树」，而不是一堆散行。 */
  function render() {
    const kw = (q.value || '').trim().toLowerCase();
    let html = '';

    if (!kw) {
      const out = [];
      function push(id, depth) {
        const f = folders[id];
        if (!f) return;
        out.push(rowHtml(f, depth, 'tree', ''));
        if (expanded.has(id)) f.kids.forEach(k => push(k, depth + 1));
      }
      ((folders['root'] || {}).kids || []).forEach(id => push(id, 0));
      html = out.join('');
    } else {
      const hits = Object.keys(folders)
        .filter(id => id !== 'root' && folders[id].name.toLowerCase().includes(kw))
        .slice(0, 120);
      const hitSet = new Set(hits), keep = new Set();
      hits.forEach(id => {                       // 命中项 + 所有祖先都要留，结构才连得上
        let cur = id;
        while (cur && folders[cur]) { keep.add(cur); cur = folders[cur].parent; }
      });
      const out = [];
      function push(id, depth) {
        if (!keep.has(id)) return;
        const f = folders[id];
        if (!f) return;
        out.push(rowHtml(f, depth, hitSet.has(id) ? 'hit' : 'context', kw));
        f.kids.forEach(k => push(k, depth + 1));
      }
      ((folders['root'] || {}).kids || []).forEach(id => push(id, 0));
      html = out.join('');
    }

    list.innerHTML = html || '<div class="move-row-none">没有匹配的文件夹</div>';

    list.querySelectorAll('.move-row').forEach(row => {
      const id = row.dataset.id;
      const twist = row.querySelector('.move-twist');
      if (twist && !twist.classList.contains('is-leaf')) {
        twist.onclick = e => {                      // 点箭头只展开/收起，不改变目标
          e.stopPropagation();
          if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
          render();
        };
      }
      row.onclick = () => {
        if (row.classList.contains('is-disabled')) return;
        targetId = id;
        expandTo(id);                            // 搜到的深层目标：把祖先先展开，清掉搜索词后也还能看见
        list.querySelectorAll('.move-row.is-sel').forEach(x => x.classList.remove('is-sel'));
        row.classList.add('is-sel');
        hint.textContent = '目标：' + breadcrumb(id);
        okBtn.disabled = false;
        rememberTarget(id);                      // 记下这次选的位置，下次开面板直接停在这里
      };
      row.ondblclick = () => {                      // 双击整行 = 展开/收起（顺手的手感）
        const kid = folders[id] && folders[id].kids.length;
        if (!kid) return;
        if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
        render();
      };
    });

    // 搜到东西就先把第一处命中滚进视野，省得用户自己在长列表里找
    const firstHit = kw && list.querySelector('.move-row.is-hit');
    if (firstHit) firstHit.scrollIntoView({ block: 'nearest' });
  }

  /* ------------------------------------------------------- 上次选的目标
     记住「上一次点过哪个文件夹当目标」（localStorage，属于界面偏好，丢了也不影响别的）。
     下次开面板：这个位置如果还合法就自动选中、把祖先展开并滚到视野里；
     不合法（已被搬走 / 删掉，或这次选中的东西本来就在它里面）就安静地退回「先选一个目标」。 */
  const LAST_KEY = 'cm.move.lastTarget';

  function rememberTarget(id) {
    const f = folders[id];
    if (!f) return;
    CM.store.set(LAST_KEY, { id: id, name: f.name, at: Date.now() });
  }

  function lastTargetId() {
    const v = CM.store.get(LAST_KEY, null);
    return (v && v.id) || null;
  }

  /* ------------------------------------------------------------ 面板 */
  // 后端给的「树上看不见的空文件夹」：书架不显示空目录，但搬到它里面必须选得到
  async function loadDiskFolders() {
    try {
      const r = await CM.api('/api/move/folders');
      return (r && r.ok && Array.isArray(r.dirs)) ? r.dirs : [];
    } catch (e) {
      return [];
    }
  }

  /* 面板有两种来意：
       · 正常「移动到」—— 目标搬的是当前多选勾中的那批；
       · 「挑一个文件夹」—— 快捷移动的预设编辑器借它选目标，不搬书，只把选中的
         文件夹 id / 名字回给回调（opts.pick + opts.onPick）。
     两种来意共用同一棵文件夹树、同一套搜索与禁用规则，所以这里只分叉「谁来用结果」。 */
  let picking = false, pickCb = null;

  async function openPanel(opts) {
    opts = opts || {};
    picking = !!opts.pick;
    pickCb = picking ? (opts.onPick || null) : null;

    if (!picking) {
      if (!CM.selectOn || !CM.selectOn()) { CM.toast('先进多选模式再移动'); return; }
      selIds = CM.selectIds();
      if (!selIds.length) { CM.toast('先选几项再移动'); return; }
    } else {
      selIds = [];                       // 挑目标时没有「选中项」，所有文件夹都可选
    }
    if (!CM.TREE) { CM.toast('书库还没加载完'); return; }

    const disk = await loadDiskFolders();
    folders = buildFolders(selIds, disk);
    targetId = null;
    expanded = new Set();
    q.value = '';
    $('#move-pop-title').textContent = picking ? '添加快捷移动预设' : '移动到';
    sub.textContent = picking ? (opts.title || '选一个文件夹作为预设目标')
                              : ('已选 ' + selIds.length + ' 项');
    okBtn.textContent = picking ? '设为预设' : '移动到此处';

    const last = lastTargetId();
    if (last && folders[last] && !folders[last].reason) {
      targetId = last;
      expandTo(last);
    }
    hint.textContent = targetId ? '目标：' + breadcrumb(targetId) : '先选一个目标文件夹';
    okBtn.disabled = !targetId;

    pop.classList.remove('hidden');
    render();
    const sel = targetId && list.querySelector('.move-row.is-sel');
    if (sel) sel.scrollIntoView({ block: 'center' });   // 停在原来的位置
    else list.scrollTop = 0;
    setTimeout(() => q.focus(), 30);
  }

  function closePanel() {
    pop.classList.add('hidden');
    targetId = null;
    folders = {};
    expanded = new Set();
    picking = false;
    pickCb = null;
  }

  /* ------------------------------------------------------------ 真搬 */
  async function doMove() {
    if (!targetId) return;
    // 挑目标：不搬书，把「文件夹 id + 名字 + 面包屑」交回给预设编辑器
    if (picking) {
      const cb = pickCb, id = targetId;
      const name = (folders[id] || {}).name || id;
      const path = breadcrumb(id);
      closePanel();
      if (cb) cb(id, name, path);
      return;
    }
    okBtn.disabled = true;
    okBtn.textContent = '移动中…';
    const r = await CM.post('/api/move', { ids: selIds, target: targetId });
    okBtn.textContent = '移动到此处';
    if (!r || !r.ok) {
      okBtn.disabled = false;
      CM.toast((r && r.msg) || '移动失败');
      return;
    }
    closePanel();
    CM.clearSelect();
    await CM.load();                       // 路径变了 → 节点 id 全变，必须重读整棵树
    const skipped = (r.skipped || []).length;
    CM.toast((r.title || ('已移动 ' + r.moved + ' 项'))
      + (skipped ? '（跳过 ' + skipped + ' 项）' : ''));
  }

  // 给别的模块（快捷移动的预设编辑器）复用这棵文件夹树：只看不改，结果走回调
  CM.pickFolder = function (opts) {
    return openPanel(Object.assign({ pick: true }, opts || {}));
  };

  /* ------------------------------------------------------------ 绑定 */
  const moveBtn = $('#ct-move');
  if (moveBtn) moveBtn.onclick = e => { e.stopPropagation(); openPanel(); };
  $('#move-pop-close').onclick = closePanel;
  $('#move-pop-cancel').onclick = closePanel;
  okBtn.onclick = doMove;
  pop.onclick = e => { if (e.target === pop) closePanel(); };
  q.oninput = render;

  document.addEventListener('keydown', e => {
    if (pop.classList.contains('hidden')) return;
    if (e.key === 'Escape') { e.stopPropagation(); closePanel(); return; }
    // 焦点在搜索框里时，上下键用来选行更方便；Enter 仍是「移动」
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = [...list.querySelectorAll('.move-row:not(.is-disabled)')];
      if (!rows.length) return;
      e.preventDefault();
      const at = rows.findIndex(r => r.classList.contains('is-hover-key'));
      const next = e.key === 'ArrowDown'
        ? rows[Math.min(rows.length - 1, at < 0 ? 0 : at + 1)]
        : rows[Math.max(0, at < 0 ? 0 : at - 1)];
      rows.forEach(r => r.classList.remove('is-hover-key'));
      next.classList.add('is-hover-key');
      next.scrollIntoView({ block: 'nearest' });
      next.click();
      return;
    }
    if (e.key === 'Enter' && !okBtn.disabled) { e.stopPropagation(); doMove(); }
  }, true);

  // 退出多选就收面板（避免面板开着、底下已经不勾了）
  const setSel = CM.setSelectMode;
  CM.setSelectMode = function (v) {
    if (!v) closePanel();
    return setSel.apply(this, arguments);
  };

  CM.openMovePanel = openPanel;
})();
