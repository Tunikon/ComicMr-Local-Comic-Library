/* boot.js —— 启动幕布收尾

   首页的第一帧被 #boot 盖着（一块与开屏同色的暗底，见 boot.css），这里只做一件事：
   等书架真的画好了，把这块暗底淡掉。

   「画好了」三个条件：目录树到位且网格/空态已经定稿、首屏那几张封面解码完成、
   暗底至少撑了 MIN_MS（太短会看见封面一张张冒出来）。另有 MAX_MS 兜底
   （接口或图片卡住也不能一直盖着），以及「网格好了但封面慢」时额外多等 IMG_MS 的上限。

   为什么是轮询而不是等 CM.render 回调：脚本顺序上 boot.js 在最后，热启动时
   /api/tree 往往在它解析之前就回来了、render 早就跑过一轮，包 render 会漏掉；
   轮询状态则无论 render 落在前在后都能等到，也不跟 shelf.js 互相耦合。

   节奏：换文档前开屏画面已经淡到黑（main.js 的 fadeSplash），所以这里不做长停，
   封面一解码完就开始淡（300ms），观感是「黑 → 书架浮出来」，不是「黑着等半秒」。 */
(function () {
  const CM = window.CM;
  const boot = document.getElementById('boot');
  if (!boot || !CM) return;

  const MIN_MS = 140;   // 暗底最短撑这么久（短于一次淡出的观感起点）
  const MAX_MS = 2400;  // 绝对兜底
  const IMG_MS = 500;   // 网格已好、封面还没齐时，最多为它多等这么久
  const IV     = 50;    // 轮询间隔
  const t0 = performance.now();
  let done = false, readyAt = 0;

  const grid = document.getElementById('grid');
  const empty = document.getElementById('empty');

  function reveal() {
    if (done) return;
    done = true;
    boot.classList.add('is-out');
    setTimeout(() => boot.remove(), 420);   // 淡出总时长 .30s（见 boot.css），留点余量再摘节点
  }
  // 两帧 rAF 等这次布局落地；窗口被遮住/最小化时 rAF 会被节流，所以再挂一个定时兜底
  function revealSoon() {
    requestAnimationFrame(() => requestAnimationFrame(reveal));
    setTimeout(reveal, 120);
  }

  // 书架这一屏是否已经定稿：有卡片，或者确实是空态（空库 / 没有匹配）
  function shelfReady() {
    if (!CM.TREE) return false;
    return (grid && grid.children.length > 0) || (empty && !empty.classList.contains('hidden'));
  }
  // 首屏封面是否都解码好了：只看落在视口里的那些，屏幕外交给图片自己的 lazy
  function firstScreenReady() {
    const imgs = document.querySelectorAll('#grid img');
    const h = window.innerHeight;
    for (const im of imgs) {
      const r = im.getBoundingClientRect();
      if (r.top > h || r.bottom < 0) continue;
      if (!(im.complete && im.naturalWidth)) return false;
    }
    return true;
  }

  (function tick() {
    if (done) return;
    const el = performance.now() - t0;
    const ok = shelfReady();
    if (ok && !readyAt) readyAt = performance.now();
    const imgOk = ok && firstScreenReady();
    const imgCap = readyAt && performance.now() - readyAt > IMG_MS;
    if ((el >= MIN_MS && ok && (imgOk || imgCap)) || el > MAX_MS) {
      revealSoon();
      return;
    }
    setTimeout(tick, IV);
  })();
})();
