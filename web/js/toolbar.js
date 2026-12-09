
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  const SORT_ITEMS = [
    ['name-asc',  '标题 (A-Z)'],
    ['name-desc', '标题 (Z-A)'],
    ['date-old',  '添加日期 (最新的在最后)'],
    ['date-new',  '添加日期 (最新的在前)'],
  ];
  const FILTER_ITEMS = [
    ['all',     '任意'],
    ['unread',  '尚未阅读'],
    ['reading', '正在阅读'],
    ['read',    '已阅读'],
  ];
  // 「刷新书架」只在主界面给；进了任何一层子目录就只剩「刷新此文件夹」。
  const MORE_ITEMS = [
    ['openfile',     '打开一个单独文件'],
    ['refresh-all',  '刷新书库'],
    ['reload-covers', '重载全部封面'],
    ['refresh-here', '刷新此文件夹'],
    ['reveal',       '在资源管理器中打开当前文件夹'],
    ['reset-bg',     '恢复默认背景'],
  ];
  const MENUS = {sort:SORT_ITEMS, filter:FILTER_ITEMS, more:MORE_ITEMS};

  const KEY_VIEW = 'comicmr-view';

  // 「收藏夹」按用户要求整块删除（「加入收藏夹」菜单项 + 这档筛选 + 本机那份 id 列表）：
  // 老存档里还留着这份列表，开机顺手清掉，不让它继续占着 / 被误读。
  // 「最近阅读」那档也随「正在阅读」合并下线（见阶段 128），顺手把那份时间戳一起清掉。
  try {
    localStorage.removeItem('comicmr-favorites');
    localStorage.removeItem('comicmr-recent');
  } catch (e) {}

  // 读写都走 core.js 的 CM.store（JSON + 失败回默认），这里只留短名字
  const load = (key, dft) => CM.store.get(key, dft);
  const save = CM.store.set;
  const labelOf = (items, v) => (items.find(x => x[0] === v) || items[0])[1];

  const savedView = load(KEY_VIEW, {});
  const state = {
    sort: SORT_ITEMS.some(x => x[0] === savedView.sort) ? savedView.sort : 'name-asc',
    filter: FILTER_ITEMS.some(x => x[0] === savedView.filter) ? savedView.filter : 'all',
    menu: null,
  };
  const persistView = () => save(KEY_VIEW, {sort:state.sort, filter:state.filter});
  // 老存档里可能是已经删掉的档位（例如「收藏夹」）：既然回落成了「任意」，
  // 顺手把存档纠正一次，免得每次启动都要再回落一遍。
  if (savedView.filter && savedView.filter !== state.filter) persistView();

  /* ------------------------------------------------------------ 指定排序（锁定顺序）
     用户口径（2026-12-01）：不想再靠把文件夹改名成「1A-收藏」「1B-完结」来顶到最前
     （前缀难看），要的是「多选几项 → 按右上角序号 1、2、3… 指定它们固定排在最前」，
     没指定的那些仍按当前排序规则（标题 A-Z 等）依次排在后面。

     存档按**所在文件夹**分开存：{ 父 id: [子 id, 子 id, …] }，本机 localStorage
     （键 comicmr-pins，和 comicmr-view 一样只是前端排序，不落盘到书库）。
     锁定项**无视排序档位**：锁在前、内部按锁定顺序，切「标题 Z-A」也不动它们。
     节点 id 因改名 / 移动而变时，旧的锁定项会自然失效（取不到就跳过，不会报错）。 */
  const KEY_PINS = 'comicmr-pins';

  const pinsAll = function () {
    const p = load(KEY_PINS, {});
    return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
  };
  const pinsOf = function (key) {
    const list = pinsAll()[key];
    return Array.isArray(list) ? list.filter(x => typeof x === 'string' && x) : [];
  };
  const pinsKey = () => CM.CUR || 'root';

  CM.pinsKey = pinsKey;
  CM.pinsOf = pinsOf;

  // 整层替换 / 清空（ids 为空 = 删掉这一层的锁定）；整本都清空了就把这个键也摘掉
  CM.setPins = function (key, ids) {
    const all = pinsAll();
    const list = (ids || []).filter((x, i, a) => typeof x === 'string' && x && a.indexOf(x) === i);
    if (list.length) all[key] = list;
    else delete all[key];
    if (Object.keys(all).length) save(KEY_PINS, all);
    else { try { localStorage.removeItem(KEY_PINS); } catch (e) {} }
  };

  // 这一层里某一张是否被锁定（右键菜单据此决定要不要出「取消排序锁定」）
  CM.isPinned = id => pinsOf(pinsKey()).indexOf(id) >= 0;

  CM.unpin = function (id) {
    const key = pinsKey();
    CM.setPins(key, pinsOf(key).filter(x => x !== id));
  };

  /* 把当前选择集写成本层**唯一**的锁定列表（阶段 135 口径：直接替换旧的，
     不做追加 —— 用户口径「无论何种选择和排序，都一律按照最新的来」）。
     ids 为空 = 清除这一层的锁定（界面入口见 pins.js：pin-mode 中实时调用，
     取消到一张不剩时自然清空本层锁定）。 */
  CM.pinSelected = function (ids) {
    const key = pinsKey();
    const sel = (ids || []).filter(x => typeof x === 'string' && x);
    CM.setPins(key, sel);
    return sel;
  };

  /* ------------------------------------------------- 改名识别后的 id 换轨（阶段 152）
     节点 id 是路径的 md5，文件夹 / 文件改名后 id 全变。服务端已经按 mtime + 结构把
     「改名前后」认成同一实体、把 progress / covers 迁到新 id，并把 old → new 的映射
     随 /api/tree 下发（store_rename）；这里负责把**本机**还存着旧 id 的几处理一遍：
       · 「指定排序」comicmr-pins：层 key 与列表项都是节点 id
       · 「设为背景」CM.S.shelfBg
       · 「移动到」记住的上次目标 cm.move.lastTarget
       · 内存里的当前层 / 阅读路径 / 搜索定位
     映射永远是 old → new、且只在客户端存着旧 id 时才命中，所以重复调用是幂等的。 */
  CM.remapIds = function (map) {
    if (!map || typeof map !== 'object') return 0;
    const one = id => (typeof id === 'string' && map[id]) || id;
    let n = 0;

    const all = pinsAll();
    const next = {};
    let touched = false;
    Object.keys(all).forEach(k => {
      const nk = one(k);
      const list = Array.isArray(all[k]) ? all[k] : [];
      const arr = list.map(id => { const v = one(id); if (v !== id) touched = true; return v; });
      if (nk !== k) touched = true;
      next[nk] = arr;
    });
    if (touched) { save(KEY_PINS, next); n++; }

    if (CM.S && CM.S.shelfBg) {
      const v = one(CM.S.shelfBg);
      if (v !== CM.S.shelfBg) { CM.S.shelfBg = v; CM.save(); n++; }
    }

    const last = CM.store.get('cm.move.lastTarget', null);
    if (last && last.id) {
      const v = one(last.id);
      if (v !== last.id) { last.id = v; CM.store.set('cm.move.lastTarget', last); n++; }
    }

    if (CM.CUR) CM.CUR = one(CM.CUR);
    if (CM.READ_CUR) CM.READ_CUR = one(CM.READ_CUR);
    if (Array.isArray(CM.READ_PATH)) CM.READ_PATH = CM.READ_PATH.map(one);
    if (CM.HIT) CM.HIT = one(CM.HIT);
    return n;
  };

  /* ------------------------------------------------------------ 视图规则
     由 shelf.js 的 CM.render() 调用：先筛选，再排序，再返回 id 列表。
     搜索结果只排序不筛选，避免「搜得到却因筛选条件看不见」。 */

  /* 一个节点的阅读进度统计（用户口径，2026-11-30 阶段 128 明确）：
       total   = 这棵子树里真正有页面的书有几本（文件夹卡按整棵子树算）
       started = 动过手的（进度 > 0，即读过至少一页）
       done    = 读到最后一页的（进度 100%）
     单本卡片就是它自己那一本。为了筛选一屏卡时不重复走子树，调用方可传一个 Map 当缓存。 */
  function progStats(n, cache) {
    if (!n) return {total: 0, started: 0, done: 0};
    if (cache && cache.has(n.id)) return cache.get(n.id);
    let total = 0, started = 0, done = 0;
    (function walk(x) {
      if (!x) return;
      if (x.hasPages) {
        total++;
        const pages = Math.max(1, x.pageCount || 0);
        const pr = CM.progressOf(x.id);
        if (pr > 0) started++;
        if (pr > 0 && pr >= pages - 1) done++;
        return;
      }
      (x.children || []).forEach(k => walk((CM.TREE.nodes || {})[k]));
    })(n);
    const out = {total, started, done};
    if (cache) cache.set(n.id, out);
    return out;
  }

  /* 四档筛选的确切含义：
       任意     = 全部
       尚未阅读 = 一点进度都没有（整棵子树里没有任何一本动过）
       正在阅读 = 有进度、但还有没读完的（「最近阅读」+「当前阅读」合并成这一档）
       已阅读   = 进度全是 100%（整棵子树里每一本都读到了最后一页）
     文件夹卡按它下面所有书一起算：子文件夹里只要还有没读完的，这张卡就算「正在阅读」；
     整个文件夹都读完了才算「已阅读」。没有任何书的卡（空文件夹）永远算「尚未阅读」。 */
  function matchFilter(n, key, cache) {
    if (!n || key === 'all') return true;
    const st = progStats(n, cache);
    switch (key) {
      case 'unread':  return st.started === 0;
      case 'reading': return st.started > 0 && st.done < st.total;
      case 'read':    return st.total > 0 && st.done === st.total;
      default:        return true;
    }
  }

  // 比名字：跟界面标题同一套口径（拼音序、数字按数值比、同值回落目录树原顺序）
  const cmpName = (a, b) => String((a || {}).name || '')
    .localeCompare(String((b || {}).name || ''), 'zh-Hans-CN',
                   {numeric:true, sensitivity:'base'});

  /* 只排序、不筛选的版本：给「重载封面」算「当前这一页的第一张卡」用。
     applyView 还带筛选（尚未阅读 / 正在阅读…），封面不该因为筛选条件不同而跳来跳去，
     所以这里单开一个出口，排序规则与 applyView 完全共用下面这一段比较逻辑。
     第二个参数 pinKey = 按哪一层的「指定排序」套锁定：
       undefined → 当前所在这一层（applyView 走这条）；
       具体 id  → 那一层（封面口径按文件夹逐层算，shelf.js 的 coverOrderFor 传的就是它）；
       ''       → 不套锁定（搜索结果是跨全库的临时列表，套某一层的顺序没意义）。 */
  function sortIds(ids, pinKey) {
    const nodes = CM.TREE.nodes;
    const key = pinKey === undefined ? pinsKey() : pinKey;
    const pins = key ? pinsOf(key) : [];
    const left = new Set(ids);
    const head = [];
    // 锁定的排最前，内部顺序 = 当初指定的顺序，不看排序档位
    for (const id of pins) {
      if (left.has(id)) { head.push(id); left.delete(id); }
    }
    const tail = ids.filter(id => left.has(id)).map((id, i) => ({id, n:nodes[id], i}))
      .sort((x, y) => {
        let d = 0;
        if (state.sort === 'name-asc')       d = cmpName(x.n, y.n);
        else if (state.sort === 'name-desc') d = -cmpName(x.n, y.n);
        else if (state.sort === 'date-old')  d = (Number((x.n || {}).added) || 0) - (Number((y.n || {}).added) || 0);
        else if (state.sort === 'date-new')  d = (Number((y.n || {}).added) || 0) - (Number((x.n || {}).added) || 0);
        return d || x.i - y.i;                      // 同值时保持目录树原顺序
      }).map(o => o.id);
    return head.length ? head.concat(tail) : tail;
  }

  CM.applyView = function (ids) {
    const nodes = CM.TREE.nodes;
    // 搜索中（CM.SEARCH）整组不筛；定位态（CM.HIT）**照常按当前条件筛** —— 用户口径：
    // 不强行把定位那本留在结果里，它本来不该出现就不出现，那一页整片保持黑滤镜
    // （压暗层由 shelf.js 的 render 依据 CM.HIT 继续挂着，不会因为「卡不见了」就撤掉）。
    const cache = new Map();            // 一屏卡共用一棵子树的统计，避免重复遍历
    if (CM.SEARCH) return sortIds(ids.slice(), '');
    return sortIds(ids.filter(id => matchFilter(nodes[id], state.filter, cache)), pinsKey());
  };

  // 当前排序下的子项顺序（不筛）：封面右键「重载封面」拿它当「这一层第一张卡」
  CM.viewOrder = sortIds;

  /* ------------------------------------------------------------ 菜单 */
  function syncLabels() {
    $('#ct-sort-text').textContent = labelOf(SORT_ITEMS, state.sort);
    $('#ct-filter-text').textContent = labelOf(FILTER_ITEMS, state.filter);
  }

  function currentOf(kind) {
    if (kind === 'sort') return state.sort;
    if (kind === 'filter') return state.filter;
    return null;
  }
  // 当前是否停在主界面（书架根层）：根节点没有 parent 就是。
  // 「当前阅读」列表不是主界面（它跨全库），⋯ 菜单按子层口径给。
  CM.atShelfHome = function () {
    if (CM.SEARCH || CM.READING) return false;
    const n = CM.TREE && CM.TREE.nodes[CM.CUR];
    return !n || !n.parent;
  };
  // 「更多」菜单按当前层级动态生成：主界面给「刷新书架」「重载全部封面」，
  // 子层只给「刷新此文件夹」—— 整库动作（重新扫描 / 重载全库封面）不该在子层出现。
  function itemsOf(kind) {
    if (kind !== 'more') return MENUS[kind];
    const home = CM.atShelfHome();
    return MORE_ITEMS.filter(([v]) =>
      (v === 'refresh-all' || v === 'reload-covers') ? home : (v === 'refresh-here' ? !home : true));
  }
  function closeMenu() {
    state.menu = null;
    $('#ct-menu').classList.add('hidden');
    $$('.ct-btn').forEach(b => b.classList.remove('is-open'));
  }
  function openMenu(kind, btn) {
    if (state.menu === kind) { closeMenu(); return; }
    const menu = $('#ct-menu'), cur = currentOf(kind), items = itemsOf(kind);
    state.menu = kind;
    // 「恢复默认背景」只有设过自定义背景时才可点，否则置灰（照样占一行，位置不跳）
    const hasBg = !!(CM.S && CM.S.shelfBg);
    menu.innerHTML = items.map(([v, text]) =>
      `<button class="ct-menu-item${v === cur ? ' is-current' : ''}`
      + `${v === 'reset-bg' && !hasBg ? ' is-disabled' : ''}" `
      + `data-v="${CM.esc(v)}" role="menuitem">${CM.esc(text)}</button>`).join('');
    // 先显示才能量到真实宽度；位置一律由按钮决定，不复用上一次的 left/right。
    menu.style.left = '';
    menu.style.right = '';
    menu.style.minWidth = '';
    menu.classList.remove('hidden');
    // 下拉不许比触发它的按钮还窄（用户口径：比按钮窄显得很怪）。
    // 宽度仍是 max-content，按钮更宽时才被这个下限撑齐；「更多」那颗只有图标，
    // 菜单本来就更宽，这一行对它没有影响。
    const btnRect0 = btn.getBoundingClientRect();
    menu.style.minWidth = Math.round(btnRect0.width) + 'px';
    // 位置一律以菜单自己的 offsetParent 为基准（它才是 left/right 的参照盒子；
    // #content-bar 与它可能差一个左栏宽度），不复用上一次的 left/right。
    const box = menu.offsetParent || $('#content-bar');
    const boxRect = box.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    if (kind === 'more') {
      // 最右边这一组：菜单右边界贴齐窗口右边缘（横栏右侧 padding 为 0）。
      menu.style.left = 'auto';
      menu.style.right = '0px';
    } else {
      // 左边两组：以按钮水平中心居中展开；放不下时贴到视口内，尽力保持居中。
      menu.style.right = 'auto';
      const w = menu.offsetWidth;
      const center = r.left + r.width / 2 - boxRect.left;
      const maxLeft = Math.max(8, Math.round(boxRect.width - w - 8));
      menu.style.left = Math.max(8, Math.min(Math.round(center - w / 2), maxLeft)) + 'px';
    }
    $$('.ct-btn').forEach(b => b.classList.toggle('is-open', b === btn));
    $$('#ct-menu .ct-menu-item').forEach(it => {
      if (it.classList.contains('is-disabled')) return;
      it.onclick = e => {
        e.stopPropagation();
        const v = it.dataset.v;
        closeMenu();
        act(kind, v);
      };
    });
  }

  /* ------------------------------------------------------------ 菜单动作 */
  function act(kind, v) {
    if (kind === 'sort' || kind === 'filter') {
      state[kind] = v; persistView(); syncLabels();
      if (CM.TREE) CM.render();
      return;
    }
    if (v === 'openfile')     { openSingleFile(); return; }
    if (v === 'refresh-all')  { rescan(true); return; }
    if (v === 'reload-covers') { if (CM.reloadAllCovers) CM.reloadAllCovers(); return; }
    if (v === 'refresh-here') { rescan(false); return; }
    if (v === 'reveal')       { revealFolder(); return; }
    if (v === 'reset-bg')     { resetBackdrop(); return; }
  }

  // 「恢复默认背景」：清掉手动指定那张，回到「当前层第一张封面」的自动虚化背景
  function resetBackdrop() {
    if (!(CM.S && CM.S.shelfBg)) return;
    if (CM.resetShelfBackdrop) CM.resetShelfBackdrop();
    CM.toast('已恢复默认背景');
  }

  async function rescan(backToRoot) {
    // 刷新全程不弹任何文字提示（开始、完成都不弹），只靠左栏书架图标下的点阵动画表达
    // 整个「扫描 + 重拉目录树」都算刷新中：点阵要盖住服务端重建索引那几秒，
    // 所以这里包一层 withBusy（里面的 CM.load 自己有计数，叠在一起也不会提前收）
    await CM.withBusy(async () => {
      await CM.post('/api/rescan');
      if (backToRoot) { CM.CUR = 'root'; CM.clearSearch(); }
      await CM.load();
    }, true);   // 用户主动刷新：点阵从头重新放一整段，哪怕上一段还在播
  }

  async function revealFolder() {
    const r = await CM.post('/api/reveal', { node: CM.CUR });
    CM.toast(r.ok ? '已在资源管理器中打开当前文件夹' : ('无法打开：' + (r.msg || '路径不存在')));
  }

  /* 打开一个单独文件：图片用浏览器直接解码展示（不走 WIC，WebP 也不会崩）；
     EPUB 需要由后端建页索引，走左侧「资源库」加入书架后阅读。 */
  function openSingleFile() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.jpg,.jpeg,.png,.webp,.gif,.bmp,.avif,.epub';
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      if (/\.epub$/i.test(f.name)) {
        CM.toast('EPUB 请先用「资源库」加入书库后阅读');
        return;
      }
      let v = $('#single-file-view');
      if (!v) {
        v = document.createElement('div');
        v.id = 'single-file-view';
        v.className = 'single-file-view hidden';
        v.innerHTML = '<button class="single-file-close" aria-label="关闭">✕</button><img alt="">';
        document.body.appendChild(v);
        v.querySelector('.single-file-close').onclick = () => {
          v.classList.add('hidden');
          v.querySelector('img').removeAttribute('src');
        };
      }
      if (v.dataset.url) URL.revokeObjectURL(v.dataset.url);
      const url = URL.createObjectURL(f);
      v.dataset.url = url;
      v.querySelector('img').src = url;
      v.classList.remove('hidden');
      CM.toast('已打开：' + f.name);
    };
    inp.click();
  }

  /* ------------------------------------------------------------ 初始化 */
  CM.initToolbar = function () {
    syncLabels();
    $('#ct-sort').onclick   = e => { e.stopPropagation(); openMenu('sort', $('#ct-sort')); };
    $('#ct-filter').onclick = e => { e.stopPropagation(); openMenu('filter', $('#ct-filter')); };
    $('#ct-more').onclick   = e => { e.stopPropagation(); openMenu('more', $('#ct-more')); };
    document.addEventListener('click', e => {
      if (!state.menu) return;
      const btn = e.target.closest('.ct-btn');
      // 排序 / 筛选 / 更多本身负责开合菜单；其它顶栏按钮（全屏、多选、移动等）
      // 被点到时先把已经展开的下拉收掉，否则会一直挂在页面上。
      if (btn) {
        if (btn.id === 'ct-sort' || btn.id === 'ct-filter' || btn.id === 'ct-more') return;
        closeMenu();
        return;
      }
      if (!e.target.closest('#ct-menu')) closeMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && state.menu) { closeMenu(); e.stopPropagation(); }
    }, true);
  };
})();
