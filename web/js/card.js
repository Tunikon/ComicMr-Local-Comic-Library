/* card.js —— 卡片外观的四个小模块，合并在一个文件里（原来分散在四个文件）。

   四个模块彼此独立、都只往 window.CM 上挂一两个函数，合并后仍是四个独立 IIFE，
   作用域与顺序跟原来完全一样（顺序也不能换：缩略图 URL 要先于用到它的模块）：

     ① 缩略图 URL   CM.thumbVersion / CM.thumbUrl
          /api/thumb 是浏览器长缓存的 JPEG，所有封面图（卡片 / 虚化背景 / 阅读器中央
          小封面 / 底栏册封面）都必须走这里，URL 才会带上 config.py 的 THUMB_VERSION：
          改缩略图算法时把版本号 +1，浏览器缓存与磁盘缓存同时失效。

     ② 卡片小字   CM.metaText
          「未读 / 3 / 26 页 / 12 本漫画」。本数取 bookCount（整棵子树里的单本总数），
          所以「分类 > 子分类 > 单本」这种多层结构不会把 1 个子文件夹错算成 1 本。

     ③ 书堆       CM.stackOpts / CM.stackMarkup
          多本文件夹在封面顶上叠一小段纯色书脊（配色取自 config.py 的 STACK_COLORS，
          起点按节点 id 哈希错开）。层数固定，整排卡片顶边因此齐平。

     ④ 长按倾斜   CM.tiltOpts / CM.tiltCornerAt / CM.initTilt
          在封面四角按住不放整卡倾斜，松手回正；长按后的 click 被吞掉，不会误进下一层。
          事件全部委托在 #grid 上，书架重绘后不用重新绑定。

   样式在 card.css / stack.css / tilt.css；卡片的 DOM 与点击仍归 shelf.js。
   参数都在 config.py，经 /api/tree 的 rules 下发，改完点「重新扫描」即生效。 */

/* 缩略图 URL —— 缩略图 URL 的唯一生成入口（带缓存版本号）。

   为什么需要：/api/thumb 返回的是浏览器长缓存的 JPEG。以前各模块自己拼
   /api/thumb?id=...&w=...&h=...，URL 永远不变，后端换了生成算法后浏览器
   仍会拿 24 小时前的旧图，出现「服务端已经修好、界面黑边还在」。

   现在所有封面图（书架卡片 / 书架虚化背景 / 阅读器中央小封面 / 底栏册封面）
   都必须走 CM.thumbUrl()：URL 自动带上 /api/tree 下发的 config.THUMB_VERSION。
   以后改缩略图算法只需在 config.py 里把版本号 +1，浏览器与磁盘缓存同时失效。

   另外，文件夹右键「重载封面」会给该子树里每个文件夹换一个 nonce（见后端
   store_covers.NONCE）：这里拼进 URL，**封面页 id 没变也能让浏览器重新拉一张**，
   这就是「清掉这一层所有文件夹封面缓存」的前端一半（磁盘那一半由后端删文件）。 */
(function () {
  const CM = window.CM;

  CM.thumbVersion = function () {
    const r = CM.TREE && CM.TREE.rules;
    return (r && r.thumbVersion) || 1;
  };

  /* id 是**封面页 id**（不是节点 id），nonce 由调用方从节点上带下来
     （节点上存的是文件夹自己的失效标记，book / album 节点没有，传空串即可）。 */
  CM.thumbUrl = function (id, w, h, nonce) {
    const tail = nonce ? '&n=' + encodeURIComponent(nonce) : '';
    return '/api/thumb?id=' + encodeURIComponent(id)
      + '&w=' + (w || 260) + '&h=' + (h || 390)
      + '&v=' + CM.thumbVersion() + tail;
  };
})();


