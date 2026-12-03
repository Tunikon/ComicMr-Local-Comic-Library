/* 左栏「书架首页」那格在取数据时的唯一指示：☰ 图标淡出，原位换成一个「↻」圆弧箭头，原地缓慢自转。
   形状就是左栏图标的同一种画法（lucide 风格的 24 网格描线、`currentColor`、圆头圆角），
   显示 16px 时 `stroke-width:2.3` 换算下来正好 1.53px —— 和旁边那些图标是同一档线宽、同一个白。
   配色在 layout.css 里；**旋转由这里逐帧驱动**（不再用 CSS animation）。

   为什么不用 CSS 无限动画：长时间刷新（扫全库十几秒）时，CSS 动画只能靠浏览器内部的
   累积时间跑，停止那一下 `animation:none` 会把 transform 直接弹回 0°，箭头「啪」地转回正位；
   而且一旦系统开了「减少动画」（prefers-reduced-motion: reduce），CSS 会被整段跳过、箭头根本不转。
   改成 rAF 自己算角度：角度每帧都由 `(now - startAt) % PERIOD` 取模得到，永远在 0~360 之间，
   跑多久都不会漂移；停的时候保留当前角度淡出，不再回正；窗口最小化再回来也能立刻接上相位。

   沿革（别再走回去）：这里先后试过「五颗点横向冲刺」「conic-gradient + mask 的细环」
   「SVG 渐细填充带（彗尾）」。渐细带的细端被抗锯齿摊薄成灰、整圈淡轨道又和它并排成两种颜色，
   观感就是「有杂色、不够实」，所以最终回到「和图标完全同规格的描线图形」。 */
(function (global) {
  const PERIOD = 1100;     // 转一圈的时长（沿用原来的 1.1s 观感）
  const MIN_MS = PERIOD;   // 最短可见：再快的请求也让箭头转满一整圈才熄，观感才稳定

  /* lucide `rotate-cw`：一段 9 半径的主弧（缺口在右上）+ 缺口处那个 L 形箭头。 */
  const SHAPE =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>' +
      '<path d="M23 4v6h-6"/>' +
    '</svg>';

  let count = 0, box = null, host = null, svg = null;
  let shownAt = 0, hideT = 0, raf = 0, startAt = 0, deg = 0;

  function ensure() {
    if (host && host.isConnected && box && box.isConnected && svg) return box;
    host = document.querySelector('.nav-item#btn-home .nav-ico');
    if (!host) return null;
    box = host.querySelector('.nav-load');
    if (!box) {
      box = document.createElement('span');
      box.className = 'nav-load';
      box.setAttribute('aria-hidden', 'true');
      box.innerHTML = SHAPE;
      host.appendChild(box);
    } else if (!box.querySelector('svg')) {
      box.innerHTML = SHAPE;   // 旧版（点阵 / 细环）残留的节点就地升级，不用手动清缓存
    }
    svg = box.querySelector('svg');
    if (svg && deg) svg.style.transform = 'rotate(' + deg.toFixed(2) + 'deg)';
    return box;
  }

  function paint(on) {
    if (!ensure()) return;
    box.classList.toggle('on', on);
    host.classList.toggle('busy', on);   // 图标跟着淡出，把这一格让给箭头
  }

  // 每帧只算角度、只写 transform（不触发排版，走合成层）
  function frame(now) {
    raf = 0;
    if (!svg || !box || !box.classList.contains('on')) return;
    deg = ((now - startAt) % PERIOD) / PERIOD * 360;
    svg.style.transform = 'rotate(' + deg.toFixed(2) + 'deg)';
    raf = requestAnimationFrame(frame);
  }

  function startLoop() {
    if (raf) return;
    // 从当前角度接着转：连着的多段流程不会每次都从 0° 起跳
    startAt = performance.now() - (deg / 360) * PERIOD;
    raf = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    // 停在当前角度淡出，不把 transform 清成 0°：否则箭头会弹回正位那一下很扎眼
  }

  function show() {
    count++;
    if (hideT) { clearTimeout(hideT); hideT = 0; }
    if (!ensure()) return;
    if (!box.classList.contains('on')) {
      paint(true);
      shownAt = performance.now();
      startLoop();
    }
  }

  function off() {
    paint(false);
    stopLoop();
  }

  function hide() {
    count = Math.max(0, count - 1);
    if (count) return;                                   // 还有别的流程在跑，别提前收
    // 实时停止：刷新真的结束就结束，但至少让箭头转满一圈
    const rest = MIN_MS - (performance.now() - shownAt);
    if (rest > 0) {
      if (hideT) clearTimeout(hideT);
      hideT = setTimeout(off, rest);
      return;
    }
    off();
  }

  global.CMNavSpin = Object.freeze({ show, hide, minMs: MIN_MS, periodMs: PERIOD });
})(window);
