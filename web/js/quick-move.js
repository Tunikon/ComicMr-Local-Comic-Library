/* quick-move.js —— 「快捷移动」：把「多选 → 移动到 → 一层层找目标」压成一次右键。

   用户口径（阶段 160）：
     · 在多选界面点「快捷移动」进入；进入后**它自己活着** —— 返回上一级再进来、
       进阅读器再回来，都不退出；只有再点一次「快捷移动」才真正退出。
     · 这一态下右键封面，不再弹「已读 / 未读 / 背景 / 删除」，只弹**当前文件夹的预设列表**，
       点一条就把这张卡搬到那条预设的文件夹里。
     · 预设可多条、可删、按文件夹各存一份，长期存在 localStorage；关软件只结束状态，预设留着。

   三个关键设计：
     1. 状态=模块内的一个布尔 + body.quick-move-mode，**不挂在多选 / 渲染的生命周期上**
        （退出多选、换层、reload 都不会碰它 —— 这正是「不被打断」的实现方式）。
        不写 localStorage：关软件即结束，符合口径。
     2. 进入时先退出多选：多选态的左键被「勾选」占着，进不了阅读器；而且这一态的动作是
        右键而不是勾选，勾选留着只会让右键语义打架。
     3. 右键走 shelf.js 的 CM.openCoverCtx（自备 items + onPick），弹出位置 / 蓝框 /
        收起时机全是原来那一套，不另造菜单；预设目标借 mover.js 的文件夹树（CM.pickFolder），
        所以「树上看得见的层 + 磁盘上还没进库的空文件夹」都能选。 */