(function () {
  const CM = window.CM;

  // pr = CM.progressOf(id)：0 基的已读页序号，<=0 视为未读。
  // 与 shelf.js 里进度条 pct 的判定保持一致（pr > 0 才算读过）。
  // 本数用 bookCount：后端递归统计整棵子树里的单本总数（不是直接子项数），
  // 所以「分类 > 子分类 > 单本」这种多层目录，外层卡片显示的是全部本书，
  // 中间层不会把 1 个子文件夹错算成 1 本。childCount 只作旧树的兜底。
  CM.metaText = function (n, pr) {
    if (!n) return '';
    if (n.hasPages) {
      const total = Math.max(1, n.pageCount || 0);
      const read = Number(pr);
      if (read > 0) {
        const at = Math.min(total, Math.floor(read) + 1);
        return `${at} / ${total} 页`;
      }
      return '未读';
    }
    const books = Number(n.bookCount);
    if (Number.isFinite(books) && books > 0) return `${books} 本漫画`;
    if (n.childCount) return `${n.childCount} 本漫画`;
    return '';
  };
})();


(function () {
  const CM = window.CM;

  const FALLBACK_COLORS = ['#d9a441', '#4d87c4', '#c8544f', '#4f9e73',
                           '#e0dccd', '#8a6bb1', '#d97a3c', '#3f4654'];

  // 全部参数来自 config.py，经 /api/tree 的 rules 下发；改完点「重新扫描」生效
  CM.stackOpts = function () {
    const r = (CM.TREE && CM.TREE.rules) || {};
    const num = (v, dft) => {
      const x = Number(v);
      return Number.isFinite(x) && x > 0 ? x : dft;
    };
    const raw = Array.isArray(r.stackColors) ? r.stackColors : [];
    const colors = raw.filter(c => typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c));
    return {
      enabled: r.stackEnabled !== false,
      min: num(r.stackMinChildren, 1),
      max: Math.min(8, Math.max(2, num(r.stackMaxLayers, 5))),
      colors: colors.length ? colors : FALLBACK_COLORS,
    };
  };

  CM.stackMarkup = function (n) {
    const o = CM.stackOpts();
    const kids = n.children || [];
    // 判定只看「有没有下一级内容」，不看里面装了几本（也不再数递归总本数）：
    //   · 文件夹（kids 非空）→ 一律叠书脊，只装一本也叠，整排卡片的「一摞书」外观才统一；
    //   · 散图相册 / EPUB 单本（kids 为空）→ 单张封面，它们本来就是「可读的一册」。
    // 旧口径是「递归总本数 >= 2」，单本文件夹因此没有书脊，夹在书堆中间很突兀。
    const count = kids.length;
    if (!o.enabled || count < o.min) {
      return {html:'', stacked:false, layers:0, items:kids.length};
    }

    // 层数固定，不随「下面有几本」变化：所有多本文件夹都叠出同样的层数，
    // 整排卡片的顶边因此完全齐平（这是外观统一的关键）。
    // 具体数量只体现在颜色和「比单本高出一截」这件事上，不再用层数去标数量。
    const layers = Math.min(8, Math.max(2, o.max));
    // 每层 3px 步进 + 2px 余量，与 stack.css 的 --stack-step 保持一致
    const h = layers * 3 + 2;

    // 用节点 id 决定配色起点：同一张卡片每次渲染颜色一致，不同卡片错开
    let seed = 0;
    const id = String(n.id || '');
    for (let k = 0; k < id.length; k++) seed = (seed * 31 + id.charCodeAt(k)) >>> 0;
    const start = seed % o.colors.length;

    let html = '';
    for (let j = 0; j < layers; j++) {
      const si = layers - 1 - j;          // 0 = 最贴封面的最下层，越大越靠上越窄
      const color = o.colors[(start + j) % o.colors.length];
      html += `<i style="--si:${si};--sj:${j};background-color:${color}"></i>`;
    }
    return {
      html: `<span class="stack" style="--stack-h:${h}px" aria-hidden="true">${html}</span>`,
      stacked: true, layers: layers, items: kids.length, h: h
    };
  };
})();

/* 长按倾斜 —— 长按封面四角的整卡倾斜 + 拦截图片拖拽。
   只挂在 #grid 上做事件委托，书架重绘（innerHTML 重写）后不需要重新绑定。

   规则：在封面四个角落按住不放 >= TILT_LONG_PRESS_MS 时，整张卡片朝那个方向倾斜；
        松开立刻回正。短按仍是正常的进入文件夹 / 阅读，长按松手后的 click 会被吞掉，
        不会误打开。非角落区域按下完全不介入。
   拖拽：draggable=false（shelf.js 已加） + -webkit-user-drag:none（tilt.css）
        + 这里阻止 dragstart，长按拖动不会把封面图片拉出一个幽灵图。 */
