/* scrollbar.js —— 左右三块内容区共用的覆盖式滚动条。

   三块内容（书架 / 设置 / 资源库）各自滚，但不让原生滚动条把内容挤窄
   （原生条已在 base.css 里收成 0 宽），改由这条浮在内容上方的细条显示：
   位置 / 长度按当前滚动容器的实时几何算，按住细条可以直接拖。
   它挂在 #main 上（position:relative），跟着整块转场一起动。

   从 core.js 拆出来是因为它自带一整套拖动状态机与三个监听器，
   和「全局状态 / 设置 / 小工具」那堆东西不是一类。

   依赖：CM.scrollBox()（当前页面的滚动容器）与 CM.reading()（阅读器是否打开），
   两者都在 core.js 里，所以本文件必须排在 core.js 之后加载。
   对外只暴露 CM.syncOverlaySb()（切换页面 / 换层后补一次同步）。 */

/* -------------------------------------------------------- 覆盖式滚动条
   三块内容各自滚，但不让原生滚动条把内容挤窄（原生条已在 base.css 里收成 0 宽），
   改由这条浮在内容上方的细条显示：位置 / 长度按当前滚动容器的实时几何算，
   按住细条可以直接拖。它挂在 #main 上（position:relative），跟着整块转场一起动。 */
(function overlayScrollbar() {
  const CM = window.CM, $ = CM.$;
  let boxEl = null, thumb = null, drag = null;

  function ensure() {
    if (boxEl && boxEl.isConnected) return boxEl;
    const main = $('#main');
    if (!main) return null;
    boxEl = document.createElement('div');
    boxEl.className = 'ol-sb';
    boxEl.setAttribute('aria-hidden', 'true');
    thumb = document.createElement('i');
    boxEl.appendChild(thumb);
    main.appendChild(boxEl);

    thumb.addEventListener('pointerdown', e => {
      const sc = CM.scrollBox();
      if (!sc || !boxEl) return;
      drag = { y: e.clientY, top: sc.scrollTop };
      boxEl.classList.add('is-drag');
      thumb.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    thumb.addEventListener('pointermove', e => {
      if (!drag) return;
      const sc = CM.scrollBox();
      if (!sc || !boxEl) return;
      const range = sc.scrollHeight - sc.clientHeight;
      const track = boxEl.clientHeight - thumb.offsetHeight;
      if (track <= 0) return;
      sc.scrollTop = drag.top + (e.clientY - drag.y) * (range / track);
    });
    const stop = () => { drag = null; if (boxEl) boxEl.classList.remove('is-drag'); };
    thumb.addEventListener('pointerup', stop);
    thumb.addEventListener('pointercancel', stop);
    return boxEl;
  }

  function sync() {
    const main = $('#main');
    const el = ensure();
    if (!el || !main) return;
    const sc = CM.scrollBox();
    const reading = CM.reading && CM.reading();
    if (!sc || reading || sc.classList.contains('hidden')) { el.classList.remove('on'); return; }
    const range = sc.scrollHeight - sc.clientHeight;
    const rect = sc.getBoundingClientRect(), mrect = main.getBoundingClientRect();
    const trackTop = Math.round(rect.top - mrect.top) + 2;
    const trackH = Math.round(rect.height) - 4;
    if (range < 2 || trackH < 40) { el.classList.remove('on'); return; }
    const h = Math.max(28, Math.round(trackH * rect.height / sc.scrollHeight));
    el.style.top = trackTop + 'px';
    el.style.height = trackH + 'px';
    thumb.style.top = Math.round((sc.scrollTop / range) * (trackH - h)) + 'px';
    thumb.style.height = h + 'px';
    el.classList.add('on');
  }
  CM.syncOverlaySb = sync;

  let raf = 0;
  const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; sync(); }); };
  document.addEventListener('scroll', later, true);   // 内层容器滚动（scroll 不冒泡，用捕获）
  // 一次滚动会连发多个 scroll 事件，合并到下一帧算一次 —— 原来每次都同步读几何 + 写四条样式，
  // 在两千多张卡的超长列表里会跟着滚轮事件一起挤主线程。
  window.addEventListener('resize', later);
  // 切页 / 换层 / 重渲染都不改滚动容器的尺寸，统一靠 DOM 变动再补一次同步
  const mo = new MutationObserver(later);
  const main = $('#main');
  if (main) mo.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  const body = document.body;
  if (body) mo.observe(body, { attributes: true, attributeFilter: ['class'] });
  later();
})();

