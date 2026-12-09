/* shelf.js —— 书架浏览：封面网格、逐级进入、重新扫描。
   面包屑 / 统计 / 搜索那一行薄工具条已删除，顶栏下面直接是卡片网格。 */
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  // 拉目录树：这是全场唯一的「重读书库」入口（首屏、刷新、退出阅读器、库根增删后都走它），
  // 所以把「刷新中」点阵挂在这里 —— 左栏书架首页图标下方那排点由 CM.withBusy 驱动。
  CM.load = async function () {
    return CM.withBusy(async () => {
      CM.TREE = await CM.api('/api/tree');
      // 改名识别：服务端已把 progress / covers 迁到新 id，本机 localStorage 里
      // 还存着旧 id 的「指定排序 / 背景 / 移动目标」在这里一起换轨（幂等，重复拉树无害）
      if (CM.TREE.remap && CM.remapIds) CM.remapIds(CM.TREE.remap);
      if (!CM.TREE.nodes[CM.CUR]) CM.CUR = 'root';
      CM.render();
    });
  };

  // 卡片 DOM：透明容器 / 封面图片 / 直接落在大背景上的标题 / 只悬停可见的灰框。
  // 不铺虚化封面底、不加卡片底板，保证与页面大背景完全一致（见 card.css）。
  // 悬停没有任何位移或缩放动效；长按四角倾斜与拖拽拦截由 tilt.js 独立负责。
  // 封面底边的进度条：
  //   单本 → 已读页 / 总页（page + 1）/ pageCount；
  //   多本文件夹 → 内含「读完」的本数 / 内含总本数，读完 = 已读页已经到最后一页。
  // 只统计真正有页面的书（hasPages）；再深的子目录也递归进去，标签/图片文件不算。
  CM.readStats = function (n) {
    let total = 0, read = 0;
    (function walk(node) {
      if (!node) return;
      if (node.hasPages) {
        total++;
        const pages = Math.max(1, node.pageCount || 0);
        if (CM.progressOf(node.id) >= pages - 1) read++;
        return;
      }
      (node.children || []).forEach(k => walk(CM.TREE.nodes[k]));
    })(n);
    return {total:total, read:read};
  };

  // 卡片的数据源：正常是目录树节点；「回收站」视图里是伪节点（`CM.TRASH_MAP`，
  // 文件已经搬离目录树、节点也不存在了，只有名字 / 页数 / 封面 URL）。
  CM.nodeOf = function (id) {
    return CM.TREE.nodes[id] || (CM.TRASH_MAP && CM.TRASH_MAP[id]) || null;
  };

  // 回收站卡片右上角封条上的字：「距离自动清理还剩多少时间」，只精确到天和小时。
  //   还剩几天就「剩N天M小时」（整点就只写 N天）；一天以内「剩M小时」；不到一小时「剩不到1小时」；已到期「即将清理」。
  CM.trashLeft = function (at, keep) {
    const end = (Number(at) || 0) + (Number(keep) || 7) * 86400;
    const sec = Math.max(0, Math.floor(end - Date.now() / 1000));
    if (sec <= 0) return '即将清理';
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
    if (d > 0) return h ? '剩' + d + '天' + h + '小时' : '剩' + d + '天';
    if (h > 0) return '剩' + h + '小时';
    return '剩不到1小时';
  };
  CM.cardHtml = function (id) {    const n = CM.nodeOf ? CM.nodeOf(id) : CM.TREE.nodes[id];
    if (!n) return '';
    const pr = CM.progressOf(id);
    // 「当前阅读」里的文件夹卡：进度条与小字只按里面**在读的那几本**算（索引见 CM.readBuild），
    // 否则一张文件夹卡会写着整个文件夹的总本数 / 读完比例，跟这一页的意思对不上。
    // 这一页里搜索也一样（搜索结果只留在读的那些，口径必须跟列表一致）。
    const ip = (CM.READING && READ_IDX && !n.hasPages) ? READ_IDX : null;
    let pct = 0;
    if (n.hasPages) {
      pct = (pr > 0) ? Math.min(100, Math.round((pr + 1) / Math.max(1, n.pageCount) * 100)) : 0;
    } else if (ip) {
      const tt = ip.total.get(id) || 0;
      pct = tt ? Math.min(100, Math.round((ip.page.get(id) || 0) / tt * 100)) : 0;
    } else {
      const st = CM.readStats(n);
      pct = st.total ? Math.round(st.read / st.total * 100) : 0;
    }
    // 回收站的伪节点自己带 thumb（走 /api/trash/cover，按批次 + 条目取文件），
    // 正常节点仍一律走 CM.thumbUrl（带版本号 + 文件夹层的 nonce）。
    const src = n.thumb ? n.thumb
      : (n.cover ? CM.thumbUrl(n.cover, 260, 390, n.nonce) : '');
    const media = src
      ? `<div class="cover-lift"><img class="cover-fg" loading="lazy" draggable="false" src="${src}" alt=""></div>`
      : `<div class="cover-lift"><div class="ph">▧</div></div>`;
    // 悬停提示：文件夹用递归总本数（bookCount，与卡片小字同一口径），单本用页数
    // 「当前阅读」里的文件夹改用「N 本在读」，和卡片小字同一口径
    const ipn = ip ? (ip.n.get(id) || 0) : 0;
    const tip = ipn ? `${ipn} 本在读`
      : ((Number(n.bookCount) > 0) ? `${n.bookCount} 本`
      : (n.childCount ? `${n.childCount} 项` : (n.hasPages ? `${n.pageCount} 页` : '')));
    // 标题统一走 CM.dispName：「智能重命名」开=清洗后的名称，关=磁盘原名
    const title = CM.dispName(n);
    // 标题下一行的灰色小字（未读 / 页数 / 册数）：文案由 title.js 独立负责。
    // .card-text 是固定高度的文字区：小字紧跟标题的实际行数自然排列，
    // 但整块高度不变，所以灰框高度与网格行高始终固定。
    // 回收站的卡不写这一行（用户：回收站封面下方的「未读」全部删掉，不需要这个状态）——
    // 那里的书都是被删掉的一册，「未读」既不是它的真实状态、也没有任何可做的事；
    // 空的 .meta 仍留着，卡片高度 / 灰框 / 网格行高与书架完全一致。
    const meta = n.trash ? ''
      : (ipn ? `${ipn} 本在读` : (CM.metaText ? CM.metaText(n, pr) : ''));
    // 含多本的文件夹在封面顶部多出一摞纯色书脊；判定与 HTML 由 stack.js 独立负责。
    // 把书堆高度写到 .card 上，灰框才能准确地把书脊一起等距包住。
    const stack = CM.stackMarkup ? CM.stackMarkup(n) : {html:'', stacked:false};
    const marked = stack.stacked ? ' has-stack' : '';
    // 选择模式已删除，卡片不再有勾选态（那一组按钮和 .is-selected 一起清掉了）。
    const cardVars = stack.stacked ? ` style="--stack-h:${stack.h}px"` : '';
    // 回收站的卡：封条上的「还剩多久」已经写了清理倒计时，title 里不再重复那句「N 天后自动清理」。
    // 回收站的卡：封面上角一块黑色楔形，写「距离自动清理还剩多少时间」（只到天 / 小时）；
    // data-at / data-keep 留给页面停着时的每分钟校正（见下面的 setInterval）。
    const age = (n.trash && n.at)
      ? `<span class="cover-age" data-at="${Number(n.at) || 0}" data-keep="${Number(n.keepDays) || 3}"><span class="cover-age-t">${CM.esc(CM.trashLeft(n.at, n.keepDays))}</span></span>`
      : '';
    return `<div class="card${marked}"${cardVars} data-id="${CM.esc(id)}" tabindex="0" role="button" `
         + `title="${CM.esc(title)}${tip ? ' · ' + tip : ''}">`
      + `<div class="card-plate${marked}"><div class="cover-box">${stack.html}`
      + `<div class="cover">${media}${age}`
      + `<span class="cover-spine"></span>`
      + `${pct ? `<span class="bar" style="width:${pct}%"></span>` : ''}</div></div>`
      + `<div class="card-text"><div class="name">${CM.esc(title)}</div>`
      + `<div class="meta">${CM.esc(meta)}</div></div></div>`
      + `<span class="card-outline" aria-hidden="true"></span></div>`;
  };

  /* ------------------------------------------------------- 「当前阅读」的在读树
     这一页只收「已经开始读（进度 > 0）且还没读完（进度 < 最后一页）」的书，
     但**不平铺成一册册**，而是收拢到「最小文件夹层级」：
       · 一个文件夹里只有一支还带进度 → 这一层不露脸，顺着这一支继续往下收；
       · 收到底是一本单本 → 就直接显示那一本（「最小文件夹层级**或单本**」）；
       · 一支分成两支以上（几本在读、或几个子文件夹里都有在读的）→ 这一层文件夹自己露出来，
         点进去只看它里面还在读的那几支，未读的和已经读完的一律不出现。
     例：`1A-下载 / 碧蓝航线 / 第2、3、4 本` 三本读到一半 →
         顶层只显示一张「碧蓝航线」，点进去是第 2、3、4 本；
         而不是把三本平铺到全库列表里（旧口径就是这么做的，见本文件下方的沿革）。
     文件夹卡片的小字与底边进度条也按**在读的那几本**算（「3 本在读」），
     不是整个文件夹的总本数 —— 否则一张文件夹卡写着「380 本漫画」就答错题了。

     实现：一次 DFS 给每个节点算出子树里「在读本数 / 最近一次读的时间 / 在读那几本
     已读页数合计 / 总页数合计」，写进一份临时索引 READ_IDX（只在这次重画里用，
     两千多个节点走一遍的开销可以忽略，所以不做缓存、也不会被原地改动的进度骗到）。 */
  let READ_IDX = null;

  function readShow(id, idx) {
    // 这个节点在「当前阅读」里该拿什么露面：单本 → 自己；文件夹 → 自己，或沿单链继续往下收
    const n = CM.TREE.nodes[id];
    if (!n) return null;
    if (n.hasPages) return (idx.n.get(id) || 0) > 0 ? id : null;
    const keep = (n.children || []).filter(k => (idx.n.get(k) || 0) > 0);
    if (!keep.length) return null;           // 子树里没有在读的
    if (keep.length >= 2) return id;         // 分成两支以上 → 这一层文件夹自己露面
    return readShow(keep[0], idx);           // 只有一支 → 顺着这一支往下收
  }

  CM.readBuild = function () {
    const nodes = (CM.TREE && CM.TREE.nodes) || {};
    const prog = (CM.TREE && CM.TREE.progress) || {};
    const idx = {n: new Map(), at: new Map(), page: new Map(), total: new Map()};
    (function walk(id) {
      const n = nodes[id];
      if (!n) return;
      if (n.hasPages) {
        const pages = Math.max(1, n.pageCount || 1);
        const pr = CM.progressOf(id);
        if (pr > 0 && pr < pages - 1) {      // 读了一点、还没翻到最后一页 = 在读
          idx.n.set(id, 1);
          idx.at.set(id, Number((prog[id] || {}).at) || 0);
          idx.page.set(id, Math.min(pages, pr + 1));
          idx.total.set(id, pages);
        }
        return;
      }
      let cnt = 0, at = 0, pg = 0, tt = 0;
      (n.children || []).forEach(k => {
        walk(k);
        cnt += idx.n.get(k) || 0;
        at = Math.max(at, idx.at.get(k) || 0);
        pg += idx.page.get(k) || 0;
        tt += idx.total.get(k) || 0;
      });
      if (cnt) {
        idx.n.set(id, cnt); idx.at.set(id, at);
        idx.page.set(id, pg); idx.total.set(id, tt);
      }
    })('root');
    READ_IDX = idx;
    return idx;
  };

  // 当前这一层要铺哪些卡片（curId 是「当前阅读」里已经进到的那一层，顶层就是 'root'）
  CM.readEntries = function (curId) {
    const idx = READ_IDX || CM.readBuild();
    const nodes = CM.TREE.nodes;
    const cur = nodes[curId] || nodes['root'];
    if (!cur) return [];
    const ids = [];
    (cur.children || []).forEach(k => {
      if (!(idx.n.get(k) || 0)) return;
      const show = readShow(k, idx);
      if (show && ids.indexOf(show) < 0) ids.push(show);
    });
    // 最近读过的排前面；时间相同（或老数据没有 at）就保持目录树原来的顺序
    return ids.sort((a, b) => (idx.at.get(b) || 0) - (idx.at.get(a) || 0));
  };

  // 「当前阅读」里点进一个文件夹：只在这一页里往下走一层，不动 CM.CUR
  // （退出这一页时还要回到进来之前停着的那一层）
  CM.readEnter = function (id) {
    if (FX.busy) return;
    const path = (CM.READ_PATH || []).concat([CM.READ_CUR || 'root']);
    CM.navFx('in', () => {
      CM.READ_PATH = path;
      CM.READ_CUR = id;
      CM.clearSearch();
      CM.render();
    });
  };

  // 「当前阅读」视图：和「书库首页」一样占主区域，用同一套卡片网格，只是换数据源。
  // 结构照搬 CM.goHome：从整页视图（资源库 / 设置）进来时先把那一页收掉，
  // 再让主区域整块上移出现（同一套 viewFx 缓动），最后才换数据重画。
  CM.openReading = function () {
    if (!CM.TREE || FX.busy) return;
    if (CM.reading && CM.reading()) CM.closeRead();
    if (CM.clearSelect) CM.clearSelect();
    // 进「当前阅读」前记下书架停在哪；返回时由 navFx('back') 取回。
    if (CM.scrollSave) CM.scrollSave();
    const wasRoots = CM.VIEW === 'roots';
    const wasSettings = CM.VIEW === 'settings';
    if (wasRoots && CM.openBrowse) CM.openBrowse(false);
    if (wasSettings && CM.closeSetMenu) CM.closeSetMenu(true);
    CM.VIEW = 'shelf';
    CM.viewFx('in', () => {
      if (wasRoots) $('#roots-page').classList.add('hidden');
      if (wasSettings) $('#settings-page').classList.add('hidden');
      $('#shelf-wrap').classList.remove('hidden');
      $('#cover-tools').classList.remove('hidden');
      CM.READING = true;
      CM.READ_PATH = [];          // 从首页进这一页永远从最顶层开始
      CM.READ_CUR = 'root';
      CM.TRASH = false;
      CM.TRASH_MAP = {};
      CM.TRASH_IDS = [];
      CM.clearSearch();
      CM.render();
      CM.scrollTopAll();
      if (CM.railActive) CM.railActive('btn-reading');
    });
  };

  // 「回收站」视图：同一套卡片网格、同一套排版，只是数据源换成「所有未恢复批次里
  // 每一本被删的单本」—— 平铺，没有文件夹结构（后端 /api/trash/books 已经摊平）。
  // 文件已经搬离库根，节点 id 全没了，所以这里造一批伪节点（`CM.TRASH_MAP`）：
  // 封面走 /api/trash/cover（按「批次 + 条目」取），卡片其它行为与普通视图一致。
  CM.loadTrash = async function () {
    const d = await CM.api('/api/trash/books');
    const map = {}, ids = [];
    (d.books || []).forEach(b => {
      const id = 'trash:' + b.key;
      ids.push(id);
      map[id] = {
        id, name: b.name, kind: b.kind || 'album', trash: true,
        children: [], hasPages: true, pageCount: b.pageCount || 0,
        added: b.added || 0, daysLeft: b.daysLeft, cover: null, parent: null,
        // 删除时间 + 保留天数（后端 /api/trash/books 的 at / keepDays）：封条写「还剩多久自动清理」。
        at: b.at || 0, keepDays: b.keepDays || 3,
        op: b.op, bkey: b.key.split(':').slice(1).join(':'),
        thumb: b.hasCover
          ? '/api/trash/cover?op=' + encodeURIComponent(b.op)
            + '&key=' + encodeURIComponent(b.key.split(':').slice(1).join(':'))
            + '&w=260&h=390'
          : '',
      };
    });
    CM.TRASH_MAP = map;
    CM.TRASH_IDS = ids;
    return ids.length;
  };

  // 进入回收站：无论里面有没有东西都能进（空的时候就是一张空态）。
  CM.openTrash = function () {
    if (!CM.TREE || FX.busy) return;
    if (CM.reading && CM.reading()) CM.closeRead();
    if (CM.clearSelect) CM.clearSelect();
    // 进回收站前记下书架停在哪；返回时由 navFx('back') 取回。
    if (CM.scrollSave) CM.scrollSave();
    const wasRoots = CM.VIEW === 'roots';
    const wasSettings = CM.VIEW === 'settings';
    if (wasRoots && CM.openBrowse) CM.openBrowse(false);
    if (wasSettings && CM.closeSetMenu) CM.closeSetMenu(true);
    CM.VIEW = 'shelf';
    CM.loadTrash().then(() => {
      CM.viewFx('in', () => {
        if (wasRoots) $('#roots-page').classList.add('hidden');
        if (wasSettings) $('#settings-page').classList.add('hidden');
        $('#shelf-wrap').classList.remove('hidden');
        // 回收站页也有顶栏（多选入口就在这一条上）：排序 / 筛选按内容关掉，
        // 见 render() 里的 is-trash 与 toolbar.css 的规则。
        $('#cover-tools').classList.remove('hidden');
        CM.READING = false;
        CM.READ_CUR = 'root';
        CM.READ_PATH = [];
        CM.TRASH = true;
        CM.clearSearch();
        CM.render();
        CM.scrollTopAll();
        if (CM.railActive) CM.railActive('btn-bin');
      });
    }).catch(() => {
      CM.toast('回收站暂时读不到');
      if (CM.railActive) CM.railActive('btn-home');
    });
  };

  // 搜索不再是独立视图：框常驻在顶栏正中，输入即过滤全库（见 initShelf 里的 #q 绑定再往下）。

  // 某个节点下面（**不含它自己**）所有子孙的 id：文件夹与单本一视同仁，只往下走文件夹。
  // 顶栏搜索按这个范围过滤 —— 只搜「当前这一层 + 它下面所有子文件夹」，不再全库捞。
  CM.subtreeIds = function (rootId) {
    const nodes = (CM.TREE && CM.TREE.nodes) || {};
    const root = nodes[rootId] || nodes['root'];
    const out = [];
    (function walk(n) {
      (n.children || []).forEach(k => {
        const c = nodes[k];
        if (!c) return;
        out.push(k);
        if (!c.hasPages) walk(c);
      });
    })(root || {});
    return out;
  };

  /* ------------------------------------- 搜索结果的「定位」：不直接开读，先进它所在的那一层
     用户要求：点一条搜索结果时，如果是单本可阅读的，不要立刻进阅读器 —— 先跳进「包含它
     的最深那层文件夹」（比如这本科普漫画套在三级文件夹里，就落到第三级），那一层的内容与
     顺序原样不动，只是把这张卡单独留在滤镜外、周围其它卡套上多选那层 50% 黑的压暗层，
     再把滚动位置挪到这张卡居中，让人先在上下文里看一眼。
     状态只有 CM.HIT 一个 id；压暗层直接复用 #select-veil（靠 body.hit-focus 点亮，见 layout.css）。 */

  CM.clearHit = function () {
    if (!CM.HIT) return;
    CM.HIT = null;
    document.body.classList.remove('hit-focus');
    $$('#grid .card.is-hit-focus').forEach(c => c.classList.remove('is-hit-focus'));
  };

  // 这本书是不是在这棵子树里（「当前阅读」里挑「该往哪一支下去」用）
  function subtreeHas(rootId, bookId) {
    const nodes = (CM.TREE && CM.TREE.nodes) || {};
    if (rootId === bookId) return true;
    let hit = false;
    (function walk(id) {
      const n = nodes[id];
      if (!n || hit) return;
      (n.children || []).forEach(k => {
        if (hit) return;
        if (k === bookId) { hit = true; return; }
        walk(k);
      });
    })(rootId);
    return hit;
  }

  /* 「当前阅读」这一页只铺「在读」的内容，而且单链是被收起来的，所以「它所在的那一层」
     得自己算：从眼下这层往下，逐层问 readEntries「这本书在这层露面了吗」，没有就挑
     「子树里含这本书」的那一支下去。返回依次落脚的层（最后一个就是能看见它的那层）。 */
  function readLevelsTo(bookId) {
    const nodes = CM.TREE.nodes;
    let cur = CM.READ_CUR || 'root';
    const levels = [cur];
    for (let guard = 0; guard < 24; guard++) {
      const ents = CM.readEntries(cur);
      if (ents.indexOf(bookId) >= 0) return levels;
      const next = ents.find(x => nodes[x] && !nodes[x].hasPages && subtreeHas(x, bookId));
      if (!next) return null;
      levels.push(next);
      cur = next;
    }
    return null;
  }

  // 把某张卡滚到内容区中部（内容不满一屏时只能贴顶，「尽可能」居中）
  /* 卡片和滚动容器都在同一个 #main 里：整页动画给 #main 加的位移对两者的 rect 是同加同减，
     `r.top - wr.top` 跟位移无关 —— 所以不必等动画落地。换完内容当场就把 scrollTop 摆好，
     进场时这一页已经是居中的，落地那一下不会再突然滚一段（原来那一下是可见的跳变）。 */
  function centerHit(id) {
    const box = $('#shelf-wrap');
    const card = document.querySelector('#grid .card[data-id="' + id + '"]');
    if (!box || !card) return;
    const r = card.getBoundingClientRect(), wr = box.getBoundingClientRect();
    const d = (r.top - wr.top) - (box.clientHeight - r.height) / 2;
    box.scrollTop = Math.max(0, box.scrollTop + d);
  }

  CM.focusSearchHit = function (id) {
    if (FX.busy) return;
    const nodes = CM.TREE.nodes;
    const n = nodes[id];
    if (!n) return;
    if (CM.READING) {
      const levels = readLevelsTo(id);
      // 算不出层（这页里根本没有它）就退回老行为：直接开读
      if (!levels) { CM.startRead(id, CM.progressOf(id)); return; }
      const gained = levels.slice(0, -1);        // 这一跳额外下钻的层（landed 之前那些都进 READ_PATH）
      const landed = levels[levels.length - 1];
      CM.viewFx('in', () => {
        CM.READ_PATH = (CM.READ_PATH || []).concat(gained);
        CM.READ_CUR = landed;
        CM.clearSearch();
        CM.HIT = id;
        CM.render();          // 居中由 render 末尾统一做（见那里命中态的 centerHit）
      });
      return;
    }
    // 书架各层：落到它爸文件夹（「包含它的最深那层」）；顶层书就是 root
    const parentId = n.parent && nodes[n.parent] ? n.parent : 'root';
    CM.viewFx('in', () => {
      CM.CUR = parentId;
      CM.clearSearch();
      CM.HIT = id;
      CM.render();            // 居中由 render 末尾统一做
    });
  };

  CM.render = function () {
    // 库管理页（管理个人文件夹）是整页视图，网格不参与渲染；
    // 重新扫描 / 增删库根之后仍然要把那一页的「N 本漫画」刷新一遍。
    // 设置页同理：整页期间不重画网格，否则 #h1 会被这里覆盖成文件夹名。
    if (CM.VIEW === 'roots') { if (CM.renderRootsPage) CM.renderRootsPage(); return; }
    if (CM.VIEW === 'settings') return;
    const nodes = CM.TREE.nodes;
    // 顶栏的排序 / 筛选是「当前层」的概念，只有「当前阅读」这个跨全库视图要整组收起；
    // 顶栏搜索只是过滤网格，顶栏本身保持原样不动（排序仍对搜索结果生效，见 applyView）。
    const tools = $('#cover-tools');
    if (tools) {
      // 回收站页也要顶栏：那里没有排序 / 筛选，但要多选入口（恢复动作在多选里）。
      tools.classList.toggle('hidden', !!CM.READING);
      tools.classList.toggle('is-trash', !!CM.TRASH);
    }
    let ids;
    // 顶栏这一格在搜索期间必须「冻住」：标题和字号都按「搜索开始时停在哪一层」算
    // （CM.SEARCH_BASE 在输入框第一次从空变非空时记下）。不能直接读 CM.CUR ——
    // 从「当前阅读」里开始搜时，CUR 还停在任意旧文件夹上，标题就会随机跳。
    const frozen = CM.SEARCH ? (CM.SEARCH_BASE || { cur: CM.CUR || 'root' }) : null;
    // 标题字号分两套：侧栏打开的界面（书库首页 / 当前阅读 / 回收站 / 资源库 / 设置）用大一号那格，
    // 内容层（文件夹内页）用小一号那格；字体全站统一默认无衬线。
    const h1 = $('#h1');
    const atMain = frozen
      ? (!!frozen.reading || !!frozen.trash || (frozen.cur || 'root') === 'root')
      : (CM.TRASH
         || (CM.READING ? (CM.READ_CUR || 'root') === 'root' : (CM.CUR || 'root') === 'root'));
    if (h1) h1.classList.toggle('is-sub', !atMain);
    // 品牌标已删除（用户要求去掉「书库」前面的图标），标题这一格不再需要同步显隐。
    if (CM.SEARCH) {
      /* 搜索只在「当前这一层 + 它的所有子文件夹」里找（用户要求：不是全局搜索）。
         范围在开始搜索那一刻冻住（CM.SEARCH_SCOPE），所以搜到一半点开卡片、
         或者标题跟着变，都不会让结果忽大忽小。
         · 书库某层 / 库里根层：范围 = CM.CUR 的子树（根层就是整库）。
         · 当前阅读：范围 = 这一页的根节点子树，且只留「在读」的那些（单本命中自己，
           文件夹命中「它下面有在读」），跟这一页的口径一致。
         · 回收站：平铺的伪节点，直接按名字过滤。 */
      const hit = n => !!n && (String(n.name || '').toLowerCase().includes(CM.SEARCH)
        || String(n.raw || '').toLowerCase().includes(CM.SEARCH));
      const scopeRoot = CM.SEARCH_SCOPE !== null
        ? CM.SEARCH_SCOPE
        : ((frozen && (frozen.reading ? (CM.READ_CUR || 'root') : frozen.cur)) || CM.CUR || 'root');
      if (CM.TRASH) {
        ids = (CM.TRASH_IDS || []).filter(id => hit(CM.TRASH_MAP[id]));
      } else if (frozen && frozen.reading) {
        const idx = CM.readBuild();
        ids = CM.subtreeIds(scopeRoot)
          .filter(id => hit(nodes[id]) && (idx.n.get(id) || 0) > 0);
      } else {
        ids = CM.subtreeIds(scopeRoot).filter(id => hit(nodes[id]));
      }
      if (frozen && frozen.reading) {
        $('#h1').textContent = '当前阅读';
      } else if (frozen && frozen.trash) {
        $('#h1').textContent = '回收站';
      } else {
        const src = nodes[(frozen && frozen.cur) || CM.CUR] || nodes['root'];
        $('#h1').textContent = src.id === 'root' ? '书库' : CM.dispName(src);
      }
    } else if (CM.READING) {
      // 「当前阅读」：全库「读到一半」的内容，按最小文件夹层级收拢（规则见 CM.readBuild）。
      // 顶层可能是一张文件夹卡（如「碧蓝航线」），也可能直接是一本单本；
      // 点进文件夹就在这一页里往下走一层，只列里面还在读的那几本。
      // 顺序（最近读过的在前）已经是最终顺序，不再走顶栏筛选。
      const curId = CM.READ_CUR || 'root';
      const cur = nodes[curId] || nodes['root'];
      CM.readBuild();
      ids = CM.readEntries(curId);
      $('#h1').textContent = curId === 'root' ? '当前阅读' : CM.dispName(cur);
    } else if (CM.TRASH) {
      // 回收站：后端已经摊平成「每一本被删的单本」，这里原样铺开，顺序也是最终顺序。
      ids = CM.TRASH_IDS || [];
      $('#h1').textContent = '回收站';
    } else {
      const cur = nodes[CM.CUR] || nodes['root'];
      CM.CUR = cur.id;
      ids = cur.children.slice();
      // 根节点的名字由扫描器给（data/tree 里叫「书库」）；这里再兜一层，
      // 老的缓存树还叫「书架」时标题也直接显示「书库」。
      $('#h1').textContent = cur.id === 'root' ? '书库' : CM.dispName(cur);
    }

    // 搜索框的占位文案跟着「这次要搜哪一层」走：搜索已经是「当前这一层 + 子文件夹」的口径，
    // 占位字要让人一眼知道范围，而不是以为还在全库捞。
    const qi = $('#q');
    if (qi) {
      qi.placeholder = CM.TRASH ? '搜索回收站'
        : (CM.READING ? '在当前阅读里搜索'
        : (((CM.CUR || 'root') === 'root') ? '搜索书名或文件夹' : '搜索此文件夹（含子文件夹）'));
    }

    // 返回上一级只在「已经进到子层」时才有意义，主界面（根节点没有 parent）隐藏。
    // 返回只用顶栏那颗 .back-btn（#ct-back，与阅读器的返回按钮同一颗）；
    // 刷新入口也只留一处（右上角 ⋯ 菜单的「刷新书架 / 刷新此文件夹」）。
    // 搜索不再是一层（框常驻在顶栏正中，随时可输入），所以不参与这里。
    const hasParent = !!CM.READING || !!CM.TRASH || !!(nodes[CM.CUR] || {}).parent;
    const back = $('#ct-back');
    if (back) back.classList.toggle('hidden', !hasParent);

    // 排序 / 筛选由 toolbar.js 的 CM.applyView 决定；「当前阅读」「回收站」都是跨全库的
    // 特殊列表，顺序已经由后端定好，不再套筛选与排序。
    if (CM.applyView && !CM.READING && !CM.TRASH) ids = CM.applyView(ids);
    // 回收站页的多选入口（#ct-select）：空的时候没有可勾的东西，按钮收起、顺带退出多选态；
    // 其余页面一律照常显示。
    const selBtn = $('#ct-select');
    if (selBtn) {
      const dead = !!CM.TRASH && !ids.length;
      selBtn.classList.toggle('hidden', dead);
      if (dead && CM.selectOn && CM.selectOn()) CM.clearSelect();
    }
    const noRoots = !(CM.TREE.roots || []).length;
    $('#empty').classList.toggle('hidden', ids.length > 0);
    $('#empty').textContent = noRoots
      ? '还没有库根目录，点左侧「资源库」添加一个本机文件夹'
      : (CM.TRASH ? '回收站是空的'
      : (CM.READING ? ((CM.READ_CUR || 'root') === 'root' ? '还没有读到一半的书' : '这一层没有在读的书')
      : (CM.SEARCH ? '这里（含子文件夹）没有匹配的文件夹或书名' : '这一层没有内容')));
    $('#grid').innerHTML = ids.map(CM.cardHtml).join('');
    // ≥400 张的超长列表给网格打标，交给 card.css 让屏外卡片跳过布局与绘制
    // （content-visibility:auto）。小层完全不走这条路径，渲染 / FLIP / 搜索定位与原来一致。
    $('#grid').classList.toggle('is-big', ids.length >= 400);
    $$('#grid .card').forEach(c => {
      // 点卡片 = 进入下一层（文件夹）或直接开读（书 / 散图册）；多选态已删除。
      // 先播按压：封面往里缩；书卡再让灰框渐变成蓝色，然后才真正进入。
      // 动画期间用 .is-press 当锁，连点不会叠第二次。
      const activate = () => {
        // 多选态（select-mode.js）：点卡片只勾 / 取消勾，不进阅读器也不下钻
        if (CM.selectOn && CM.selectOn()) { CM.toggleSel(c.dataset.id); return; }
        // 搜索定位态里，压暗的那些卡一律不响应（样式上已经 pointer-events:none，
        // 这里再兜一层键盘 Enter / 空格：定位没取消之前，任何操作都不该落到别的卡上）
        if (CM.HIT && c.dataset.id !== CM.HIT) return;
        if (c.classList.contains('is-press')) return;
        const n = CM.nodeOf(c.dataset.id);
        if (!n) return;
        // 搜索结果里的「单本可阅读」：不直接进阅读器 —— 先跳进它所在的那一层、
        // 把它单独留在滤镜外（见 CM.focusSearchHit）。文件夹结果仍然照旧下钻。
        if (CM.SEARCH && !CM.TRASH && !n.children.length && n.hasPages) {
          CM.focusSearchHit(c.dataset.id);
          return;
        }
        if (CM.HIT) CM.clearHit();
        // 回收站里的书：点开就是「预览」，走和其它页完全一样的阅读器（见 CM.startRead /
        // /api/pages 的 trash: 分支），只是不写阅读进度。它没有下一层，所以只判能不能读。
        const toReader = !n.children.length && !!n.hasPages;
        if (CM.noMotion && CM.noMotion()) { CM.openNode(c.dataset.id); return; }
        c.classList.add('is-press');
        if (toReader) c.classList.add('is-press-read');
        setTimeout(() => {
          CM.openNode(c.dataset.id);
          // 进阅读器要等幕布盖上来再松手，否则能看见封面弹回原样
          setTimeout(() => c.classList.remove('is-press', 'is-press-read'),
                     toReader ? 220 : 0);
        }, toReader ? 190 : 120);
      };
      c.onclick = activate;
      c.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
      };
    });
    // 搜索定位态（CM.HIT）：只有这一张不套滤镜、抬到压暗层之上，其余卡照常压暗。
    /* 注意：定位那张**可能被当前筛选筛掉**（用户口径：不强行让它留在结果里），这时不能
       顺手把定位作废 —— 否则界面就退回普通样子了。筛掉之后的效果是「整页都是黑滤镜」：
       没有一张带 is-hit-focus、压暗层继续挂着、压暗区照样不吃鼠标，右键与返回仍能撤。
       只有这个节点彻底不在树上了（被删/被移走）才真的作废。 */
    if (CM.HIT && (!CM.TREE.nodes[CM.HIT] || CM.VIEW === 'roots')) CM.clearHit();
    const hitId = (CM.HIT && ids.indexOf(CM.HIT) >= 0) ? CM.HIT : null;
    const focusOn = !!CM.HIT;      // 滤镜显隐看 CM.HIT，不看在不在这一页（筛掉也要黑着）
    document.body.classList.toggle('hit-focus', focusOn);
    $$('#grid .card').forEach(c => c.classList.toggle('is-hit-focus', !!hitId && c.dataset.id === hitId));
    // 排序 / 筛选 / 重画之后，定位那本必须还在界面里：每次重画都按「卡片中心 − 内容区中心」
    // 把滚动位置重新摆一次（用户要求「无论排序如何，始终保持界面中有搜索的这一本、滚条自动
    // 滚动定位」）。居中只改 scrollTop，不动内容顺序；内容不满一屏时自然贴顶。
    if (hitId) centerHit(hitId);
    // 背景模块独立在 backdrop.js，这里只通知它「当前层换了」
    if (CM.updateBackdrop) CM.updateBackdrop();
  };

  /* ------------------------------------------------------- 界面切换的缓动
     口径：整块一起走。位移只挂在 #main 上 —— 顶栏（返回箭头 / 标题 / 排序筛选更多）、
     卡片网格、空态、库管理页与设置页都在它里面，所以整张「纸」一起移动，
     左栏 #sidebar 在 #main 之外，常驻不动。
       进下一级 / 进整页：旧整页 104ms 上移 30px 淡出 → 新整页 256ms 从 +104px 升到原位
       返回：旧整页 160ms 整块下坠 112px 淡出 → 上一层 208ms 从 -34px 落回原位
     位移约一屏的八分之一；时长按 1.25 倍速折算（原 130/320/200/260）。
     动画期间锁住导航（FX.busy），连点不会把两段动画叠在一起。 */
  const FX = {busy:false};
  const FX_MS = {fwdOut:104, fwdIn:256, backOut:160, backIn:208};

  function noMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 播一段动画；animationend 与超时双保险（动画被系统掐掉时也一定往下走）
  function playFx(el, cls, ms, done) {
    el.classList.remove('fx-fwd-out', 'fx-fwd-in', 'fx-back-out', 'fx-back-in');
    void el.offsetWidth;                 // 强制重排，同一段动画才能连着播第二次
    el.classList.add(cls);
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      el.removeEventListener('animationend', finish);
      el.classList.remove(cls);
      if (done) done();
    };
    el.addEventListener('animationend', finish);
    setTimeout(finish, ms + 80);
  }

  CM.noMotion = noMotion;
  // 整页切换正在播动画时对外可见的锁：ui_roots / ui_panels 的入口据此避免在动画中途换 DOM
  CM.fxBusy = () => FX.busy;

  /* 统一入口：先让当前这一整页退场，再换内容（mutate），最后让新的一整页进场。
     书架层级、库管理页、设置页三种切换全部走这一处，避免各写一套、各动各的元件。
     动画播放期间（FX.busy）再请求切换就直接换内容，不再叠动画。 */
  CM.viewFx = function (dir, mutate) {
    // 只要整页在换（进层 / 返回 / 进整页视图），搜索定位态就先作废：
    // 目标卡已经不在这一层了，压暗层留着只会把新页面蒙住。
    // 时机是动画开头（退场这段本来就在整块淡出，遮罩跟着一起淡），而不是换内容那一瞬 ——
    // 挪到换内容再撤的话，遮罩的 140ms 淡出会叠在新页面的进场淡入上，
    // 新页面看起来要「从暗里慢慢亮起来」。
    if (CM.clearHit) CM.clearHit();
    const main = $('#main');
    if (!main || FX.busy || noMotion()) { mutate(); return; }
    FX.busy = true;
    const back = dir === 'back';
    playFx(main, back ? 'fx-back-out' : 'fx-fwd-out',
           back ? FX_MS.backOut : FX_MS.fwdOut, () => {
      // 换内容这一步里只要抛一次错，后面那段进场动画就永远不会排上，FX.busy 会一直卡在 true ——
      // 而 openNode / goUp / openReading 全都 `if (FX.busy) return;`，于是整站看起来「点哪儿都没反应、
      // 只剩一个主界面」。所以这里必须兜住：出错就解锁，宁可这一页没有进场动画，也不能把导航锁死。
      try { mutate(); }
      catch (err) { console.error('[viewFx] mutate failed', err); FX.busy = false; return; }
      playFx(main, back ? 'fx-back-in' : 'fx-fwd-in',
             back ? FX_MS.backIn : FX_MS.fwdIn, () => { FX.busy = false; });
    });
  };

  // 书架层级切换：进去的新层从顶部开始，离开前的位置先记在 scrollSave 里；
  // 返回时不归零，落地后按新状态取回「进入之前」的那一档（见 core.js 的 scrollKey）。
  CM.navFx = function (dir, mutate) {
    if (dir !== 'back' && CM.scrollSave) CM.scrollSave();
    CM.viewFx(dir, () => {
      mutate();
      if (dir === 'back' && CM.scrollRestore) CM.scrollRestore();
      else CM.scrollTopAll();
    });
  };

  /* 定位跳转的换页不再单独一套：走的还是 viewFx('in') 的整页上下滑（与进层完全同款）。
     以前这里用「只淡出淡入」的 fx-hit-*，是因为位移会给 #main 挂 transform、而 .select-veil 是
     position:fixed，包含块一变遮罩就漂、边缘露亮边；现在 layout.css 在 #main 带 fx-* 的这段时间里
     把遮罩的 left/top 也改成相对 #main 的 padding box（见那条 `#main:is(.fx-*) .select-veil`），
     遮罩与页面严丝合缝地一起滑，就没有亮边了 —— 于是没必要再为这一段换播法。 */
  CM.openNode = function (id) {
    if (FX.busy) return;
    const n = (CM.nodeOf ? CM.nodeOf(id) : CM.TREE.nodes[id]);
    if (!n) return;
    // 回收站的伪节点：只有「能读 / 不能读」两种，没有子层可下钻
    if (n.trash) {
      if (n.hasPages) CM.startRead(id, 0);
      else CM.toast('这一册没有可显示的图片');
      return;
    }
    if (n.children.length) {
      // 「当前阅读」里的文件夹卡：只在这一页里往下走一层（见 CM.readEnter），
      // 换的是「这一层在读的几本」，不是普通书架的某一层 —— 所以不能动 CM.CUR。
      if (CM.READING) { CM.readEnter(id); return; }
      CM.navFx('in', () => { CM.READING = false; CM.CUR = id; CM.clearSearch(); CM.render(); });
    } else if (n.hasPages) {
      CM.startRead(id, CM.progressOf(id));
    } else {
      CM.toast('这个文件夹里没有可阅读的图片');
    }
  };

  /* 返回上一级：界面上那颗「返回」键（#ct-back）、阅读器里的返回（#r-back）、
     快捷键页 Esc / Backspace 两行钮位，全都落到这一个函数上 —— 按在哪一页，
     「返回」就是那一页的返回，四处行为必须一模一样：
       阅读器 → 回书架；库管理页 / 设置页 → 退出这一页；
       搜索 / 「当前阅读」→ 回进来前那一层；子层 → 回上一层。 */
  CM.goBack = function () {
    if (CM.reading && CM.reading()) { CM.closeRead(); return; }
    CM.goUp();
  };

  CM.goUp = function () {
    if (FX.busy) return;
    /* 「返回」只做一件事：回上一级 —— 不管这一页里现在挂着什么临时态。
       旧版是先收「搜索定位」的压暗层、多选态里先退多选，各自占掉一次按键；
       用户明确要求改掉：无论页面里有什么改变，返回一律直接回上一级。
       所以这里先把多选收掉（它自己管着 body.select-mode 与压暗层），
       定位态的压暗层交给下面各条分支走到的 CM.viewFx —— 那里在动画开头统一作废。
       也正因为每次返回都收干净，下次再进来一定是常态（压暗层 / 多选不会残留）。 */
    if (CM.selectOn && CM.selectOn() && CM.clearSelect) CM.clearSelect();
    // 在库管理页 / 设置页里，「返回」指退出这一页，而不是书架的上一层
    if (CM.VIEW === 'roots') { CM.closeRootsPage(); return; }
    if (CM.VIEW === 'settings') { CM.closeSettings(); return; }
    // 搜索不是一层：有词时「返回」= 收搜索、回当前层（框常驻，下一次仍可随时输入）。
    // 这一条必须排在「当前阅读」前面：搜索期间 READING 还是 true（顶栏和那一页都冻着），
    // 先收搜索才对，否则一按返回就把「当前阅读」整页退掉了。
    if (CM.SEARCH) { CM.navFx('back', () => { CM.clearSearch(); CM.render(); }); return; }
    // 「当前阅读」：进到文件夹里时先回上一层（同一页里往下走过的那几层），
    // 顶层再按返回才是退出这一页、回到进来之前所在的那一层
    if (CM.READING) {
      const path = CM.READ_PATH || [];
      CM.navFx('back', () => {
        if (path.length) {
          CM.READ_CUR = path[path.length - 1];
          CM.READ_PATH = path.slice(0, -1);
        } else {
          CM.READING = false;
          CM.READ_CUR = 'root';
          CM.READ_PATH = [];
        }
        CM.render();
      });
      return;
    }
    // 回收站也一样：返回 = 退出这一页，回到进来之前那一层（CUR 一直没动过）
    if (CM.TRASH) {
      CM.navFx('back', () => {
        if (CM.clearSelect) CM.clearSelect();
        CM.TRASH = false; CM.TRASH_MAP = {}; CM.TRASH_IDS = [];
        CM.render();
        if (CM.railActive) CM.railActive(CM.CUR === 'root' ? 'btn-home' : null);
      });
      return;
    }
    const n = CM.TREE.nodes[CM.CUR];
    if (n && n.parent) CM.navFx('back', () => { CM.CUR = n.parent; CM.render(); });
  };

  /* 书架首页（左上 ⌂）：无论当前在哪个界面 —— 主界面本身 / 书架子层 / 搜索 / 库管理页 /
     设置页 / 阅读器，都走同一套「整块上移出现主界面」：当前界面 104ms 上移 30px 淡出，
     主界面 256ms 从 +104px 升到原位。已经在首页也照样播一遍（点 ⌂ = 重新把主界面升上来）。 */
  CM.goHome = function () {
    if (FX.busy) return;
    if (!CM.TREE) return;
    if (CM.clearSelect) CM.clearSelect();
    // 阅读器是盖在书架上的浮层：先收浮层，再让主界面上移出现
    if (CM.reading && CM.reading()) CM.closeRead();
    const wasRoots = CM.VIEW === 'roots';
    const wasSettings = CM.VIEW === 'settings';
    if (wasRoots) CM.openBrowse(false);
    if (wasSettings && CM.closeSetMenu) CM.closeSetMenu(true);
    CM.VIEW = 'shelf';
    CM.viewFx('in', () => {
      if (wasRoots) $('#roots-page').classList.add('hidden');
      if (wasSettings) $('#settings-page').classList.add('hidden');
      $('#shelf-wrap').classList.remove('hidden');
      $('#cover-tools').classList.remove('hidden');
      CM.CUR = 'root';
      CM.READING = false;
      CM.READ_CUR = 'root';
      CM.READ_PATH = [];
      CM.TRASH = false;
      CM.TRASH_MAP = {};
      CM.TRASH_IDS = [];
      CM.clearSearch();
      CM.render();                       // 标题回「书架」+ 网格 + 返回箭头隐藏
      CM.scrollTopAll();
    });
  };

  /* ------------------------------------------------------- 封面右键菜单（界面）
     右键封面卡片弹出：标记为已读 / 标记为未读 / 设为背景 / 删除，
     另外按卡片层级条件插入两项封面动作：

       · 重载封面 —— **只出现在文件夹层级的封面上**：把这一层连同下面所有文件夹层
         的封面全部按「下一级文件夹里的第一个封面」重算一遍（后端 store_covers）。
       · 设为封面 —— **不在最大层级（书库根）的卡上出现**：把这张卡的封面
         写成它上一级文件夹的封面，并落盘，重扫后依然保持。

     菜单跟随鼠标，贴右 / 贴底时夹进视口；点空白、Esc、滚动、改窗口大小都收起。

     **多选态的例外**（151）：勾着 1 张以上时右键任意一张，弹的是「精简版」——
     只有「标记为已读 / 标记为未读」两项，且作用于**所有勾中的卡**（见 CM.markProgressMany）；
     一张都没勾时右键不出菜单（多选态留给左键勾选与扫选）。 */
  const CTX_BASE = [
    ['read',   '标记为已读'],
    ['unread', '标记为未读'],
  ];
  const CTX_TAIL = [
    ['bg',  '设为背景'],
    // 第三位 = 危险项：菜单里样式与其它几项一致，悬停 / 按下时让**卡片外围的框**由蓝转红
    ['del', '删除', true]
  ];

  // 封面两项的层级条件都在这里判（界面与行为共用一份，避免两处口径不一致）：
  //   重载封面 = 这层再往下还有子项（还能进去一层），书 / 散图（album）不给；
  //   设为封面 = 有上一级、且上一级不是「书库」根节点（根目录这一层不设封面）。
  function ctxItemsFor(id) {
    const n = CM.nodeOf ? CM.nodeOf(id) : (CM.TREE && CM.TREE.nodes[id]);
    if (!n || n.trash) return CTX_BASE.concat(CTX_TAIL);
    const mid = [];
    // 「指定排序」的解锁入口（锁定项才出现，见 toolbar.js 的 isPinned / pins.js）
    if (CM.isPinned && CM.isPinned(id)) {
      mid.push(['unpin', '取消排序锁定']);
    }
    if (n.kind === 'folder' && (n.children || []).length) {
      mid.push(['cover-reload', '重载封面']);
    }
    if (n.cover && n.parent && n.parent !== 'root' &&
        CM.TREE && CM.TREE.nodes[n.parent]) {
      mid.push(['cover-set', '设为封面']);
    }
    return CTX_BASE.concat(mid, CTX_TAIL);
  }
  let ctxOn = false, ctxId = null, ctxCard = null, ctxMulti = false, ctxPick = null;

  // 右键时给被点的卡片把灰框点亮成蓝框；菜单收起（点空白 / Esc / 滚动 / 选了一项）再还原。
  // is-ctx-danger 是「鼠标停在删除项上」时的附加态：同一圈框由蓝转红。
  function setCtxCard(card) {
    if (ctxCard && ctxCard !== card) {
      ctxCard.classList.remove('is-ctx', 'is-ctx-danger');
    }
    ctxCard = card || null;
    if (ctxCard) ctxCard.classList.add('is-ctx');
  }

  CM.closeCoverCtx = function () {
    const m = $('#ctx-menu');
    if (m) m.classList.add('hidden');
    setCtxCard(null);
    ctxOn = false; ctxId = null; ctxMulti = false; ctxPick = null;
  };

  // 「快捷移动」这类要接管右键的模块，复用同一套菜单：位置、蓝框、收起时机都走这里
  CM.openCoverCtx = function (x, y, id, card, opts) {
    return openCoverCtx(x, y, id, card, opts);
  };

  // 右键对象可能是「一册书」也可能是「文件夹」：文件夹按整棵子树一起改进度
  function progressTargets(id) {    const nodes = CM.TREE.nodes, n = nodes[id];
    if (!n) return [];
    if (n.hasPages) return [n];
    const out = [];
    for (const k in nodes) {
      const x = nodes[k];
      if (!x.hasPages) continue;
      let p = x.parent;
      while (p) {
        if (p === id) { out.push(x); break; }
        p = (nodes[p] || {}).parent;
      }
    }
    return out;
  }

  // 进度语义与 CM.progressOf 一致：page = 0 基最后已读页，<=0 视为未读。
  // 「标记为已读」把它拉到最后一页，「标记为未读」归零后从进度表里摘掉。
  // 真正落盘的只有最后这一层（每本一条），单张右键与多选批量都走它。
  function applyProgress(list, read) {
    if (!list.length) return 0;
    CM.TREE.progress = CM.TREE.progress || {};
    list.forEach(x => {
      // 已读写最后一页；未读发 -1，服务端把这条进度直接删掉（不留 {page:0}）
      const page = read ? Math.max(0, (x.pageCount || 1) - 1) : -1;
      CM.post('/api/progress', { node: x.id, page }).catch(() => {});
      if (read) {
        CM.TREE.progress[x.id] = {page, at: Math.floor(Date.now() / 1000)};
      } else {
        delete CM.TREE.progress[x.id];
      }
    });
    return list.length;
  }

  CM.markProgress = function (id, read) {
    if (!CM.TREE) return 0;
    const n = applyProgress(progressTargets(id), read);
    CM.render();
    return n;
  };

  /* 多选态右键的批量版（用户口径：多选里勾了一本或多本时，右键任意一本 → 「标记为已读 /
     标记为未读」，两项**对所有勾中的卡生效**）。
     勾中的既可能是单本、也可能是文件夹，所以逐张走 progressTargets 摊成每本；
     「文件夹 + 它下面的某本」同时被勾中会撞到同一本 —— 用 Set 去重，只算一次、只发一条请求。
     toast 报的是**去重后的本数**（勾 3 个文件夹、摊出来 12 本，就报 12）。 */
  CM.markProgressMany = function (ids, read) {
    if (!CM.TREE) return 0;
    const set = new Set();
    (ids || []).forEach(id => progressTargets(id).forEach(x => set.add(x)));
    const n = applyProgress([...set], read);
    CM.render();
    if (n) CM.toast('已标记 ' + n + ' 本为' + (read ? '已读' : '未读'));
    else CM.toast('勾中的项目里没有可标记的书');
    return n;
  };

  // 封面右键「删除」：挪进 **App 自建回收站**（后端 comicmr/trash.py），不进系统回收站，
    // 也不出现在任何「清空回收站」工具的扫描范围里。卡片从书架上消失 = 文件已经离开库根。
    // 节点 id 是路径的 md5，删完必须 CM.load() 重读整棵树（CM.CUR 若正好落在被删的子树里，
    // load 会把它拉回 root，不会停在不存在的那一层）。
    // CM.deleting 是并发锁：双击 / 连点只发一次请求。
  CM.deleteNode = function (id) {
    const n = CM.TREE && CM.TREE.nodes[id];
    if (!n || n.id === 'root' || CM.deleting) return;
    CM.deleting = true;
    CM.post('/api/delete', {ids: [id]}).then(async r => {
      CM.deleting = false;
      if (!r || !r.ok) { CM.toast((r && r.msg) || '删除失败'); return; }
      if (CM.S && CM.S.shelfBg === id) { CM.S.shelfBg = null; CM.save(); }
      await CM.load();
      CM.toast(r.title || '已移到回收站');
    }).catch(e => {
      CM.deleting = false;
      CM.toast('删除失败');
      console.error('[deleteNode]', e);
    });
  };

  // 回收站「恢复」= 多选后的批量动作（顶栏 #ct-restore，见 select-mode / toolbar.css）：
  // 一次把勾中的这几本搬回原处（后端 trash.restore_books，只加一次锁、只落一次盘）。
  // 搬完磁盘变了 → 重读回收站列表（少了的伪节点要消失）+ 重读目录树（节点 id 是路径 md5）。
  CM.restoreTrashSel = function () {
    if (CM.restoring) return;
    const ids = (CM.selectIds && CM.selectIds()) || [];
    if (!ids.length) { CM.toast('先勾选要恢复的书'); return; }
    const items = ids.map(id => CM.TRASH_MAP && CM.TRASH_MAP[id])
      .filter(n => n && n.trash)
      .map(n => ({op: n.op, key: n.bkey}));
    if (!items.length) { CM.toast('这些卡片不在回收站里'); return; }
    CM.restoring = true;
    CM.post('/api/trash/restore_books', {items}).then(async r => {
      CM.restoring = false;
      if (!r || !r.ok) { CM.toast((r && r.msg) || '恢复失败'); return; }
      if (CM.clearSelect) CM.clearSelect();
      await CM.loadTrash();            // 列表已经少了几本，伪节点要重建
      await CM.load();                 // 节点 id 是路径 md5，恢复后是新的 id
      const miss = (r.fails || []).length;
      CM.toast((r.title || ('已恢复 ' + (r.n || 0) + ' 本')) +
               (miss ? '（' + miss + ' 本没搬回来）' : ''));
    }).catch(e => {
      CM.restoring = false;
      CM.toast('恢复失败');
      console.error('[restoreTrashSel]', e);
    });
  };

  // 设为背景：把这一册的封面源图（节点 cover）设为书架页背景，写进设置里长期保留。
  CM.setShelfBackdrop = function (id) {
    const n = CM.TREE && CM.TREE.nodes[id];
    if (!n || !n.cover) return false;
    CM.S.shelfBg = id;
    CM.save();
    if (CM.updateBackdrop) CM.updateBackdrop();
    return true;
  };

  // 恢复默认背景：清掉手动指定的那张，回到「当前层第一张封面」的自动虚化背景。
  // 入口在顶栏 ⋯ 菜单的「恢复默认背景」（没设过自定义背景时那一行置灰）。
  CM.resetShelfBackdrop = function () {
    if (!CM.S.shelfBg) return false;
    CM.S.shelfBg = null;
    CM.save();
    if (CM.updateBackdrop) CM.updateBackdrop();
    return true;
  };

  // 「重载封面」按**界面当前排序**取第一张卡：把这棵子树里每一层文件夹的子项顺序
  // 都算出来交给后端（排序规则与 applyView 共用 CM.viewOrder，不带筛选 ——
  // 封面不该因为筛选条件不同而跳）。后端的 children 只是磁盘文件名自然序，
  // 中文跟拼音序差很远，不传这个就会取错「第一张」。
  function coverOrderFor(nid) {
    const nodes = CM.TREE.nodes, out = {}, stack = [nid];
    while (stack.length) {
      const id = stack.pop(), n = nodes[id];
      if (!n) continue;
      // 只有「文件夹卡」才需要顺序；书库根（kind=root）只是挂载点，不参与封面口径，
      // 但**必须继续往下走** —— 以前这里和非文件夹一起 continue，结果整张表是空的，
      // 后端只能退回磁盘文件名自然序（「重载全部封面」就白点了）。
      if (n.kind === 'folder' && n.children && n.children.length) {
        const kids = n.children.slice();
        out[id] = CM.viewOrder ? CM.viewOrder(kids, id) : kids;
      }
      (n.children || []).forEach(c => {
        const k = nodes[c];
        if (k && k.children) stack.push(c);
      });
    }
    return out;
  }

  /* 封面两项的后端往返：{op:'reload'|'set', node, order?} → {ok, covers:{节点 id: 页 id},
     nonces:{节点 id: 失效标记}, purged, msg}
     回来后只改内存里的 cover / nonce + 换掉**当前这页看得见的那几张卡**的封面图：
     不整页 render，所以滚动位置、书堆、进度条、多选态都不会被打断。
     nonce 一变，thumbUrl 就带 &n=…，浏览器那份长缓存也跟着作废（后端还会把
     文件夹层的旧缩略图文件删掉，见 store_covers.reload_cover）。 */
  CM.coverOp = function (op, id) {
    if (CM.coverBusy) return;             // 连点 / 双击只发一次请求
    CM.coverBusy = true;
    const body = {op: op, node: id};
    if (op === 'reload') body.order = coverOrderFor(id);
    CM.post('/api/cover', body).then(r => {
      CM.coverBusy = false;
      if (!r || !r.ok) { CM.toast((r && r.msg) || '封面操作失败'); return; }
      const map = r.covers || {}, nonces = r.nonces || {};
      Object.keys(map).forEach(nid => {
        const n = CM.TREE && CM.TREE.nodes[nid];
        if (n) {
          n.cover = map[nid];
          if (nonces[nid]) n.nonce = nonces[nid];
        }
        CM.patchCover(nid);               // 不在这一页的卡找不到 DOM，直接跳过
      });
      // 书架虚化背景可能正用着刚改的这张（自动口径取「当前层第一张封面」）
      if (CM.updateBackdrop) CM.updateBackdrop();
      CM.toast(r.msg || '已更新封面');
    }).catch(e => {
      CM.coverBusy = false;
      CM.toast('封面操作失败');
      console.error('[coverOp]', e);
    });
  };

  /* 「重载全部封面」（⋯ 菜单，只在主界面给）：整库的**文件夹层**按当前视图排序重算一遍，
     单本封面一概不碰 —— 口径与右键「重载封面」完全共用（前端 coverOrderFor 算顺序、
     后端 store_covers.reload_all 重算），区别只是范围从一棵子树换成整个库。
     后端只回统计（全库上千节点，逐节点结果不回传），所以这里直接 CM.load() 重读
     /api/tree：新 nonce 随节点一起下来，卡面 URL 自然换成重新生成的那张图。 */
  CM.reloadAllCovers = async function () {
    if (CM.coverBusy) return false;        // 正在重载时再点一次 = 忽略，不叠请求
    CM.coverBusy = true;
    CM.toast('正在重载全部封面…');
    try {
      const order = coverOrderFor('root');
      const r = await CM.post('/api/cover', {op: 'reload-all', order: order});
      if (!r || !r.ok) { CM.toast((r && r.msg) || '重载全部封面失败'); return false; }
      await CM.load();                     // 全库封面 + nonce 都变了，重读重画一次
      CM.toast(r.msg || ('已重载全库 ' + (r.folders || 0) + ' 个文件夹的封面'));
      return true;
    } catch (e) {
      console.error('[reloadAllCovers]', e);
      CM.toast('重载全部封面失败');
      return false;
    } finally {
      CM.coverBusy = false;
    }
  };

  // 换单张卡的封面图：新图先在 Image 里载完再换 src，避免中间闪一帧空白 / 裂图
  CM.patchCover = function (id) {    const grid = document.querySelector('#grid');
    if (!grid) return;
    const card = [...grid.querySelectorAll('.card')].find(c => c.dataset.id === id);
    if (!card) return;
    const n = CM.nodeOf(id);
    const img = card.querySelector('.cover-fg');
    if (!n || !n.cover || !img) return;
    const src = CM.thumbUrl(n.cover, 260, 390, n.nonce);
    if (img.getAttribute('src') === src) return;
    const pre = new Image();
    const swap = () => { img.src = src; };
    pre.onload = swap;
    pre.onerror = swap;
    pre.src = src;
  };

  /* opts.multi：多选态批量菜单（只有「标记为已读 / 未读」两项，作用于**所有勾中的卡**，
     右键点在哪一张都行，只要当时勾选不为空）。其余情况走 ctxItemsFor 的五项。 */
  function openCoverCtx(x, y, id, card, opts) {
    const m = $('#ctx-menu');
    if (!m) return;
    ctxId = id || null;
    ctxMulti = !!(opts && opts.multi);
    setCtxCard(card || null);
    // 回收站不弹封面右键菜单：那里的动作只有「恢复」，已经挪进顶栏的多选里
    // （勾一本或几本 → 顶栏「恢复」），右键菜单只属于书架 / 当前阅读的五项。
    // 多选菜单（ctxMulti）复用的是单张菜单最上面那两项，标签与单张完全相同。
    // opts.items / opts.onPick：给「快捷移动」这类接管右键的模块留的口子 —— 自己给项、
    // 自己接管点击，弹出位置 / 蓝框 / 收起时机仍走这一套，不必另造一个菜单容器。
    ctxPick = (opts && typeof opts.onPick === 'function') ? opts.onPick : null;
    const items = (opts && opts.items) || (ctxMulti ? CTX_BASE : ctxItemsFor(id));
    m.innerHTML = '<div class="ctx-tip hidden"></div>' + items.map(([v, t, danger, hint]) =>
      `<button class="ct-menu-item${danger ? ' is-danger' : ''}" data-v="${CM.esc(v)}"${hint ? ` title="${CM.esc(hint)}"` : ''} role="menuitem">${CM.esc(t)}</button>`).join('');
    const tip = m.querySelector('.ctx-tip');
    if (tip && opts && opts.tip) { tip.textContent = opts.tip; tip.classList.remove('hidden'); }
    else if (tip) tip.remove();
    // 「删除」这一项在菜单里和其它四项长得一样，危险感画在**被右键的那张卡的灰框**上：
    // 鼠标停上去 / 按下去 → 整圈由蓝转红；移开、松手离项就退回蓝框。
    const danger = m.querySelector('.ct-menu-item.is-danger');
    if (danger && ctxCard) {
      const red = () => ctxCard && ctxCard.classList.add('is-ctx-danger');
      const blue = () => ctxCard && ctxCard.classList.remove('is-ctx-danger');
      danger.addEventListener('mouseenter', red);
      danger.addEventListener('pointerdown', red);
      danger.addEventListener('mouseleave', blue);
      danger.addEventListener('pointerup', blue);
    }
    m.style.left = '0px'; m.style.top = '0px';
    m.classList.remove('hidden');
    const r = m.getBoundingClientRect(), pad = 8;
    m.style.left = Math.max(pad, Math.min(window.innerWidth - r.width - pad, x)) + 'px';
    m.style.top  = Math.max(pad, Math.min(window.innerHeight - r.height - pad, y)) + 'px';
    ctxOn = true;
  }

  CM.initCoverCtx = function () {
    /* 搜索定位态下的右键口径（用户要求：「只有无黑色滤镜的部分才可以被右击，否则右击则是
       取消黑色滤镜」）：压暗层盖住的整块内容区（#shelf-wrap）上，右键落在定位那张卡以外
       的任何地方 —— 别的卡、网格空白、空态 —— 都只做一件事：把定位收掉。既不弹封面菜单，
       也不下钻，并且顶掉浏览器原生菜单（否则会冒出一个系统右键框）。
       捕捉阶段跑在 #grid 那条监听之前，定位卡本身照旧落到下面那条、正常弹菜单。 */
    const wrap = $('#shelf-wrap');
    if (wrap) wrap.addEventListener('contextmenu', e => {
      if (!CM.HIT) return;
      // 多选态里右键照旧不做事（多选要能扫能勾，右键别把滤镜顺手撤了）
      if (CM.selectOn && CM.selectOn()) return;
      const card = e.target.closest ? e.target.closest('.card') : null;
      if (card && card.dataset.id === CM.HIT) return;   // 这张不套滤镜 → 允许右键
      e.preventDefault();
      e.stopPropagation();           // 别再冒到 #grid 那条去弹封面菜单
      CM.clearHit();
    }, true);
    const grid = $('#grid');
    if (!grid) return;
    grid.addEventListener('contextmenu', e => {
      const card = e.target.closest('.card');
      if (!card) return;
      e.preventDefault();                      // 顶掉浏览器原生右键菜单
      /* 同一张封面再右击一次 = 收起菜单（用户口径：只认「同一本」；换一张照旧弹新菜单）。
         菜单开着时 ctxId 就是当时右键的那本，所以直接比 id，不依赖卡片对象是否被重绘过。
         放在多选 / 回收站的提前 return 之前：这两种态下一旦菜单已经开着，再右击同一张
         也应该先收起来，而不是被「多选不弹菜单」的规则吞掉。 */
      if (ctxOn && ctxId === card.dataset.id) {
        CM.closeCoverCtx();
        return;
      }
      // 退出多选态后留下的勾选已清空，这里只看「当下勾了几张」：
      //   · 勾了 1 张或更多 → 弹批量菜单（标记为已读 / 未读，作用于所有勾中的卡）；
      //   · 一张都没勾    → 照旧不弹（多选态里右键不插嘴，只让左键勾选 / 扫选）。
      const multi = !!(CM.selectOn && CM.selectOn() &&
                       CM.selectCount && CM.selectCount() > 0);
      if (CM.selectOn && CM.selectOn() && !multi) return;
      // 回收站里右键不弹菜单：删除的书只有「恢复」一个动作，而恢复已经挪进顶栏多选；
      // 进度对已经删掉的书也没有意义，所以回收站连批量菜单也不给。
      if (CM.TRASH) return;
      // 其余几项（标记已读 / 未读 / 背景）对已经删掉的书没有意义，不再出现。
      // 右键也按一下：与左键同一套按压（封面往里缩，书卡灰框先转蓝），
      // 只是不导航 —— 菜单弹出后蓝框由 .is-ctx 继续维持到菜单收起。
      if (!(CM.noMotion && CM.noMotion()) && !card.classList.contains('is-press')) {
        const n = CM.nodeOf(card.dataset.id);
        // 回收站卡片不能开读，所以按「文件夹那一下」处理：只缩、不转蓝
        const toReader = !!(n && !n.trash && !n.children.length && n.hasPages);
        card.classList.add('is-press');
        if (toReader) card.classList.add('is-press-read');
        setTimeout(() => card.classList.remove('is-press', 'is-press-read'),
                   toReader ? 220 : 120);
      }
      openCoverCtx(e.clientX, e.clientY, card.dataset.id, card, multi ? {multi: true} : null);
    });
    const m = $('#ctx-menu');
    if (m) {
      m.addEventListener('click', e => {
        e.stopPropagation();
        const item = e.target.closest('.ct-menu-item');
        if (!item) return;
        const v = item.dataset.v, id = ctxId, multi = ctxMulti;
        const selIds = multi && CM.selectIds ? CM.selectIds() : [];
        const pick = ctxPick;            // 自定义菜单的接管者（快捷移动），先拿住再关菜单
        CM.closeCoverCtx();
        if (pick) { pick(v, id); return; }
        if (multi) {
          // 批量：作用于右键那一刻勾中的全部卡片（菜单开着时勾选集不会变，滚动会收菜单）
          if (v === 'read') CM.markProgressMany(selIds, true);
          else if (v === 'unread') CM.markProgressMany(selIds, false);
          return;
        }
        if (v === 'read') CM.markProgress(id, true);
        else if (v === 'unread') CM.markProgress(id, false);
        else if (v === 'unpin') {
          CM.unpin(id);
          CM.render();
          CM.toast('已取消排序锁定');
        }
        else if (v === 'bg') CM.setShelfBackdrop(id);
        else if (v === 'cover-reload') CM.coverOp('reload', id);
        else if (v === 'cover-set') CM.coverOp('set', id);
        else if (v === 'del') CM.deleteNode(id);
        // 「恢复」不在这张菜单里了：回收站的恢复走顶栏多选（CM.restoreTrashSel）
      });
      // 菜单自身上的右键：菜单就弹在鼠标落点，第二次右击同一张封面时指针多半已经压在
      // 菜单上（没压到卡上），这里也按「再右击一次」收起；否则真实鼠标会点不出去。
      m.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        if (ctxOn) CM.closeCoverCtx();
      });
    }
    document.addEventListener('click', () => { if (ctxOn) CM.closeCoverCtx(); });
    document.addEventListener('keydown', e => {
      if (ctxOn && e.key === 'Escape') CM.closeCoverCtx();
    }, true);
    window.addEventListener('resize', () => { if (ctxOn) CM.closeCoverCtx(); });
    // 滚动现在发生在内容区容器里（不是 window），所以用 document 捕获阶段监听：
    // 内层任何容器滚动了都能收到，右键菜单照样收起来。
    document.addEventListener('scroll', () => { if (ctxOn) CM.closeCoverCtx(); }, true);
  };

  CM.initShelf = function () {
    CM.initCoverCtx();                     // 封面右键菜单（只做界面）
    // 回收站多选后的批量「恢复」（顶栏那颗 #ct-restore，只在回收站 + 多选态出现）
    const rb = $('#ct-restore');
    if (rb) rb.onclick = () => { CM.restoreTrashSel(); };
    const back = $('#ct-back');
    // 顶栏那颗箭头按「当前在哪」分派：走 CM.goBack 与 Esc / Backspace 同一套分派
    if (back) back.onclick = () => {
      if (CM.goBack) { CM.goBack(); return; }
      if (CM.VIEW === 'roots') { CM.closeRootsPage(); return; }
      if (CM.VIEW === 'settings') { CM.closeSettings(); return; }
      CM.goUp();
    };
    // 顶栏搜索框常驻在多本界面的横栏正中：输入即按「当前这一层 + 子文件夹」过滤，清空退回当前层。
    const q = $('#q');
    if (q) {
      q.oninput = e => {
        const prev = CM.SEARCH;
        CM.SEARCH = e.target.value.trim().toLowerCase();
        if (CM.SEARCH && !prev) {
          // 重新开始搜：上一次的定位态（那张单独留亮的卡）先收掉
          if (CM.clearHit) CM.clearHit();
          // 搜索前停在哪：返回键收搜索时按这个位置还原（见 CM.scrollSave / Restore）
          if (CM.scrollSave) CM.scrollSave();
          // 搜索刚开始：把顶栏当时停在哪一格冻住（见 CM.render 的 frozen），
          // 同时把「要搜哪棵子树」也定下来（见 CM.render 的 SEARCH 分支）。
          CM.SEARCH_BASE = CM.TRASH ? { trash: true }
            : (CM.READING ? { reading: true } : { cur: CM.CUR || 'root' });
          CM.SEARCH_SCOPE = CM.TRASH ? 'trash'
            : (CM.READING ? (CM.READ_CUR || 'root') : (CM.CUR || 'root'));
        } else if (!CM.SEARCH) {
          CM.SEARCH_BASE = null;
          CM.SEARCH_SCOPE = null;
        }
        if (CM.TREE) CM.render();
      };
      // 输入框里按 Esc：只收搜索、回当前层，不往上退一层
      q.onkeydown = e => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        q.value = '';
        q.blur();
        CM.SEARCH = '';
        CM.SEARCH_BASE = null;
        CM.SEARCH_SCOPE = null;
        CM.clearHit();
        if (CM.TREE) CM.render();
        if (CM.scrollRestore) CM.scrollRestore();   // 收搜索 = 回搜之前停的位置
      };
    }
    // 整颗药丸都是热区（输入框已绝对铺满，见 toolbar.css）：这里只兜住 1px 边框
    // 那条细线——点到边框也把焦点交给输入框；点 × 例外，它自己有点击逻辑。
    const qbox = $('#search-box');
    if (qbox && q) qbox.onmousedown = e => {
      if (e.target.closest('.ss-clear') || e.target === q) return;
      e.preventDefault();
      q.focus();
    };
    const qc = $('#q-clear');
    if (qc) qc.onclick = () => {
      const input = $('#q');
      if (input) { input.value = ''; input.focus(); }
      CM.SEARCH = '';
      CM.SEARCH_BASE = null;
      CM.SEARCH_SCOPE = null;
      CM.clearHit();
      if (CM.TREE) CM.render();
      if (CM.scrollRestore) CM.scrollRestore();   // 清搜索 = 回搜之前停的位置
    };
    // 和「返回一次再进来」。所以这里**不再**兜「点网格空白就收定位」，点空白什么都不做。
    // 排序 / 筛选重画之后，定位那本必须还在视线里：render 末尾统一再居中一次（见上面）。
    // 左栏「重新扫描 ⟳」已删除：刷新只走右上角 ⋯ 菜单（toolbar.js 的 rescan()），
    // 那里按层级给「刷新书架 / 刷新此文件夹」，不再有第二个入口。

    // 回收站那一页停着不动时，封条上的「还剩多久」自己往下走（只到天 / 小时，所以一分钟校一次够了）：
    // 只改文字，不重画网格 —— 勾选、滚动位置、封面都不受影响。
    setInterval(() => {
      if (!CM.TRASH || !CM.TRASH_MAP) return;
      document.querySelectorAll('#grid .card .cover-age').forEach(el => {
        const n = CM.nodeOf(el.closest('.card').dataset.id);
        const t = el.querySelector('.cover-age-t');
        if (n && n.at && t) t.textContent = CM.trashLeft(n.at, n.keepDays);
      });
    }, 60000);
  };
})();