(function () {
  const CM = window.CM, $ = CM.$;
  const KEY = 'comicmr-quick-presets';      // { 文件夹 id: [ {id,name,path} ] }
  const CUR_KEY = () => CM.CUR || 'root';

  let quick = false;        // 只活在内存：关软件即结束（预设不受影响）
  let menuCardId = null;    // 菜单当前为主是谁弹的（同一张再右击 = 收起）

  /* ------------------------------------------------------------ 预设存取 */
  function readAll() {
    const v = CM.store.get(KEY, {});
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }
  function writeAll(all) {
    if (all && Object.keys(all).length) CM.store.set(KEY, all);
    else { try { localStorage.removeItem(KEY); } catch (e) {} }
  }
  function listOf(key) {
    const arr = readAll()[key];
    if (!Array.isArray(arr)) return [];
    return arr.filter(p => p && typeof p.id === 'string' && p.id);
  }
  function setList(key, arr) {
    const all = readAll();
    if (arr && arr.length) all[key] = arr;
    else delete all[key];
    writeAll(all);
  }

  /* 预设里的目标还在不在。节点 id 是路径 md5，文件夹改名 / 删除后就失效了；
     disk: 开头的是「磁盘上还没进库的空文件夹」，树里本来就看不到，交给后端判。 */
  function alive(p) {
    if (!p || !p.id) return false;
    if (p.id.indexOf('disk:') === 0) return true;
    const nodes = CM.TREE && CM.TREE.nodes;
    return nodes ? !!nodes[p.id] : true;
  }

  function folderName() {
    if (!CM.CUR || CM.CUR === 'root') return '书库根目录';
    const n = CM.nodeOf ? CM.nodeOf(CM.CUR) : null;
    return (n && CM.dispName(n)) || '当前文件夹';
  }

  function nameOfKey(key) {
    if (!key || key === 'root') return '书库根目录';
    const n = CM.nodeOf ? CM.nodeOf(key) : null;
    return (n && CM.dispName(n)) || '上层文件夹';
  }

  /* 「含子文件夹」（p.deep）：一条预设可以只属于本层，也可以沿用给它下面的所有层。
     沿用的意义是「新开一层不用再配一遍」——
     在父层勾上，之后进任何子层、以及将来新建的子文件夹，右键里都直接有这条。

     生效列表 = 本层自己的（全部） + 每一层祖先里勾了 deep 的（去重、本层优先）。
     祖先链从 TREE 的 parent 往上走，到 'root' 为止（'root' 也是合法的预设层 key）。 */
  function ancestorsOf(key) {
    const out = [];
    const nodes = CM.TREE && CM.TREE.nodes;
    if (!nodes || key === 'root') return out;
    const seen = new Set([key]);
    let cur = key;
    while (cur && nodes[cur]) {
      const p = nodes[cur].parent || 'root';
      if (seen.has(p)) break;
      seen.add(p);
      out.push(p);
      if (p === 'root') break;
      cur = p;
    }
    return out;
  }

  /* [{p, from}]：from = 来自哪一层（null = 本层）。顺带把「目标就是当前这一层」
     的条目摘掉 —— 搬进自己所在层等于什么也没做（沿用的父层指向父层时最容易出现）。 */
  function effectiveOf(key) {
    const own = listOf(key).filter(alive);
    const seen = new Set(own.map(p => p.id));
    const out = own.map(p => ({ p, from: null }));
    ancestorsOf(key).forEach(anc => {
      listOf(anc).filter(alive).forEach(p => {
        if (!p.deep || seen.has(p.id)) return;
        seen.add(p.id);
        out.push({ p, from: anc });
      });
    });
    return out.filter(x => x.p.id !== key);
  }

  /* ------------------------------------------------------------ 开关 */
  function paint() {
    const b = $('#ct-quick');
    if (!b) return;
    b.classList.toggle('is-on', quick);
    b.setAttribute('aria-pressed', quick ? 'true' : 'false');
    b.title = quick ? '退出快捷移动（预设保留）' : '快捷移动';
  }

  function enter() {
    if (quick) return;
    quick = true;
    // 多选态收掉：这一态靠右键干活，左键要能照常翻层、开书（用户明确要能进阅读器再回来）
    if (CM.selectOn && CM.selectOn()) CM.setSelectMode(false);
    document.body.classList.add('quick-move-mode');
    paint();
    const n = listOf(CUR_KEY()).filter(alive).length;
    CM.toast(n
      ? '快捷移动已开启：右键封面选目标'
      : '快捷移动已开启：点顶栏「预设」先加一个目标文件夹');
  }

  function exit() {
    if (!quick) return;
    quick = false;
    document.body.classList.remove('quick-move-mode');
    closeEditor();
    if (CM.closeCoverCtx) CM.closeCoverCtx();
    menuCardId = null;
    paint();
    CM.toast('已退出快捷移动（预设保留）');
  }

  /* ------------------------------------------------------------ 右键：只出预设 */
  /* 用户口径（阶段 161）：右键里**只有预设**，连「编辑预设…」也不放；顶栏那颗「预设」
     才是唯一的编辑入口。一行提示也只留「快捷移动 · 文件夹名」，不再报「N 个预设」。
     所以这一层一条预设都没有时，右键干脆不弹菜单（弹一个只有标题的空框更奇怪），
     改给一句 toast 指路。 */
  function showMenu(x, y, id, card) {
    const key = CUR_KEY();
    // 本层自己的 + 上层勾了「含子文件夹」的（见 effectiveOf）。菜单里两者长得一样，
    // 沿用来的只靠悬停提示交代来源，避免多一层视觉噪音。
    const list = effectiveOf(key);
    if (!list.length) {
      CM.toast('这一层还没有预设：点顶栏「预设」先加一个');
      return;
    }
    menuCardId = id;
    CM.openCoverCtx(x, y, id, card, {
      items: list.map(x => ['qm:' + x.p.id, x.p.name, false,
        x.from ? ('来自「' + nameOfKey(x.from) + '」· 含子文件夹') : (x.p.path || '')]),
      tip: '快捷移动 · ' + folderName(),
      onPick: v => {
        if (typeof v !== 'string' || v.indexOf('qm:') !== 0) return;
        const hit = list.find(x => x.p.id === v.slice(3));
        if (hit) doQuickMove(id, hit.p);
      },
    });
  }

  async function doQuickMove(cardId, preset) {
    const n = CM.nodeOf && CM.nodeOf(cardId);
    if (!n) { CM.toast('这张卡已经不在书库里了'); return; }
    if (preset.id === cardId) { CM.toast('不能移动到它自己里面'); return; }
    const r = await CM.post('/api/move', { ids: [cardId], target: preset.id });
    if (!r || !r.ok) {
      CM.toast((r && r.msg) || '移动失败：目标文件夹可能已经改名或被删了');
      renderEditor();                 // 顺手把失效的预设从编辑器里清掉
      return;
    }
    await CM.load();                  // 路径变了 → 节点 id 全变，必须重读整棵树
    const skipped = (r.skipped || []).length;
    CM.toast('已移动到「' + preset.name + '」' + (skipped ? '（跳过 ' + skipped + ' 项）' : ''));
  }

  /* ------------------------------------------------------------ 预设编辑器 */
  function openEditor() {
    if (!quick) return;
    if (CM.closeCoverCtx) CM.closeCoverCtx();
    renderEditor();
    $('#qm-pop').classList.remove('hidden');
  }
  function closeEditor() {
    const p = $('#qm-pop');
    if (p) p.classList.add('hidden');
  }

  function renderEditor() {
    const key = CUR_KEY();
    const raw = listOf(key);
    const own = raw.filter(alive);
    if (own.length !== raw.length) setList(key, own);   // 顺手摘掉失效的预设
    $('#qm-sub').textContent = folderName();
    const box = $('#qm-list');

    // 本层的可编辑；上层沿用来的只读列出，让人知道右键多出来的那几条是哪来的
    const inherited = effectiveOf(key).filter(x => x.from);
    const ico = '<span class="qm-row-ico"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.6 6.2c0-.7.55-1.2 1.2-1.2h3.3l1.5 1.7h6.9c.7 0 1.2.55 1.2 1.2v7c0 .7-.55 1.2-1.2 1.2H3.8c-.7 0-1.2-.55-1.2-1.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></span>';

    let html = '';
    if (!own.length) {
      html += '<div class="qm-none"><b>这个文件夹还没有预设</b>'
        + '点下面的「添加预设文件夹」选一个常搬去的目标；要让它对下一层也生效，'
        + '把行尾的「含子文件夹」打开。</div>';
    } else {
      html += own.map(p => `
        <div class="qm-row">
          ${ico}
          <span class="qm-main">
            <span class="qm-name">${CM.esc(p.name)}</span>
            <span class="qm-path">${CM.esc(p.path || '')}</span>
          </span>
          <button class="qm-deep${p.deep ? ' is-on' : ''}" data-deep="${CM.esc(p.id)}"
                  aria-pressed="${p.deep ? 'true' : 'false'}" title="打开后，这个文件夹下面所有层级都能用它">
            含子文件夹
          </button>
          <button class="qm-del" data-del="${CM.esc(p.id)}">删除</button>
        </div>`).join('');
    }
    if (inherited.length) {
      html += '<div class="qm-sec">来自上层 · 含子文件夹</div>'
        + inherited.map(x => `
        <div class="qm-row is-inherit">
          ${ico}
          <span class="qm-main">
            <span class="qm-name">${CM.esc(x.p.name)}</span>
            <span class="qm-path">来自「${CM.esc(nameOfKey(x.from))}」</span>
          </span>
        </div>`).join('');
    }
    box.innerHTML = html;
  }

  /* ------------------------------------------------------------ 绑定 */
  const qBtn = $('#ct-quick');
  if (qBtn) qBtn.onclick = e => { e.stopPropagation(); quick ? exit() : enter(); };
  const eBtn = $('#ct-quick-edit');
  if (eBtn) eBtn.onclick = e => { e.stopPropagation(); openEditor(); };
  $('#qm-close').onclick = closeEditor;
  $('#qm-done').onclick = closeEditor;
  $('#qm-pop').onclick = e => { if (e.target === $('#qm-pop')) closeEditor(); };

  $('#qm-add').onclick = () => {
    CM.pickFolder({
      title: '选一个文件夹作为预设目标',
      onPick: (id, name, path) => {
        const key = CUR_KEY();
        const list = listOf(key).slice();
        if (list.some(p => p.id === id)) { CM.toast('「' + name + '」已经在预设里了'); return; }
        // deep 默认关：只属于这一层，要沿用给子层就在行尾打开「含子文件夹」
        list.push({ id: id, name: name, path: path, deep: false });
        setList(key, list);
        renderEditor();
        CM.toast('已添加预设：' + name);
      },
    });
  };

  // 「含子文件夹」：一条预设在本层 / 本层 + 所有子层之间切换。改完立刻落盘并重画。
  function toggleDeep(id) {
    const key = CUR_KEY();
    const list = listOf(key);
    const p = list.find(x => x.id === id);
    if (!p) return;
    p.deep = !p.deep;
    setList(key, list);
    renderEditor();
    CM.toast(p.deep ? ('「' + p.name + '」已沿用至子文件夹')
                    : ('「' + p.name + '」只在本层生效'));
  }

  $('#qm-list').addEventListener('click', e => {
    const deep = e.target.closest('[data-deep]');
    if (deep) { toggleDeep(deep.dataset.deep); return; }
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    const id = btn.dataset.del, key = CUR_KEY();
    const list = listOf(key);
    const p = list.find(x => x.id === id);
    setList(key, list.filter(x => x.id !== id));
    renderEditor();
    if (p) CM.toast('已删除预设：' + p.name);
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('#qm-pop').classList.contains('hidden')) { e.stopPropagation(); closeEditor(); }
  }, true);

  /* 右键接管：#shelf-wrap 的捕获阶段把 shelf.js 那条（#grid）掐掉，
     所以这一态下右键永远只出预设列表 —— 没有已读 / 背景 / 删除。
     放在捕获阶段而不是改 shelf.js 的内部判定：书架自己的右键逻辑一行不用动，
     退出快捷移动就自动回到原来那套。 */
  (function initCtx() {
    const wrap = $('#shelf-wrap');
    if (!wrap) return;
    wrap.addEventListener('contextmenu', e => {
      if (!quick) return;
      e.preventDefault();
      e.stopPropagation();
      // 回收站里的书只有「恢复」一条路，往预设里搬没有意义
      if (CM.TRASH) { if (CM.closeCoverCtx) CM.closeCoverCtx(); return; }
      const card = e.target.closest ? e.target.closest('.card') : null;
      if (!card) { if (CM.closeCoverCtx) CM.closeCoverCtx(); return; }
      const id = card.dataset.id;
      const menu = $('#ctx-menu');
      if (menu && !menu.classList.contains('hidden') && menuCardId === id) {
        CM.closeCoverCtx();          // 同一张再右击 = 收起（与书架原生的口径一致）
        return;
      }
      showMenu(e.clientX, e.clientY, id, card);
    }, true);
  })();

  /* 改名换轨：预设的「层 key」和「目标 id」都是节点 id，服务端下发 old→new 时一起迁。
     不迁的话，文件夹改个名，这一层的预设就全指向不存在的地方了。 */
  const remap = CM.remapIds;
  if (typeof remap === 'function') {
    CM.remapIds = function (map) {
      const n = remap.apply(this, arguments);
      if (!map || typeof map !== 'object') return n;
      const all = readAll();
      let touched = false;
      const next = {};
      Object.keys(all).forEach(k => {
        const nk = map[k] || k;
        if (nk !== k) touched = true;
        const list = (Array.isArray(all[k]) ? all[k] : []).map(p => {
          const nid = map[p.id] || p.id;
          if (nid === p.id) return p;
          touched = true;
          return Object.assign({}, p, { id: nid });
        });
        next[nk] = (next[nk] || []).concat(list);
      });
      if (touched) writeAll(next);
      return n;
    };
  }

  /* 对外（调试 / 自动化验证用）：状态、开关、某层的预设 */
  CM.quickMoveOn = () => quick;
  CM.quickMoveEnter = enter;
  CM.quickMoveExit = exit;
  CM.quickPresetsOf = key => listOf(key || CUR_KEY());
  CM.quickEdit = openEditor;
  paint();
})();
