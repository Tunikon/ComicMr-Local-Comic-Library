
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  CM._chromeVisible = true;      // 实际值由 readerOpened() 在每次打开书本时复位
  CM._chromeDrag = false;
  CM._chromePreview = 0;
  let gotoSeq = 0;               // 连点跳页时只让最后一次恢复预热

  // 打开书本时的初始态：false = 纯阅读（默认），true = 一打开就显示整套控件
  CM.chromeOpts = function () {
    const r = (CM.TREE && CM.TREE.rules) || {};
    return {startVisible: r.readerChromeStartVisible === undefined
      ? false : !!r.readerChromeStartVisible};
  };

  // 控件显隐只有一处真相：这里。阅读器内部的顶栏 / 底栏看 #reader 的 .chrome-hidden，
  // 常驻左栏在阅读器之外，所以同一个状态再镜像一份到 body 上：
  //   body.chrome-hidden + body.reading → 左栏只淡出（不位移，规则在 layout.css）。
  CM.setChrome = function (visible) {
    const el = $('#reader');
    if (!el) return;
    CM._chromeVisible = !!visible;
    el.classList.toggle('chrome-hidden', !visible);
    document.body.classList.toggle('chrome-hidden', !visible);
    // 收起整套控件时，顶栏两个下拉菜单也不能留在半开状态
    if (!visible && CM.closeReaderMenus) CM.closeReaderMenus();
  };
  CM.toggleChrome = function () { CM.setChrome(!CM._chromeVisible); };

  CM.readerOpened = function () { CM.setChrome(CM.chromeOpts().startVisible); };
  CM.readerClosed = function () {
    CM._chromeDrag = false;
    const el = $('#reader');
    if (el) el.classList.remove('dragging');
    CM.setChrome(true);
  };

  /* ---------------------------------------------------------------- 进度条显示 */
  CM.syncBar = function (override) {
    const n = CM.R.pages.length;
    if (!n) return;
    // 双页模式下「当前页」取这一屏的最后一页（CM.progressPage），否则最后一组
    // [n-2, n-1] 只会显示到 n-2，进度条永远差最后一格、「已读」也判不出来。
    const i = Math.max(0, Math.min(n - 1,
      override === undefined ? (CM.progressPage ? CM.progressPage() : CM.R.pi) : override));
    const pct = n <= 1 ? 0 : i / (n - 1) * 100;
    const clamp = Math.max(7, Math.min(93, pct));   // 气泡在两端不越界
    const rtl = CM.S.dir === 'rtl';                 // 日漫模式：进度从右向左展开
    const put = (id, fn) => { const e = $(id); if (e) fn(e); };
    // fill 的锚点由 CSS 的 .dir-rtl 决定（左端 / 右端），这里只给长度；
    // 滑块和气泡的位置则显式写 left / right，避免方向切换后残留旧值。
    put('#reader-fill',      e => e.style.width = pct + '%');
    put('#reader-thumb',     e => {
      e.style.left = rtl ? 'auto' : pct + '%';
      e.style.right = rtl ? pct + '%' : 'auto';
    });
    put('#reader-line-fill', e => {
      e.style.width = ((i + 1) / n * 100) + '%';
      e.style.marginLeft = rtl ? 'auto' : '0';
    });
    // 两边都不带「/ 总数」文字；总页数另有「共 N 页」在中央信息层和进度气泡里。
    put('#r-pos',            e => e.textContent = `${i + 1}`);
    put('#r-left',           e => e.textContent = `${n}`);
    put('#r-count',          e => e.textContent = `共 ${n} 页`);
    put('#reader-bubble',    e => {
      e.textContent = `第 ${i + 1} 页 / 共 ${n} 页`;
      e.style.left = rtl ? 'auto' : clamp + '%';
      e.style.right = rtl ? clamp + '%' : 'auto';
    });
    // 这里刻意不再按当前页去请求原图。
  };

  // 只做真正跳页；拖动过程中的预览不调用它，避免反复重绘几十张图
  CM.gotoPage = function (i) {
    const n = CM.R.pages.length;
    if (!n) return;
    const from = CM.R.pi;
    CM.R.pi = Math.max(0, Math.min(n - 1, i));
    CM.R.lastDir = CM.R.pi > from ? 1 : CM.R.pi < from ? -1 : 0;
    // 拖动跳页时先把 pg 跟上：条漫分支不重新渲染，若留着上一屏的 pg 会把旧页号存进进度；
    // 翻页分支紧接着 renderReader 会按「组末页」重新算，这里同步一下不会冲突。
    CM.R.pg = CM.R.pi;
    if (CM.S.mode === 'scroll') {
      // 条漫里「跳页」就是瞬移到那一页顶端。不用 scrollIntoView：它会顺带滚动其它可滚祖先，
      // 而且默认还带对齐猜测，跳完经常偏一截。
      const t = $(`#stage img[data-i="${CM.R.pi}"]`);
      if (t) { if (CMScroll) CMScroll.jumpTo(t); else t.scrollIntoView(); }
      else CM.renderReader(true);
      CM.syncFoot(); CM.saveProgress();
    } else {
      // 跳页优先：暂停后台预热，目标页只解自己这一组；落地后再以新位置重建窗口。
      if (CM.clearJumpPreview) CM.clearJumpPreview();
      if (CM.pausePreload) CM.pausePreload();
      const seq = ++gotoSeq;
      const resume = () => {
        if (seq !== gotoSeq) return;   // 连点跳页：旧的一次不要提前恢复预热
        if (CM.resumePreload) CM.resumePreload();
      };
      if (CM.swapRender) {
        // 跳页同样「先画好新屏再撤旧屏」：直接 renderReader 会在新图解码前露出底色
        CM.swapRender(() => CM.renderReader(false), resume);
      } else {
        CM.renderReader(false);
        resume();
      }
    }
  };

  /* ---------------------------------------------------------------- 底栏册封面 */
  // 底栏那一小张是「这一册的封面」，不是当前页缩略图：跟书架卡片用同一个封面 id、
  // 同一个 260×390 URL（已有缓存，不会闪黑块），翻页 / 拖动一律不换图。
  // 它只在打开书本时由 startRead() 调一次 setReaderArt(cover) 写入。
  CM.setMiniCover = function (coverId) {
    const mini = $('#reader-mini-img');
    if (!mini) return;
    if (coverId) mini.src = CM.thumbUrl(coverId, 260, 390);
    else mini.removeAttribute('src');
  };

  /* ---------------------------------------------------------------- 封面美术 */
  // 只填中央小封面与底栏册封面。背景不再用封面放大图：#reader-bg 是纯遮罩，
  // 控件态透出的是漫画页本身。
  CM.setReaderArt = function (coverId) {
    const small = coverId ? CM.thumbUrl(coverId, 260, 390) : '';
    CM.setMiniCover(coverId);
    const img = $('#info-cover-img');
    if (!img) return;
    if (small) img.src = small;
    else img.removeAttribute('src');
  };

  // 中央信息层只更新「当前册」的内容，不做任何定时显隐。它是否可见完全由
  // .reader.chrome-hidden 决定（reader.css），因此会随每次单击反复出现。
  CM.setReaderInfo = function (node) {
    const n = node || (CM.TREE && CM.TREE.nodes[CM.R.node]) || {};
    const name = $('#info-name');
    if (name) name.textContent = CM.R.name || n.name || '';
    const img = $('#info-cover-img');
    if (!img) return;
    if (n.cover) img.src = CM.thumbUrl(n.cover, 260, 390);
    else img.removeAttribute('src');
  };

  /* ---------------------------------------------------------------- 事件绑定 */
  CM.initReaderBar = function () {
    const reader = $('#reader');
    const track = $('#reader-track');

    // 中央信息层已改为「不吃指针」（它盖满整屏，吃指针就会把滚轮挡在 #stage 之外，
    // 原生滚动直接失效）。「控件态单击任意处收起」改由 #reader 上的坐标分派处理，
    // 见 reader.js 的 click 分派。

    const preview = e => {
      const r = track.getBoundingClientRect();
      if (!r.width) return;
      // 日漫模式下进度从右端起算，拖动 / 点击的横坐标也要跟着反向映射。
      const raw = CM.S.dir === 'rtl'
        ? (r.right - e.clientX) / r.width
        : (e.clientX - r.left) / r.width;
      const p = Math.min(1, Math.max(0, raw));
      CM._chromePreview = Math.round(p * Math.max(0, CM.R.pages.length - 1));
      CM.syncBar(CM._chromePreview);
      // 拖动中只把最后停下的目标做防抖预热；中间扫过的页不解码。
      if (CM.preloadPreview) CM.preloadPreview(CM._chromePreview);
    };

    const endDrag = commit => {
      if (!CM._chromeDrag) return;
      CM._chromeDrag = false;
      reader.classList.remove('dragging');
      if (CM.clearJumpPreview) CM.clearJumpPreview();
      if (commit) CM.gotoPage(CM._chromePreview);
      else {
        if (CM.resumePreload) CM.resumePreload();
        CM.syncBar();
      }
    };

    track.addEventListener('pointerdown', e => {
      if (!CM.R.pages.length) return;
      e.preventDefault();
      CM._chromeDrag = true;
      reader.classList.add('dragging');
      if (CM.pausePreload) CM.pausePreload();
      try { track.setPointerCapture(e.pointerId); } catch (_) {}
      preview(e);
    });
    track.addEventListener('pointermove', e => {
      if (CM._chromeDrag) { e.preventDefault(); preview(e); }
    });
    track.addEventListener('pointerup', () => endDrag(true));
    track.addEventListener('pointercancel', () => endDrag(false));
    track.addEventListener('pointerleave', () => {
      // 指针捕获期间 pointerleave 不结束拖动，交给 pointerup
      if (!CM._chromeDrag) $('#reader-bubble').style.opacity = '';
    });
    // 注意：这里刻意不绑定 mousemove / mouseenter / touchstart / wheel / 定时器。
    // 显隐只由「单击画面」与 H 键改变，鼠标移动不参与。
  };
})();