(function () {
  const CM = window.CM;
  const FALLBACK = {press:320, angle:9, corner:0.32};

  CM.tiltOpts = function () {
    const r = (CM.TREE && CM.TREE.rules) || {};
    const num = (v, dft, lo, hi) => {
      const x = Number(v);
      return Number.isFinite(x) && x > 0 ? Math.min(hi, Math.max(lo, x)) : dft;
    };
    return {
      press: num(r.tiltLongPressMs, FALLBACK.press, 80, 3000),
      angle: num(r.tiltAngleDeg, FALLBACK.angle, 2, 30),
      corner: num(r.tiltCornerRatio, FALLBACK.corner, 0.10, 0.49),
    };
  };

  const TILT_CLASSES = ['tilt-nw', 'tilt-ne', 'tilt-sw', 'tilt-se'];
  let press = null;          // {card, dir, timer, long}
  let suppressClick = false;
  let suppressTimer = null;

  // 判定按下点落在封面的哪个角落（以 .cover 的矩形为准，标题区不算）
  CM.tiltCornerAt = function (card, x, y) {
    const cover = card.querySelector('.cover');
    if (!cover) return null;
    const r = cover.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const c = CM.tiltOpts().corner;
    const dx = x - r.left, dy = y - r.top;
    const nearL = dx <= r.width * c;
    const nearR = dx >= r.width * (1 - c);
    const nearT = dy <= r.height * c;
    const nearB = dy >= r.height * (1 - c);
    if (!(nearL || nearR) || !(nearT || nearB)) return null;
    return (nearT ? 'n' : 's') + (nearL ? 'w' : 'e');
  };

  function syncAngle() {
    document.documentElement.style.setProperty('--tilt-a', CM.tiltOpts().angle + 'deg');
  }

  function armSuppress() {
    suppressClick = true;
    clearTimeout(suppressTimer);
    // 兜底：万一长按后没有派发 click（例如拖到外面松手），别让下一次点击被吞
    suppressTimer = setTimeout(() => { suppressClick = false; }, 700);
  }

  function endPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press.card.classList.remove(...TILT_CLASSES);
    press = null;
  }

  CM.initTilt = function () {
    const grid = document.getElementById('grid');
    if (!grid || grid.dataset.tiltBound) return;
    grid.dataset.tiltBound = '1';
    syncAngle();

    grid.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;                  // 只认主键，右键不介入
      // 多选态里按住拖动是「扫选一片」（见 select-mode.js），四角倾斜在这里让位：
      // 否则在卡片角落按住刚起手拖，卡片先歪一下，扫选的起点也被搅乱。
      if (CM.selectOn && CM.selectOn()) return;
      const card = e.target.closest && e.target.closest('.card');
      if (!card) return;
      const dir = CM.tiltCornerAt(card, e.clientX, e.clientY);
      if (!dir) return;                            // 非角落：完全不介入
      endPress();
      syncAngle();                                // config.py 改过也能即时生效
      const o = CM.tiltOpts();
      const state = {card: card, dir: dir, timer: null, long: false};
      state.timer = setTimeout(() => {
        state.long = true;
        state.card.classList.remove(...TILT_CLASSES);
        state.card.classList.add('tilt-' + state.dir);
        armSuppress();
      }, o.press);
      press = state;
    });

    // 松开 / 取消 / 离开网格 / 窗口失焦都立刻回正
    ['pointerup', 'pointercancel'].forEach(t =>
      window.addEventListener(t, endPress));
    grid.addEventListener('pointerleave', endPress);
    window.addEventListener('blur', endPress);

    // 长按松手后会紧跟着一个 click，吞掉它，避免误进文件夹或误开阅读器
    grid.addEventListener('click', e => {
      if (!suppressClick) return;
      suppressClick = false;
      clearTimeout(suppressTimer);
      e.preventDefault();
      e.stopPropagation();
    }, true);

    // 双保险：任何从卡片内发起的原生拖拽都直接取消
    document.addEventListener('dragstart', e => {
      const t = e.target;
      if (t && t.closest && t.closest('.card')) e.preventDefault();
    }, true);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', CM.initTilt);
  } else {
    CM.initTilt();
  }
})();
