
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  // ---------------------------------------------------------------- 图标
  // 这里一律用内联 SVG 描线画出来，不再用 ▯ 这类字符：字符在缺字字体里会变成
  // 方块「乱码」（原来顶栏那颗 ▯▯ 就是这么坏掉的）。
  // stroke / fill 由 reader.css 的 .ico-svg 统一收口，三点是实心圆。
  const dot = cx => cy => `<circle cx="${cx}" cy="${cy}" r=".75" fill="currentColor" stroke="none"/>`;
  const svg = inner =>
    `<svg class="ico-svg" viewBox="0 0 16 16" aria-hidden="true">${inner}</svg>`;
  // 双向箭头用四段短斜线当箭头头，比字符箭头（↔ ↕ ✥）细，也不会被字体吃掉
  const headL = `M1.2 8l3-2.6M1.2 8l3 2.6`;      // ← 的左箭头
  const headR = `M14.8 8l-3-2.6M14.8 8l-3 2.6`;  // ← 的右箭头
  const headU = `M8 1.2l-2.6 3M8 1.2l2.6 3`;     // ↑ 的上箭头
  const headD = `M8 14.8l-2.6-3M8 14.8l2.6-3`;   // ↑ 的下箭头

  const ICONS = {
    single: svg('<rect x="3" y="0.8" width="10" height="14.4" rx="1.5"/>'),
    // 双页：两张竖长纸并排、只留一道细缝（「双页」与「双页，第一页是封面」共用）
    spread: svg('<rect x="1" y="0.8" width="6.6" height="14.4" rx="1.2"/>'
              + '<rect x="8.4" y="0.8" width="6.6" height="14.4" rx="1.2"/>'),
    // 连续滚动：一张右上角折角的纸 + 三个竖排点
    scroll: svg('<path d="M3.4 0.8h7.2l2 2v12.4H3.4z"/>'
              + '<path d="M10.6 0.8v2h2"/>'
              + dot(8)(5.8) + dot(8)(8) + dot(8)(10.2)),
    // 适应宽度：一条细横线 + 左右两个箭头头
    fitWidth: svg(`<path d="M1.2 8h13.6"/><path d="${headL}"/><path d="${headR}"/>`),
    // 适应高度：一条细竖线 + 上下两个箭头头
    fitHeight: svg(`<path d="M8 1.2v13.6"/><path d="${headU}"/><path d="${headD}"/>`),
    // 适应宽度和高度：十字四向箭头（顶栏按钮与菜单第三项共用同一张）
    fitBoth: svg(`<path d="M8 1.2v13.6M1.2 8h13.6"/>`
              + `<path d="${headU}"/><path d="${headD}"/>`
              + `<path d="${headL}"/><path d="${headR}"/>`)
  };

  // [值, 文案, 图标]
  const FIT_ITEMS = [
    ['fit-width',  '适应宽度',      'fitWidth'],
    ['fit-height', '适应高度',      'fitHeight'],
    ['fit-page',   '适应宽度和高度', 'fitBoth']
  ];
  const ANIM_ITEMS = [
    ['off',   '禁用动画'],
    ['slide', '平移动画']
  ];
  const LAYOUT_ITEMS = [
    ['single',     '单页',              'single'],
    ['dual',       '双页',              'spread'],
    ['dual-cover', '双页，第一页是封面',  'spread'],
    ['scroll',     '连续滚动',           'scroll']
  ];

  // 当前生效的版式：滚动优先，其次单双页，再区分「第一页是封面」
  const layoutKey = () => {
    if (CM.S.mode === 'scroll') return 'scroll';
    if (!CM.S.dual) return 'single';
    return CM.S.dualCoverFirst ? 'dual-cover' : 'dual';
  };

  // 顶栏「双页」按钮的图标与文案都 = 当前页面排布方式（菜单里选什么就显示什么）
  const syncDualLabel = () => {
    const btn = document.querySelector('#r-dual');
    if (!btn) return;
    const hit = LAYOUT_ITEMS.find(([v]) => v === layoutKey());
    if (!hit) return;
    const label = btn.querySelector('.label');
    const ico = btn.querySelector('.ico');
    if (label) label.textContent = hit[1];
    if (ico && ICONS[hit[2]]) ico.innerHTML = ICONS[hit[2]];
  };
  CM.syncDualLabel = syncDualLabel;

  const applyLayout = v => {
    const wasScroll = CM.S.mode === 'scroll';
    CM.S.dualCoverFirst = (v === 'dual-cover');
    CM.S.dual = (v === 'dual' || v === 'dual-cover');
    CM.S.mode = (v === 'scroll') ? 'scroll' : 'page';
    CM.save();
    syncDualLabel();
    // 滚动 ↔ 翻页切换时需要重新定位当前页；纯单双页切换只需重绘当前屏。
    // 双页 + 智能页面排列还要先拿到每页尺寸，才能按跨页重新配对。
    const draw = () => CM.renderReader(wasScroll !== (CM.S.mode === 'scroll'));
    if (CM.S.dual && CM.S.smartPage && CM.ensureDims) {
      const p = CM.ensureDims();
      if (p) p.then(draw); else draw();
    } else draw();
  };

  const applyFit = v => {
    CM.S.fit = v;
    CM.save();
    syncFitLabel();           // 顶栏按钮的图标与文案跟着换（菜单选中也要同步）
    CM.renderReader(false);   // renderReader 内部会调 stageClass
  };

  // 顶栏那颗「适应宽度和高度」按钮：图标与文案都跟着当前适应方式走
  // （适应宽度＝左右双向箭头、适应高度＝上下双向箭头、适应宽度和高度＝十字四向箭头）
  const syncFitLabel = () => {
    const btn = document.querySelector('#r-fit');
    if (!btn) return;
    const hit = FIT_ITEMS.find(([v]) => v === CM.S.fit);
    if (!hit) return;
    const label = btn.querySelector('.label');
    const ico = btn.querySelector('.ico');
    if (label) label.textContent = hit[1];
    if (ico && ICONS[hit[2]]) ico.innerHTML = ICONS[hit[2]];
  };
  CM.syncFitLabel = syncFitLabel;

  // 顶栏「翻页动画」按钮的文案 = 当前选项（禁用动画 / 平移动画）
  const syncAnimLabel = () => {
    const btn = document.querySelector('#r-anim');
    if (!btn) return;
    const hit = ANIM_ITEMS.find(([v]) => v === CM.S.pageAnim);
    const label = btn.querySelector('.label');
    if (label && hit) label.textContent = hit[1];
  };
  CM.syncAnimLabel = syncAnimLabel;

  const MENUS = {
    fit:    {btn:'#r-fit',  items:FIT_ITEMS,    current:() => CM.S.fit, apply:applyFit},
    layout: {btn:'#r-dual', items:LAYOUT_ITEMS, current:layoutKey,      apply:applyLayout},
    anim:   {btn:'#r-anim', items:ANIM_ITEMS,   current:() => CM.S.pageAnim,
             apply:v => { CM.S.pageAnim = v; CM.save(); syncAnimLabel(); }}
  };

  let openKind = null;

  CM.closeReaderMenus = function () {
    openKind = null;
    const menu = $('#reader-menu');
    if (menu) menu.classList.add('hidden');
    $$('#reader-top [data-menu-btn]').forEach(b => b.classList.remove('is-open'));
  };

  function openMenu(kind) {
    const cfg = MENUS[kind];
    const menu = $('#reader-menu'), btn = $(cfg.btn);
    if (!menu || !btn || !cfg) return;
    const cur = cfg.current();
    menu.innerHTML = cfg.items.map(([v, text, ico]) => {
      const icon = ico && ICONS[ico] ? `<span class="mi-ico">${ICONS[ico]}</span>` : '';
      return `<button class="reader-menu-item${v === cur ? ' is-current' : ''}" `
        + `data-v="${CM.esc(v)}" role="menuitem">${icon}`
        + `<span class="mi-txt">${CM.esc(text)}</span></button>`;
    }).join('');
    menu.dataset.kind = kind;
    menu.classList.remove('hidden');

    // 以按钮中心居中展开；放不下时夹进视口（与书架菜单同一套规则）。
    // 定位基准是菜单的 offsetParent（这里实际是 .reader-top，本身被左栏顶开 48px），
    // 不是 #reader（它从 0 起铺满整屏）—— 减错基准会让菜单整体偏出一个左栏宽度。
    const box = menu.offsetParent || $('#reader');
    const boxRect = box.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    const w = menu.getBoundingClientRect().width;
    let left = r.left + r.width / 2 - w / 2 - boxRect.left;
    left = Math.max(0, Math.min(boxRect.width - w, left));
    menu.style.left = Math.round(left) + 'px';

    $$('#reader-top [data-menu-btn]').forEach(b => b.classList.toggle('is-open', b === btn));
    openKind = kind;
  }

  CM.initReaderMenu = function () {
    const menu = $('#reader-menu');
    if (!menu) return;
    syncDualLabel();   // 恢复 localStorage 里的版式后，按钮文案也要对上
    syncFitLabel();    // 适应方式的按钮文案同理
    syncAnimLabel();   // 翻页动画的按钮文案同理

    Object.keys(MENUS).forEach(kind => {
      const btn = $(MENUS[kind].btn);
      if (!btn) return;
      btn.addEventListener('click', e => {
        e.stopPropagation();                 // 别让 document 的关闭逻辑立刻收起
        openKind === kind ? CM.closeReaderMenus() : openMenu(kind);
      });
    });

    menu.addEventListener('click', e => {
      e.stopPropagation();
      const item = e.target.closest('.reader-menu-item');
      if (!item) return;
      const cfg = MENUS[menu.dataset.kind];
      if (cfg) cfg.apply(item.dataset.v);
      CM.closeReaderMenus();
    });

    // 点顶栏其它位置、画面任意处、或收起整套控件时都关菜单
    document.addEventListener('click', () => { if (openKind) CM.closeReaderMenus(); });

    // 日本漫画模式：真实切换阅读方向；蓝块由 renderReader 同步 .on 类
    const manga = $('#r-manga');
    if (manga) manga.addEventListener('click', e => {
      e.stopPropagation();
      CM.S.dir = CM.S.dir === 'rtl' ? 'ltr' : 'rtl';
      CM.save();
      CM.renderReader(false);
      CM.closeReaderMenus();
    });
  };
})();
