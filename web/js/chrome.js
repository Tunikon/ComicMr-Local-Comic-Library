// 系统标题栏配色同步。
// 为什么需要这个文件：标题栏是 DWM 画的，界面是 WebView 画的，两边没有共享的样式，
// 而「紧贴标题栏下方那一块」的颜色随状态变化 ——
//   书库界面  #14171d（.content-bar = --toolbar-bg = --sidebar-bg）
//   阅读界面  #000（.reader / .reader-top / 阅读态左栏）
//   浅色主题  #f9f9f9 一档的浅色
// 只在启动刷一次标题栏，就必然有某个状态和它对不上（肉眼就成了一条分界）。
// 这里每当前状态变一次，就把那块的实际颜色算成 #rrggbb 交给外壳，标题栏立刻跟着变。
(() => {
  const api = window.api;
  if (!api || typeof api.setChromeColor !== 'function') return;

  function parse(v) {
    const m = /^rgba?\(([^)]+)\)$/.exec(String(v || ''));
    if (!m) return null;
    const p = m[1].split(',').map(s => parseFloat(s));
    if (p.length < 3 || p.some(n => !isFinite(n))) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function hex(c) {
    return '#' + [c.r, c.g, c.b].map(n => {
      const v = Math.max(0, Math.min(255, Math.round(n)));
      return v.toString(16).padStart(2, '0');
    }).join('');
  }

  // 元素实际呈现出来的底色：自己可能是半透明（浅色主题顶栏是 rgba(255,255,255,.80)），
  // 就沿父链一路叠上去，叠到不透明为止，得到入眼的那一档，而不是把纯白/纯透明报上去。
  function effectiveBg(el) {
    const chain = [];
    let node = el;
    while (node && chain.length < 24) { chain.push(node); node = node.parentElement; }
    let out = { r: 0, g: 0, b: 0 };
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = parse(getComputedStyle(chain[i]).backgroundColor);
      if (!c || c.a <= 0) continue;
      out = {
        r: c.r * c.a + out.r * (1 - c.a),
        g: c.g * c.a + out.g * (1 - c.a),
        b: c.b * c.a + out.b * (1 - c.a),
      };
    }
    return out;
  }

  // 取「紧贴标题栏的那块」的实心色：
  //   书库  → .content-bar
  //   阅读·控件收起（chrome-hidden）→ 阅读画面外围那圈直接顶到窗口上沿
  //   阅读·控件展开 → .reader-top（48px 黑条压在页面上，紧贴标题栏的是它，不是页面）
  // 这三种状态的上沿不是同一个颜色，选错一个就会差 8 个色阶，肉眼刚好能看出来。
  function surface() {
    const body = document.body;
    const reading = body.classList.contains('reading');
    const chromeHidden = body.classList.contains('chrome-hidden');
    let el;
    if (!reading) el = document.getElementById('content-bar');
    else if (chromeHidden) el = document.getElementById('stage') || document.getElementById('reader');
    else el = document.querySelector('.reader-top') || document.getElementById('reader');
    if (!el) el = reading ? document.getElementById('reader') : document.querySelector('.sidebar');
    if (!el) return null;
    return effectiveBg(el);
  }

  let last = '';
  function push() {
    const c = surface();
    if (!c) return;
    const bg = hex(c);
    // 文字按背景亮度选：浅底深字、深底浅字
    const lum = (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
    const fg = lum > 0.6 ? '#101216' : '#eceef2';
    const key = bg + ' ' + fg;
    if (key === last) return;
    last = key;
    api.setChromeColor(bg, fg);
  }

  // 模式切换、主题切换都会改 body / html 的 class 或 data-theme，这里跟着刷
  new MutationObserver(push).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(push).observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme', 'class'],
  });
  // 阅读层自己也可能挂 chrome-hidden / 内联样式，一并盯着
  const readerEl = document.getElementById('reader');
  if (readerEl) {
    new MutationObserver(push).observe(readerEl, { attributes: true, attributeFilter: ['class', 'style'] });
  }
  window.addEventListener('load', push);
  push();
  // 兜底：个别状态只改内联样式、不触发 class 变化，半秒对一次表，颜色没变就不会发消息
  setInterval(push, 500);
})();
