
(function () {
  const CM = window.CM, $ = CM.$;

  const SHOW_DELAY = 90;     // 这么久还没画出来才现身
  const MIN_VISIBLE = 180;   // 现身之后的最短停留
  const MAX_WAIT = 1400;     // 无论如何都不再等下去

  const L = {gen:0, visAt:0, late:0, hard:0, shown:false};

  function elLoad() { return $('#reader-load'); }

  // 「浅底 → 深色笔触」：按阅读器当前背景色的亮度判断，纸色主题也能看清
  function paint(el, name) {
    const nm = $('#rl-name');
    if (nm) nm.textContent = name || '';
    const bg = (getComputedStyle($('#reader')).backgroundColor) || 'rgb(8, 9, 12)';
    el.style.background = bg;
    const rgb = bg.match(/\d+/g) || [];
    const lum = rgb.length >= 3
      ? (+rgb[0] * 299 + +rgb[1] * 587 + +rgb[2] * 114) / 1000 : 0;
    el.classList.toggle('is-light', lum > 150);
  }

  /* 打开一本书后调用（必须在 renderReader 之后，才能拿到首屏的 <img>）。
     本轮用 gen 打标：期间又开了另一本 / 关掉了阅读器，旧的那一轮自动作废。 */
  CM.readerLoad = function (name) {
    const el = elLoad();
    if (!el) return;
    const gen = ++L.gen;
    clearTimeout(L.late); clearTimeout(L.hard);
    L.shown = false;
    el.classList.add('hidden');
    el.classList.remove('is-light');

    let over = false;

    const show = () => {
      if (over || gen !== L.gen || L.shown) return;
      paint(el, name);
      el.classList.remove('hidden');
      L.shown = true;
      L.visAt = performance.now();
    };

    const finish = () => {
      if (over || gen !== L.gen) return;
      over = true;
      clearTimeout(L.late); clearTimeout(L.hard);
      if (!L.shown) return;                 // 从来没现身 → 不补这一下，绝不闪
      const rest = Math.max(0, MIN_VISIBLE - (performance.now() - L.visAt));
      setTimeout(() => {
        if (gen === L.gen) { el.classList.add('hidden'); L.shown = false; }
      }, rest);
    };

    // 90ms 内没就绪才现身
    L.late = setTimeout(() => { if (!over) show(); }, SHOW_DELAY);

    const img = $('#stage img');
    if (img && img.complete && img.naturalWidth) return finish();
    if (img) {
      img.addEventListener('load', finish, {once:true});
      img.addEventListener('error', finish, {once:true});
    }
    L.hard = setTimeout(finish, MAX_WAIT);
  };

  /* 关掉阅读器时立刻撤销（不等最短停留，避免下次打开看到上一轮的尾巴） */
  CM.readerLoadCancel = function () {
    const el = elLoad();
    L.gen++;
    clearTimeout(L.late); clearTimeout(L.hard);
    L.shown = false;
    if (el) el.classList.add('hidden');
    return undefined;
  };
})();
