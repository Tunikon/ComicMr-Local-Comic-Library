/* flip.js —— 全屏转场：FLIP（First-Last-Invert-Play，共享元素过渡）

   思路：不掩盖「排版密度变化」，而是让它连续起来。
   窗口态书架是 6 列、满屏是 13 列，两者之间没有任何几何连续性，所以「缩放/淡出淡入/压暗」
   这类做法必然露破绽（缩过头、黑帧、重影、卡顿）。FLIP 的做法是：
     1) 切换前把每个要跟的元件（封面卡片 / 阅读器页图）的 rect 记下来（first）；
     2) 窗口一次换形态，布局落到最终态（last）；
     3) 在「新尺寸的第一帧」里同步测新 rect，立刻写反向 transform（invert），
        这样第一帧上屏的几何和切换前逐像素相同，看不到「终态闪一下」；
     4) 下一帧统一动画到单位矩阵（play），transform 走合成线程，全程零重排。

   时序上的坑（踩过）：不能等 resize 事件 —— Chromium 会先用新尺寸画一帧，
   事件往往排在这次绘制之后，等它到了再补几何就已经闪过一帧终态了。
   所以这里用 rAF 逐帧盯 innerWidth / innerHeight，尺寸一变就在同一帧里补。

   首帧与旧布局重合、末帧与新布局重合，中间是插值 —— 所以不可能出现「先缩过头再回正」，
   也不可能出现黑帧或重影。观感是「书架自己重新排布、顺势铺满屏幕」。

   两个必须配套的点：
     · 滚动对齐：换形态后 scrollTop 对应的内容会变，先把切换前第一张可见卡片对齐回原来的
       相对位置，再测 last，否则整排卡片会窜一段；
     · 转场期禁 hover：body 挂 .is-flipping，卡片暂时不吃鼠标，避免悬停态打断动画。

   边界：当前视图没有可跟的元件（设置页 / 库管理页 / 空书架 / 加载中）就什么都不做，
   直接换形态 —— 那些界面本来也没有密度变化，硬加动画反而是多余的。
*/
(function () {
  const CM = window.CM, api = window.api;
  if (!CM || !api || typeof api.toggleFullscreen !== 'function') return;

  const DUR = 380;                              // 收拢时长
  const EASE = 'cubic-bezier(.22,.61,.16,1)';   // 起手快、收尾稳
  const WATCH_MAX_MS = 600;                     // 盯尺寸变化的时长上限（窗口本来就不变时兜底收尾）

  let busy = false;
  let pending = null;
  let guard = 0;

  const $ = s => document.querySelector(s);
  const open = el => !!el && !el.classList.contains('hidden');

  // 要跟的元件：书架卡片（按 data-id）+ 阅读器页图（按序）
  function collect() {
    const out = [];
    if (open($('#shelf-wrap'))) {
      const grid = $('#grid');
      if (grid) {
        for (const c of grid.children) {
          const id = c.dataset && c.dataset.id;
          if (id) out.push({ key: 'c:' + id, el: c });
        }
      }
    }
    if (open($('#reader'))) {
      const stage = $('#stage');
      if (stage) stage.querySelectorAll('img').forEach((im, i) => out.push({ key: 'p:' + i, el: im }));
    }
    return out;
  }

  // 记 first：每个元件的视口矩形 + 书架滚动锚点（第一张可见卡片相对滚动容器的偏移）
  function snapshot() {
    const items = [];
    for (const it of collect()) {
      const r = it.el.getBoundingClientRect();
      if (!r.width || !r.height) continue;      // 还没排上（隐藏 / 未布局）
      items.push({ key: it.key, el: it.el, x: r.left, y: r.top, w: r.width, h: r.height });
    }
    let anchor = null;
    const sc = $('#shelf-wrap');
    if (open(sc)) {
      const sr = sc.getBoundingClientRect();
      for (const it of items) {
        if (it.key.slice(0, 2) !== 'c:') continue;
        if (it.y + it.h > sr.top + 2 && it.y < sr.bottom - 2) {
          anchor = { key: it.key, rel: it.y - sr.top };
          break;
        }
      }
    }
    /* 连续滚动模式还得记「看的是哪一页、看到这一页的几分之几」：
       全屏一开一关，页图尺寸翻倍/减半，同一串 scrollTop 数字指向的已经不是同一张图了
       （实测 36116 在窗口态落在第 21 页，全屏后同一串数字落到第 11 页 —— 用户看到的就是
       「一进全屏就跳回前面」，退出又跳回来）。所以换形态前记成「页 + 页内比例」，
       换完按新尺寸折回 scrollTop，再测 last，FLIP 的落点才和肉眼承接得上。 */
    let view = null;
    const stp = $('#stage');
    if (open($('#reader')) && stp && stp.classList.contains('scroll')) {
      const sr = stp.getBoundingClientRect();
      for (const it of items) {
        if (it.key.slice(0, 2) !== 'p:') continue;
        if (it.y + it.h > sr.top + 2 && it.y < sr.bottom - 2) {
          view = { key: it.key, ratio: (sr.top - it.y) / it.h };
          break;
        }
      }
    }
    return { items, anchor, view };
  }

  let live = [];

  function clean() {
    for (const rec of live) {
      const { el } = rec;
      el.getAnimations().forEach(a => a.cancel());
      el.style.transform = rec.tf;
      el.style.transformOrigin = rec.tg;
      el.style.willChange = rec.wc;
      rec.tf = rec.tg = rec.wc = '';
    }
    live = [];
    document.body.classList.remove('is-flipping');
    busy = false;
  }

  /* 反向姿态（invert）：origin 0 0，把「新布局的矩形」映射回「切换前的矩形」。
     配合下一帧 animate 到单位矩阵，首帧与旧画面逐像素重合、末帧与新布局逐像素重合。 */
  const pose = (it, nr) => {
    const sx = it.w / nr.width, sy = it.h / nr.height;
    const dx = it.x - nr.left, dy = it.y - nr.top;
    return {
      sx, sy, dx, dy,
      from: `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`,
    };
  };

  function play(snap) {
    // ① 让布局先落到最终态（列数 / 双页整组高度）—— 我们自己调，不等 RO 和 resize 监听
    if (CM.fitCardGaps) CM.fitCardGaps();
    if (open($('#reader')) && CM.fitSpread) CM.fitSpread();

    // ② 书架滚动对齐：把锚定卡放回原来的相对位置，再测 last
    const sc = $('#shelf-wrap');
    if (snap.anchor && open(sc)) {
      const it = snap.items.find(x => x.key === snap.anchor.key);
      if (it && it.el.isConnected) {
        const sr = sc.getBoundingClientRect();
        const rel = it.el.getBoundingClientRect().top - sr.top;
        const d = rel - snap.anchor.rel;
        if (Math.abs(d) > 0.5) sc.scrollTop = Math.max(0, sc.scrollTop + d);
      }
    }

    // ②′ 连续滚动同理：把「页 + 页内比例」按新尺寸折回 scrollTop（页高翻倍就翻倍）
    if (snap.view) {
      const stp = $('#stage');
      const it = snap.items.find(x => x.key === snap.view.key);
      if (stp && it && it.el.isConnected) {
        const sr = stp.getBoundingClientRect(), ir = it.el.getBoundingClientRect();
        const want = -snap.view.ratio * ir.height;      // 这一页顶端该落在视口上方的位置
        const d = (ir.top - sr.top) - want;
        if (Math.abs(d) > 0.5) stp.scrollTop = Math.max(0, stp.scrollTop + d);
      }
    }

    // ③ 逐元件算反向 transform（invert）
    const vh = innerHeight;
    const eps = 0.5;
    const plan = [];
    for (const it of snap.items) {
      if (!it.el.isConnected) continue;
      const nr = it.el.getBoundingClientRect();
      if (!nr.width || !nr.height) continue;
      // 切换前后都在视野外的，不参与（视口上下各多留一屏，边缘动画不穿帮）
      if (nr.bottom < -vh && it.y + it.h < -vh) continue;
      if (nr.top > vh * 2 && it.y > vh * 2) continue;
      const inv = pose(it, nr);
      if (Math.abs(inv.dx) < eps && Math.abs(inv.dy) < eps &&
          Math.abs(inv.sx - 1) < .004 && Math.abs(inv.sy - 1) < .004) continue;
      plan.push({
        el: it.el,
        from: inv.from,
        tf: it.el.style.transform,
        tg: it.el.style.transformOrigin,
        wc: it.el.style.willChange,
      });
    }

    if (!plan.length) { clean(); return; }

    live = plan;
    document.body.classList.add('is-flipping');

    // ④ 挂上反向姿态（同帧生效，第一帧上屏的就是旧几何），下一帧再开始放
    const applied = plan.map(rec => {
      rec.el.style.transformOrigin = '0 0';
      rec.el.style.willChange = 'transform';
      rec.el.style.transform = rec.from;
      return rec;
    });

    requestAnimationFrame(() => {
      if (!live.length) return;
      let left = applied.length;
      const step = () => { if (--left <= 0) clean(); };
      for (const rec of applied) {
        const anim = rec.el.animate(
          [{ transform: rec.from }, { transform: 'none' }],
          { duration: DUR, easing: EASE, fill: 'forwards' }
        );
        anim.onfinish = step;
      }
      clearTimeout(guard);
      guard = setTimeout(clean, DUR + 150);     // 动画被打断也要收尾
    });
  }

  /* 两个入口，谁先到谁先补：
     · resize 事件在同一帧的事件阶段就派发，比 rAF 更早，能赶在这一次绘制之前补完；
     · 万一事件被延后（Chromium 实测有时排在绘制之后），还有逐帧盯 innerWidth 的 watcher 兜住。 */
  window.addEventListener('resize', () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    clearTimeout(guard);
    play(p);
  }, true);

  CM.fsToggle = async function (want) {
    if (busy) return want;
    busy = true;

    const snap = snapshot();
    pending = snap;

    if (want) {
      if (await api.isFullscreen()) { pending = null; busy = false; return true; }
      api.toggleFullscreen(true);
    } else {
      if (!(await api.isFullscreen())) { pending = null; busy = false; return false; }
      api.fsRestore();
    }

    /* 用逐帧盯尺寸变化，而不是等 resize 事件：
       Chromium 会在「新尺寸的第一帧」先把新布局画出去，resize 事件往往排在这次绘制之后，
       等事件到了再补几何，就已经闪过一帧终态了。rAF 回调在同一帧里排在布局/绘制之前，
       所以只要在这一帧里先重算列数、再量 rect、再写反向 transform，第一次上屏就是旧几何。 */
    const w0 = innerWidth, h0 = innerHeight, t0 = performance.now();
    const watch = () => {
      if (!pending) return;
      if (innerWidth !== w0 || innerHeight !== h0) {
        const p = pending; pending = null;
        play(p);
        return;
      }
      if (performance.now() - t0 > WATCH_MAX_MS) {        // 尺寸没变（窗口本来就铺满）也要收尾
        const p = pending; pending = null;
        play(p);
        return;
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);

    return want;
  };
})();
