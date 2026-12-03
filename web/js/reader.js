
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  CM.startRead = async function (id, pi) {
    // 开读前记下书架停在哪；关书（返回键）后 scrollRestore 取回来，别回顶部。
    if (CM.scrollSave) CM.scrollSave();
    // 换书先把上一本的预热队列与位图清掉，避免两本书的页混在同一份预算里。
    if (CM.cancelPreload) CM.cancelPreload();
    // 首屏要两条数据：页列表 + 每页像素尺寸（双页智能配对 + 预解码预算）。
    // 两条都只依赖 id，串着发会白等一个来回，点击后原画面多停一截，所以并行。
    const needDims = !!(CM.S.dual && CM.S.smartPage);
    const pagesP = CM.api('/api/pages?id=' + encodeURIComponent(id));
    const dimsP = CM.api('/api/pageinfo?id=' + encodeURIComponent(id)).catch(() => null);
    const d = await pagesP;
    CM.R = {node:id, name:d.name, pages:d.pages || [], pi:0, pg:0,
            dims:null, dimsFor:null, dimsComplete:false, groups:null, lastDir:0};
    if (!CM.R.pages.length) { CM.toast('这一册没有可显示的图片'); return; }
    CM.R.pi = Math.max(0, Math.min(pi, CM.R.pages.length - 1));
    CM.R.pg = CM.R.pi;              // pg = 这一屏**最后**一页的序号（进度 / 已读用它，见 renderReader）
    // 顶栏标题用「显示名」：智能重命名关掉时就是磁盘原名（服务端回 raw）
    CM.R.name = CM.dispName({name:d.name, raw:d.raw});
    // 面包屑：回收站的伪节点不在目录树里，pathOf 会自己拼一条「回收站 / 书名」；
    // 那几个 id 也可能不在 TREE.nodes 里，所以取节点一律先问 nodeOf。
    $('#r-title').textContent = CM.pathOf(id)
      .map(x => CM.dispName((CM.nodeOf && CM.nodeOf(x.id)) || x)).join(' / ');
    const n = (CM.nodeOf ? CM.nodeOf(id) : CM.TREE.nodes[id]);
    // 回收站的封面走「批次 + 条目」现算：/api/pages 顺手把封面注册成正常页 id 回传，
    // 补到伪节点上以后，底栏小封面 / 中央信息层的封面图照常出（/api/thumb 认这个 id）。
    if (n && !n.cover && d.cover) n.cover = d.cover;
    if (CM.setReaderArt) CM.setReaderArt(n && n.cover);
    // 双页 + 智能页面排列需要每页像素尺寸才能配对，等它一次再画首屏；
    // 其他情况也把同一条请求挂着，尺寸到了再补预算预热，不阻塞首屏。
    if (needDims) {
      const dd = await dimsP;
      if (CM.R.node === id) {
        CM.R.dims = (dd && dd.dims) ? dd.dims : null;
        CM.R.dimsComplete = !!(dd && dd.complete);
        CM.R.dimsFor = id;   // 首屏已经拿到，后面的 ensureDims 不再重复请求
      }
    } else {
      CM.R.dimsFor = id;
      CM.R._dimsP = dimsP.then(dd => {
        if (CM.R.node !== id) return;
        CM.R.dims = (dd && dd.dims) ? dd.dims : null;
        CM.R.dimsComplete = !!(dd && dd.complete);
        CM.R._dimsP = null;
        if (CM.schedulePreload) CM.schedulePreload();
      }).catch(() => {
        if (CM.R.node === id) { CM.R.dims = null; CM.R._dimsP = null; }
      });
    }

    // 进阅读器：不再整层上移（见 motion.css 顶部那段说明）。
    // 这里只负责把阅读层放出来、换掉左栏配色、把开场过渡交给 CM.readerCurtain。
    const reveal = () => {
      const rd = $('#reader'), cur = $('#reader-curtain');
      // 常驻左栏按 body.reading 换班：书架六格收起、阅读六格出来、底色回纯黑
      document.body.classList.add('reading');
      // 开场这一段给左栏和阅读控件挂个限时类：它们要在 120ms 内退干净，
      // 不跟封锁交叉淡入一起慢慢拖（之后单击切换控件仍走常速 336 / 240）。
      document.body.classList.add('rise-enter');
      rd.classList.add('rise-enter');
      rd.classList.remove('hidden');
      document.body.style.overflow = 'hidden';
      CM.renderReader(true);
      CM.readerCurtain(id, 0);
      clearTimeout(CM._riseT);
      CM._riseT = setTimeout(() => {
        if (cur) cur.classList.remove('fx-reader-in');
      }, 40);
      // 快退场那条要等侧栏的 120ms 淡完再摘类：中途摘类会把 transition 切回 240ms，
      // 剩下的一小截 opacity 又拖回去，看着反而更黏。
      clearTimeout(CM._riseEnterT);
      CM._riseEnterT = setTimeout(() => {
        if (rd) rd.classList.remove('rise-enter');
        document.body.classList.remove('rise-enter');
      }, 140);
      // 首屏图片的解码才是真正的等待点，交给加载层（90ms 内就绪则完全不出现）
      if (CM.readerLoad) CM.readerLoad(d.name);      // 中央信息层是常驻控件层，这里只填好当前册的数据；显隐交给单击切换
      if (CM.setReaderInfo) CM.setReaderInfo(n);
      if (CM.readerOpened) CM.readerOpened();
      if (CM.applyWakeLock) CM.applyWakeLock();   // 「阅读时屏幕常亮」在这里落地
    };
    reveal();
  };

  CM.closeRead = function () {
    $('#reader').classList.add('hidden');
    // 关书时可能正卡在翻页 / 开书动画里：各自作废并复位（别人家的状态由它们自己清）
    if (CM.cancelTurn) CM.cancelTurn();
    if (CM.cancelPreload) CM.cancelPreload();
    if (CM.curtainReset) CM.curtainReset();
    clearTimeout(CM._readerOutT); clearTimeout(CM._riseT); clearTimeout(CM._riseEnterT);
    $('#reader').classList.remove('curtain-wait', 'page-in', 'fx-reader-in', 'rise-stage', 'rise-enter');
    document.body.classList.remove('rise-enter');
    if (CM.readerLoadCancel) CM.readerLoadCancel();
    document.body.classList.remove('reading');
    document.body.style.overflow = '';
    if (CM.observer) { CM.observer.disconnect(); CM.observer = null; }
    if (CM.applyWakeLock) CM.applyWakeLock();   // 退出阅读即释放常亮请求
    if (CM.readerClosed) CM.readerClosed();
    // 重画书架后把开读前的位置放回去。CM.load() 是异步的，必须等它渲染完再设，
    // 否则会被随后的 render() 覆盖成 0 / 新内容的顶部。
    const restore = () => { if (CM.scrollRestore) CM.scrollRestore(); };
    CM.load().then(restore, restore);
  };

  // 阅读器底色：固定取设置里的背景色（原「夜间纯黑」已随 N 键一起删除，这里不再分两态）
  CM.bgNow = () => CM.S.bg;

  // 浅色 / 纸色背景时读者底色跟着走；控件态的暗化遮罩由 #reader-bg 独立负责，
  // 不受背景明暗影响，也不再铺封面放大图。
  const isLight = hex => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return false;
    const v = parseInt(m[1], 16);
    return ((v >> 16 & 255) + (v >> 8 & 255) + (v & 255)) / 3 > 150;
  };

  CM.stageClass = function () {
    const st = $('#stage'), reader = $('#reader');
    // 日漫模式同时驱动三处：双页左右对调、底栏进度从右起、册封面贴在进度起点。
    reader.classList.toggle('dir-rtl', CM.S.dir === 'rtl');
    // rtl 类驱动双页左右对调：日漫模式开启时第一页显示在右边，符合从右往左读。
    // 连续滚动一律「条漫式」上下连接：纵向堆叠、从第一页一路往下，
    // 不再跟随「纵向排布页面」变成横排（那一项只管翻页模式的行/列主轴）。
    st.className = 'stage ' + CM.S.fit
      + (CM.S.dir === 'rtl' ? ' rtl' : '')
      + (CM.S.mode === 'scroll' ? ' scroll' : '');
    const bg = CM.bgNow();
    const shade = isLight(bg) ? bg : '#08090c';
    reader.style.background = shade;
    st.style.background = 'transparent';
    st.style.flexDirection = (CM.S.mode === 'scroll') ? 'column' : 'row';
  };

  /* decoding=async：解码放到独立线程，不在绘制时同步解。
     默认的 auto 在滚动中新露出的页做同步解码，一张 960×1400 webp 要 20~36ms，
     那一帧就掉了 —— 这是「滚动时偶尔顿一下」的来源之一。
     翻页模式传 defer=true 时不写 src：先由 reader-preload 的 adopt 决定
     用已解码元素还是补 src，避免占位图和预热图把同一页解两遍。 */
  CM.pageImg = (pid, i, defer) =>
    `<img data-i="${i}" data-pid="${pid}" loading="${defer ? 'eager' : 'lazy'}" decoding="async"` +
    (defer ? '' : ` src="${CM.pageUrl(pid)}"`) + ` alt="">`;

  // 原图地址。「自动探测页面边界」打开时带 crop=1，交给服务端裁掉扫描白边；
  // v 是裁边算法版本，对得上才允许浏览器长缓存（与缩略图同一个口径）。
  CM.pageUrl = function (pid) {
    const cv = (CM.TREE && CM.TREE.rules && CM.TREE.rules.cropVersion) || 1;
    return '/api/page?id=' + pid + (CM.S.autoCrop ? '&crop=1&v=' + cv : '');
  };

  /* 双页缩放：两页的显示尺寸只能有一个来源，否则比例不同的页会各自缩成不同大小。
     - 每张图先把自己真实的宽高比写进 --ar（fit-width 靠它按比例分宽度）；
     - fit-page 再按两页宽高比之和求整组高度 h = min(舞台高, 舞台宽 / (a1 + a2))，
       写进 .spread 的 --spread-h；CSS 里 img 一律 height:100%、width:auto，
       于是两页同高、上下沿对齐，宽度按各自比例分配。
     图片还没解码完（naturalWidth 为 0）就先跳过，等 load 事件再算。 */
  CM.fitSpread = function () {
    const stage = $('#stage');
    if (!stage) return;
    const sp = stage.querySelector('.spread');
    if (!sp) return;
    let ar = 0, ready = true;
    sp.querySelectorAll('img').forEach(im => {
      const a = (im.naturalWidth && im.naturalHeight) ? im.naturalWidth / im.naturalHeight : 0;
      if (!a) { ready = false; return; }
      im.style.setProperty('--ar', a.toFixed(4));
      ar += a;
    });
    // fit-height 要「两页同高、整组不出画」；fit-page 现在是每页各自在自己半区里 contain，
    // 不需要统一高度（写进去反而会把两页又拉成同一个基准、挤到中线上）
    if (!stage.classList.contains('fit-height')) return;
    if (!ready || !ar) return;
    const h = Math.min(stage.clientHeight, stage.clientWidth / ar);
    sp.style.setProperty('--spread-h', h.toFixed(2) + 'px');
  };

  /* ------------------------------------------------------ 智能页面排列（跨页识别）
     页 id 列表只有顺序、没有尺寸，所以要服务端补一份每页的 [w, h]（/api/pageinfo）。
     判定：宽高比 > 1.15 的页算「跨页」（一张图横跨左右两页）；
           整本都是横幅（宽高比中位数 > 1.05）时不做跨页判定，否则整本都会被当成跨页。
     有了跨页表之后，双页从「相邻两张」变成「按组配对」：
         跨页独占一屏，其余相邻两页成对，组数变了也能从头正确对齐。
     不自动跳首屏的原因见 PROJECT_STRUCTURE.md「智能页面排列」一行：
     这套扫描件的卷首是「封面 + 封底 + 内封 + 扉页」共 4 页（偶数），
     正文从第 4 页起本来就是对齐的，自动把第 0 页单独放会把正文整体错开一页。 */
  const SPREAD_RATIO = 1.15;

  function medianAspect(dims) {
    const vals = dims.filter(d => d && d[0] && d[1])
      .map(d => d[0] / d[1]).sort((a, b) => a - b);
    if (!vals.length) return 0.7;
    return vals[Math.floor(vals.length / 2)];
  }

  /* 纯函数：给定页数与每页尺寸，算出「一屏显示哪几页」的组序列。
     单独抽出来是为了能脱离 DOM 直接验证配对规则（node 里也能跑）。
       dual      false → 每页一组
       coverFirst 第 0 页（封面）先独占一屏（用户手动选「双页，第一页是封面」）
       smart     按尺寸识别跨页，跨页独占一屏，其余相邻两页成对
     判定：宽高比 > 1.15 且整本不是横幅（宽高比中位数 ≤ 1.05）才算跨页。 */
  CM.groupPages = function (count, dims, opts) {
    const dual = !!(opts && opts.dual);
    const coverFirst = !!(opts && opts.coverFirst);
    const smart = !!(opts && opts.smart && dims);
    const landscape = smart && medianAspect(dims) > 1.05;
    const isSpread = i => {
      if (!smart || landscape) return false;
      const d = dims[i];
      if (!d || !d[0] || !d[1]) return false;
      return d[0] / d[1] > SPREAD_RATIO;
    };
    const groups = [];
    let i = 0;
    if (dual && coverFirst && count) { groups.push([0]); i = 1; }
    while (i < count) {
      if (!dual) { groups.push([i]); i += 1; continue; }
      if (isSpread(i)) { groups.push([i]); i += 1; continue; }
      if (i + 1 < count && !isSpread(i + 1)) { groups.push([i, i + 1]); i += 2; }
      else { groups.push([i]); i += 1; }
    }
    return groups;
  };

  // 当前这本的组序列
  CM.pairGroups = function () {
    return CM.groupPages(CM.R.pages.length, CM.R.dims, {
      dual: CM.S.dual, coverFirst: CM.S.dualCoverFirst, smart: CM.S.smartPage
    });
  };

  // 当前页落在哪一组（找不到就退到「起点不晚于当前页的最后一组」）
  function groupOf(pi, groups) {
    let k = 0;
    for (let j = 0; j < groups.length; j++) {
      if (groups[j][0] === pi || groups[j][1] === pi) return j;
      if (groups[j][0] <= pi) k = j;
    }
    return k;
  }
  CM.groupOf = groupOf;   // reader-turn.js 的 CM.turn() 也要按同一套分组找当前组

  // 取一本书的页面尺寸；同一册只请求一次，失败就退回普通配对
  CM.ensureDims = function () {
    const id = CM.R.node;
    if (!id || !CM.S.smartPage) return null;
    if (CM.R.dimsFor === id) {
      return CM.R._dimsP || null;
    }
    CM.R.dimsFor = id;
    CM.R._dimsP = CM.api('/api/pageinfo?id=' + encodeURIComponent(id)).then(d => {
      if (CM.R.node !== id) return;
      CM.R.dims = (d && d.dims) ? d.dims : null;
    }).catch(() => { if (CM.R.node === id) CM.R.dims = null; })
      .then(() => { if (CM.R.node === id) CM.R._dimsP = null; });
    return CM.R._dimsP;
  };

  // 设置页改完「智能页面排列 / 自动探测页面边界 / 纵向排布页面」后立即重画
  CM.refreshReading = function () {
    if (!CM.reading || !CM.reading()) return;
    const p = CM.ensureDims();
    if (p) p.then(() => { if (CM.reading()) CM.renderReader(false); });
    else CM.renderReader(false);
  };

  // 双页 / 单页切换后也要重取尺寸（切到双页时才有意义）
  CM.toggleDual = function () {
    CM.S.dual = !CM.S.dual;
    CM.S.dualCoverFirst = false;
    CM.save();
    CM.refreshReading();
  };

  CM.renderReader = function (reset) {
    const pages = CM.R.pages, n = pages.length;
    const on = (id, v) => { const e = $(id); if (e) e.classList.toggle('on', !!v); };
    on('#r-dual', CM.S.dual);
    if (CM.syncDualLabel) CM.syncDualLabel();  // 覆盖菜单/快捷键/设置面板所有改版式的入口
    on('#r-manga', CM.S.dir === 'rtl');   // 启用日漫 → 末组变满高蓝块
    CM.stageClass();
    const stage = $('#stage');
    const zones = $('#reader-zones');
    if (CM.observer) { CM.observer.disconnect(); CM.observer = null; }

    if (CM.S.mode === 'scroll') {
      zones.innerHTML = '';              // 滚动模式靠图片本身切换控件，没有翻页区
      stage.innerHTML = pages.map((p, i) => CM.pageImg(p, i)).join('');
      CM.observer = new IntersectionObserver(es => {
        es.forEach(e => {
          if (e.isIntersecting) {
            CM.R.pi = +e.target.dataset.i;
            CM.R.pg = CM.R.pi;         // 滚动模式一屏多页，进度按当前这页算
            CM.syncFoot(); CM.saveProgress();
          }
        });
      }, {root:stage, rootMargin:'-40% 0px -40% 0px', threshold:0});
      $$('#stage img').forEach(im => CM.observer.observe(im));
      if (reset) requestAnimationFrame(() => {
        const t = $(`#stage img[data-i="${CM.R.pi}"]`);
        // 瞬移也走 CMScroll.jumpTo：它统一负责撤掉 wheel 的缓动残量、落到正确位置，
        // 自己 scrollIntoView 会跳过那道清理（就是切模式后偶发的黑缝来源之一）。
        if (t) { if (CMScroll && CMScroll.jumpTo) CMScroll.jumpTo(t); else t.scrollIntoView(); }
      });
    } else {
      const groups = CM.pairGroups();
      CM.R.groups = groups;
      const gi = groupOf(CM.R.pi, groups);
      const g = groups[gi] || [CM.R.pi];
      CM.R.pi = g[0];                    // 跨页配对可能把当前页归到别组；pi 只当「翻页/渲染锚点」= 组首
      /* pg 是这一屏真正显示到的**最后一页**：双页模式里最后一页经常被并进最后一组，
         若进度只记组首，就永远差一页 —— 书读完也判不成「已读」，封面进度条和阅读进度条
         都差最后那一格。所以进度 / 已读一律用 pg，pi 只管翻页与定位。 */
      CM.R.pg = g[g.length - 1];
      const pairs = g.map(i => [pages[i], i]).filter(p => p[0]);
      // 单页直接作为舞台的 flex 子项，才能占满可用高度；
      // 双页才用 .spread（里面每张限宽 50%）。
      const spread = pairs.length === 1
        ? CM.pageImg(pairs[0][0], pairs[0][1], true)
        : `<div class="spread">${pairs.map(([p, i]) => CM.pageImg(p, i, true)).join('')}</div>`;
      stage.innerHTML = spread;
      // 预解码命中的页直接换成已经 decode 好的 <img>；未命中的仍走原图 + waitPics()。
      // 这一步必须在下面的 load 监听之前，fitSpread 才能马上拿到 naturalWidth。
      if (CM.adoptPreloaded) CM.adoptPreloaded(stage);
      else stage.querySelectorAll('img[data-pid]').forEach(im => {
        im.src = CM.pageUrl(im.dataset.pid);
      });
      // 双页在 fit-page 下要等两页解码完才能按宽高比之和算整组高度
      if (pairs.length > 1) {
        stage.querySelectorAll('.spread img').forEach(im => {
          if (!im.complete) im.addEventListener('load', () => CM.fitSpread(), {once:true});
        });
        requestAnimationFrame(() => CM.fitSpread());
      }
      // 翻页区（三个 .zone）不再吃指针 —— 一旦吃指针，滚轮永远落在 .zone 上，
      // 而 .stage 不是它的祖先，原生滚动直接失效（只能自己逐帧改 scrollTop，那就是「顿」的来源）。
      // 点击语义改由 #reader 上按坐标分派，见 CM.initReader 里的 click 分派。
      zones.innerHTML = `<div class="zone prev"></div><div class="zone mid"></div><div class="zone next"></div>`;
    }
    CM.syncFoot(); CM.saveProgress();
    // 翻页模式：等这一屏 decode 完，再预热前后各一组；连续滚动交给 scroll.js 的 warmAhead。
    if (CM.schedulePreload) CM.schedulePreload();
  };

  // 老名字保留：所有翻页路径都经过这里，进度条由 bar 模块同步
  CM.syncFoot = function () { if (CM.syncBar) CM.syncBar(); };

  /* 进度页 = 当前这一屏显示到的最后一页。双页模式下最后一组可能是 [n-2, n-1]，
     这时 pg = n-1，读到这里就算读完整本（否则永远停在 n-2，「已读」判不出来）。 */
  CM.progressPage = function () {
    return (typeof CM.R.pg === 'number') ? CM.R.pg : CM.R.pi;
  };

  CM.saveProgress = function () {
    // 回收站里的书只是「预览、决定要不要恢复」：节点早已不在目录树、进度里也没有它的位置，
    // 别把 trash:… 这种伪 id 写进 progress.json。
    if (typeof CM.R.node === 'string' && CM.R.node.indexOf('trash:') === 0) return;
    CM.post('/api/progress', { node: CM.R.node, page: CM.progressPage() }).catch(() => {});
  };

  CM.initReader = function () {
    const reading = () => !$('#reader').classList.contains('hidden');
    const click = (id, fn) => { const e = $(id); if (e) e.onclick = fn; };

    // 阅读器的返回与顶栏那颗、Esc / Backspace 共用 CM.goBack()（在阅读态里它就是回书架）
    click('#r-back',   () => CM.goBack ? CM.goBack() : CM.closeRead());
    // 窗口尺寸变了（拖窗口 / 全屏 / 换显示器）要重算双页整组高度，否则还是旧尺寸
    window.addEventListener('resize', () => {
      if (reading() && CM.fitSpread) CM.fitSpread();
    });
    // 阅读态不再有专属左栏按钮：⌂ / ＋ / ⚙ 直接用常驻左栏那一组
    // （⌂ 走 CM.goHome、⚙ 走 CM.openSettings、＋ 走 CM.openRootsPage，三者都会先收阅读器）。
    // 顶栏那个 ☰ 已经取消，交给常驻左栏的 #btn-nav（在 layout.js 里按状态分派：
    // 阅读态就是「显示 / 隐藏控件」）。这里保留旧 id 的绑定只是为了兼容，元素已不存在。
    click('#r-toggle', () => { if (CM.toggleChrome) CM.toggleChrome(); });
    // 列底那颗 ⛶ 已按用户要求从左栏删掉，全屏入口只剩顶栏 #ct-full / #rt-full 与 F 键

    // 顶栏只启用这几组功能（适应 / 翻页动画 / 单双页 / 日漫），绑定都在 reader-menu.js。
    // 书签 / 收藏夹按用户要求已删除；原来的「图像设置」按钮也已删除
    // 连续滚动走顶栏 #r-dual 菜单、适应方式走顶栏 #r-fit（夜间背景与 S 键已按用户要求删除），
    // 阅读器左栏原来那六格也已按用户要求删掉。

    // 底部红色进度条两侧的箭头：按字面「上一页 / 下一页」，不随漫画方向反转
    click('#r-first', () => { if (CM.gotoPage) CM.gotoPage(0); });
    click('#r-last',  () => { if (CM.gotoPage) CM.gotoPage(CM.R.pages.length - 1); });

    // 点击分派：三个 .zone 与中央信息层都已改成**不吃指针**（吃了滚轮就落不到 #stage，
    // 原生滚动直接失效），所有点击统一冒泡到 #reader，这里按坐标 / 状态判定：
    //   · 控件态        → 任意处单击 = 收起控件（原 #reader-info 的行为）
    //   · 纯阅读态 页模式 → 左 34% 上一页 / 中 32% 显隐控件 / 右 34% 下一页（原三个 zone 的行为）
    //   · 纯阅读态 条漫   → 单击 = 唤出控件
    // 必须委托在 #reader 上：翻页 / 换模式时 #stage 会被换成新的空壳元素，
    // 绑在 #stage 上的监听会跟着旧元素一起丢掉（条漫下「点了没反应」就是这么来的）。
    $('#reader').addEventListener('click', e => {
      if (!CM.reading()) return;
      // 上下栏里的按钮、进度条、控件菜单自己处理，别被这里抢了
      if (e.target && e.target.closest && e.target.closest('.reader-chrome')) return;
      if (!document.body.classList.contains('chrome-hidden')) { CM.setChrome(false); return; }
      if (CM.S.mode === 'scroll' || !CM.turn) {
        if (CM.toggleChrome) CM.toggleChrome();
        return;
      }
      const x = e.clientX, w = window.innerWidth;
      const flip = CM.S.dir === 'rtl';
      if (x < w * .34) CM.turn(flip ? 1 : -1);
      else if (x > w * .66) CM.turn(flip ? -1 : 1);
      else if (CM.toggleChrome) CM.toggleChrome();
    });
    /* 右键 = 控件面板的二态开关（用户口径：内容页里随便右键都能唤出控件，再右键收起）。
       只接管「内容页」：上下栏与下拉菜单自己处理，右键落在它们上面不抢；
       必须 preventDefault() —— 否则 Windows 会先弹系统右键菜单，面板就出不来。
       与左键的分区语义无关：左键仍按 34% / 32% / 34% 分「上一页 / 显隐 / 下一页」，
       右键一律只管显隐，不管落点在哪一区。 */
    $('#reader').addEventListener('contextmenu', e => {
      if (!CM.reading()) return;
      if (e.target && e.target.closest &&
          e.target.closest('.reader-chrome, #reader-menu')) return;
      e.preventDefault();
      if (CM.toggleChrome) CM.toggleChrome();
    });

    // 滚轮：**passive:false**，因为位移由我们同步落地（理由见 scroll.js 顶部）。
    // 早前试过 passive:true 让 Chromium 全程接管：确实不会卡，但每格是 120px 硬跳、中间
    // 没有任何插值（实测单格 scrollTop 只有 0→120 两个值），连起来看就是一顿一顿的。
    // 现在位移仍是一步到位，只是给视口附近几页挂 additive transform 让画面滑过去；
    // 动画在合成线程上跑，回调本身只有几行算术，不会变成新的卡点。
    $('#reader').addEventListener('wheel', e => {
      if (!CM.reading() || !$('#stage')) return;
      const load = $('#reader-load');
      if (load && !load.classList.contains('hidden')) return;   // 开书加载层期间不翻页
      CMScroll.wheel(e);
    }, {passive: false});

    // 供设置面板在改设置后立即重绘
    CM.reading = reading;
  };
})();








