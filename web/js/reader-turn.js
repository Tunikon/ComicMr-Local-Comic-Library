/* reader-turn.js —— 翻页：双舞台平移（slideTurn）、瞬时换屏（swapStage）、以及 CM.turn()。

   两条路的共同前提：新屏先画满、图片真的能被画出来（waitPics），再把旧屏撤掉 ——
   「先撤旧屏」就是用户说的「古早浏览器刷新」那种闪一下黑。
   CM.turn(delta) 是唯一入口，进度条 / 键盘 / 点击都走它；连续滚动模式下退化成 CMScroll.step()。

   从 reader.js 拆出来：这里全是「两个舞台怎么交接」的一次性 DOM 编排与动画时序，
   和「配对、适配、进度」互不关心；它唯一需要 reader.js 提供的是 CM.groupOf() 和
   CM.renderReader()，以及全局 CMScroll（scroll.js）。

   对外：CM.turn / CM.swapRender（进度条跳页用）/ CM.cancelTurn（关书时作废在途动画）。 */

(function readerTurn() {
  const CM = window.CM, $ = CM.$;

// 翻页动画的两个入口都在下面：有动画走 slideTurn（双舞台平移），禁用动画走 swapStage
// （同一个双舞台骨架、只是不位移）。两条路都先让新屏画好再撤旧屏，不会有一帧露出底色。
const reduceMotion = () =>
  !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
let slideSeq = 0;

/* 正常翻页动画不变：280ms 位移 + 30ms 撤旧屏。
   连续滑动时（两次翻页指令间隔 < 280ms）改用 140ms 的加速版，正好快 50%；
   第一次翻页仍是正常速度，停下来超过一个动画时长后下一次恢复正常。 */
const SLIDE_DUR = 280;
const SLIDE_CLEAN = 30;
const FAST_FACTOR = 0.5;
let lastTurnAt = 0;
let currentSlide = null;    // { seq, finishNow() }
let handoffPending = null;  // 连续翻页时等待“上一页落位”的一帧
let handoffRaf = 0;

/* 等这几张图**真的能画出来**再回调（decode 成功，或 load/error 收尾）。
   不设「等 200ms 就走」的短超时：图还没到就把旧屏撤掉，露出来的就是阅读器底色，
   看起来正是一闪黑 / 一块空白（服务端首次裁边、大图解码慢时尤其明显）。
   旧屏多停留一会儿没人看得出来，闪一下黑却一定被看见。
   8 秒只是兜底 —— 防止图片彻底卡死把界面永久停在旧屏上。 */
function waitPics(imgs, cb) {
  if (!imgs.length) { cb(); return; }
  let pending = imgs.length, fired = false;
  const done = () => { if (!fired && --pending <= 0) { fired = true; cb(); } };
  imgs.forEach(im => {
    im.loading = 'eager';             // 屏幕外也要立刻取图，别等它进画面
    if (im.dataset && im.dataset.cmPre === '1') { done(); return; }
    const go = () => { if (im.decode) im.decode().then(done).catch(done); else done(); };
    if (im.complete && im.naturalWidth) go();
    else {
      im.addEventListener('load', go, {once:true});
      im.addEventListener('error', done, {once:true});
    }
  });
  setTimeout(() => { if (!fired) { fired = true; cb(); } }, 8000);
}

// 翻页平移：**双舞台**。旧的一屏就是原来那个 #stage 元素，原封不动往一侧退出；
// 新的一屏在它同级新建一个空壳，先在屏幕外待命并画好内容，再跟着一起走一屏的距离。
//
// 为什么推翻重写：以前是「把整层 DOM 克隆一份 + 两层各写 transform」。
// 克隆意味着把旧屏的每一张图重新复制、重新合成，遇到内容重的页会占掉一帧；
// 而新屏那时已经推到屏幕外，中间露出来的就是底色 —— 也就是那种**不是每次都有**的
// 极短暂黑色。双舞台没有任何复制：旧屏始终是那一份已经合成好的元素，不会掉帧；
// 新屏在推出之前先等图片 decode 完成，所以推入过程中也不会带进一块空白。
//
// 位移量固定等于舞台宽度（整屏对整屏），与内容宽、单双页、适应方式、阅读方向都无关。
// 只作用于翻页模式；连续滚动模式翻页是滚动定位，不走这里。
function slideTurn(delta, draw, fast) {
  const oldStage = $('#stage');       // 旧屏：留着，只负责退出
  if (!oldStage) { draw(); return; }
  const seq = ++slideSeq;             // 连按时上一次的收尾不再干扰这一次
  const parent = oldStage.parentElement;
  // 上一次没走完（连按）：丢掉残留层，把当前屏吸附到位，再从头走一遍
  parent.querySelectorAll('[data-pan]').forEach(x => { if (x !== oldStage) x.remove(); });
  oldStage.removeAttribute('data-pan');
  oldStage.style.transition = 'none';
  oldStage.style.transform = '';
  oldStage.id = 'stage';              // 异常兜底后可能落在旧层上，这里统一纠正

  const vw = oldStage.offsetWidth || oldStage.clientWidth || window.innerWidth;
  // ltr 下一页从右推入；rtl 下一页从左推入。返回时两边对调。
  const fromRight = (CM.S.dir === 'rtl') ? delta < 0 : delta > 0;
  const dur = fast ? SLIDE_DUR * FAST_FACTOR : SLIDE_DUR;
  const clean = fast ? SLIDE_CLEAN * FAST_FACTOR : SLIDE_CLEAN;
  const EASE = 'cubic-bezier(.8,0,.2,1)';

  // 新屏空壳：同一套 class（fit-* / rtl 都在里面），先摆到屏幕外那一侧。
  // 把 #stage 这个 id 交给它 —— draw() 内部全部按 $('#stage') 找元素，
  // 这样它填的是新屏，旧屏的内容一个节点都不会被动到。
  const nw = document.createElement('div');
  nw.className = oldStage.className;
  nw.style.transform = `translate3d(${fromRight ? vw : -vw}px,0,0)`;
  nw.style.transition = 'none';
  nw.id = 'stage';
  nw.setAttribute('data-pan', 'in');
  oldStage.removeAttribute('id');
  oldStage.setAttribute('data-pan', 'out');
  parent.appendChild(nw);

  try {
    draw();
  } catch (err) {
    // 画新屏失败：把 id 还给旧屏、撤掉空壳，这一次直接切页，绝不留一个空白台面
    console.error('[slideTurn] draw failed', err);
    nw.remove();
    oldStage.id = 'stage';
    oldStage.removeAttribute('data-pan');
    draw();
    return;
    }
  // 平移时新屏周围也要不透：否则新屏还没走到位的那几帧会把正在退场的旧屏透出来
  nw.style.background = stageBg();

  const state = {
    seq,
    /* 连续翻页时把正在播放的这一页瞬间落到终点：旧层直接撤掉，新屏吸附到 0。
       这不会重播当前这段动画；调用方会在下一帧再开始下一页的加速动画。 */
    finishNow() {
      if (seq !== slideSeq) return;
      slideSeq++;                    // 让旧的 run / cleanup 回调全部失效
      if (currentSlide === state) currentSlide = null;
      const p = nw.parentElement;
      if (p) p.querySelectorAll('[data-pan]').forEach(x => { if (x !== nw) x.remove(); });
      oldStage.remove();
      nw.id = 'stage';
      nw.removeAttribute('data-pan');
      nw.style.transition = 'none';
      nw.style.transform = '';
    }
  };
  currentSlide = state;

  let started = false;
  const run = () => {
    if (started || seq !== slideSeq) return;
    started = true;
    // 两层起点在同一帧落实到布局，过渡时间线才不会错开一帧（错开会让接缝忽宽忽细）
    oldStage.style.transition = 'none';
    oldStage.style.transform = 'translate3d(0px,0,0)';
    nw.style.transition = 'none';
    nw.style.transform = `translate3d(${fromRight ? vw : -vw}px,0,0)`;
    void nw.offsetWidth;
    oldStage.style.transition = `transform ${dur}ms ${EASE}`;
    nw.style.transition = `transform ${dur}ms ${EASE}`;
    requestAnimationFrame(() => {
      if (seq !== slideSeq) return;
      oldStage.style.transform = `translate3d(${fromRight ? -vw : vw}px,0,0)`;
      nw.style.transform = 'translate3d(0px,0,0)';
      setTimeout(() => {
        if (seq !== slideSeq) return;
        oldStage.remove();
        nw.removeAttribute('data-pan');
        nw.style.transition = '';
        nw.style.transform = '';
        if (currentSlide === state) currentSlide = null;
      }, dur + clean);
    });
  };

  // 先等新屏的图真的能画出来再推：图没解好就推，屏幕边缘会先推进来一块空白（闪黑）
  waitPics(Array.prototype.slice.call(nw.querySelectorAll('img'), 0, 2), run);
}

// 新屏空壳必须自带**不透明的底色**：`.stage` 本身是 transparent（底色在 .reader 上），
// 而适应宽度和高度 / 适应高度时页面往往比屏幕小，透明区域会把垫在下面的旧屏透出来，
// 看起来就是新旧两页叠在一起、然后突然变干净 —— 正是「古早浏览器刷新」那种整页重绘感。
// 底色直接取阅读器当前算出来的背景（浅色主题与纯黑不一样，不能写死）。
const stageBg = () => {
  const rd = $('#reader');
  return rd ? getComputedStyle(rd).backgroundColor : 'rgb(8,9,12)';
};

// 瞬时切页（`pageAnim:'off'` 或系统开了「减少动画」）：不播平移，但也不能落下
// 「整块闪一下」的老式刷新感（用户口径：「看起来像古早浏览器刷新」）。所以这里
// 一条多余的视觉动作都不能有，只有三步：
//   ① 新一屏的图在内存里先解码好（离屏，不进画面）；
//   ② 在原位把新屏画满（旧屏垫在下面、同尺寸同位置，所以任何中间态都被挡住看不见）；
//   ③ 等新屏真的完成一次绘制（两个 rAF）再把旧屏摘掉。
// 零位移、不搬 innerHTML；新屏**不加**任何合成层提示（will-change / backface-visibility
// 会把还没光栅化的层提前上屏，正好闪一帧底色）；摘旧屏也绝不早于新屏的那一帧。
function swapStage(draw, done) {
  const oldStage = $('#stage');
  if (!oldStage) { draw(); if (done) done(); return; }
  const parent = oldStage.parentElement;
  // 上一次换屏还没收尾（连按）：先把更早的残留层清掉，只留当前这一屏当垫底
  parent.querySelectorAll('[data-swap]').forEach(x => { if (x !== oldStage) x.remove(); });

  const nw = document.createElement('div');
  nw.className = oldStage.className;      // fit-* / rtl 一起带过来，布局与旧屏完全一致
  nw.id = 'stage';
  nw.setAttribute('data-swap', 'in');
  // 画好之前**不参与显示**：否则新图的像素会提前和旧屏叠在同一屏上，出现一两帧「重影」，
  // 那正是老式刷新那种"画面抖一下"的来源。opacity 只影响显示，不会挡住图片加载。
  nw.style.opacity = '0';
  oldStage.removeAttribute('id');
  oldStage.removeAttribute('data-swap');
  parent.appendChild(nw);                 // 盖在旧屏上面

  try {
    draw();                               // 渲染进新壳；旧屏一个节点都没动
  } catch (err) {
    console.error('[swapStage] draw failed', err);
    nw.remove();
    oldStage.id = 'stage';
    draw();
    if (done) done();
    return;
  }
  // 注意：这里**不要**给新壳补底色。它一开始必须保持透明，垫在下面的旧屏才可见；
  // 底色要等图片真到齐了再补（见下面的 waitPics），否则图还没下载完就先盖住旧屏，
  // 用户按下翻页后会对着几秒钟的纯底色 —— 那正是「古早浏览器刷新」的观感。

  // 图片已经能画了：在**同一帧**里把底子补成不透明、并把旧屏摘掉。
  // 图已解码，这一帧的绘制不需要再等任何资源，所以不会出现「旧屏没了、新屏还没画」的空档；
  // 分成两步（先补底色、隔两帧再摘）反而会多出一个「新图叠在旧图上」的中间态。
  waitPics(Array.prototype.slice.call(nw.querySelectorAll('img'), 0, 2), () => {
    nw.style.opacity = '';
    nw.style.background = stageBg();
    oldStage.remove();
    nw.removeAttribute('data-swap');
    if (done) done();
  });
}
// 进度条 / 键盘跳页也走同一套「先画好新屏再撤旧屏」
CM.swapRender = (draw, done) => swapStage(draw, done);

function turnNow(delta, fast) {
  // 下面这些是「逐屏」的翻页：双页跨页独占 + 相邻两张
  const groups = CM.R.groups || CM.pairGroups();
  const k = CM.groupOf(CM.R.pi, groups);
  const nk = Math.max(0, Math.min(groups.length - 1, k + delta));
  if (nk === k) {
    CM.toast(delta < 0 ? '已经是第一页' : '已经是最后一页');
    return;
  }
  CM.R.lastDir = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  const draw = () => { CM.R.pi = groups[nk][0]; CM.renderReader(false); };
  if (delta === 0) { draw(); return; }
  // 关掉平移动画：走瞬时切页（同样是「先画好新屏再撤旧屏」，不会闪黑）
  if (CM.S.pageAnim === 'off' || reduceMotion()) { swapStage(draw); return; }
  slideTurn(delta, draw, fast);
}

CM.turn = function (delta) {
  if (CM.S.mode === 'scroll') {
    // 条漫没有「翻页」这回事：任何翻屏入口都退化成瞬移一段（无过渡、也不启动长按）。
    // 滚动手感统一在 scroll.js，这里只兜住进度条 / Home / End 这类程序化入口。
    if (CMScroll) CMScroll.step(delta < 0 ? 'prev' : 'next');
    return;
  }
  if (delta === 0) {
    if (!currentSlide && !handoffPending) turnNow(0, false);
    return;
  }

  // 连续滑动：两次翻页指令间隔小于一个正常动画时长，就改用 140ms 加速版。
  const now = performance.now();
  const fast = lastTurnAt > 0 && (now - lastTurnAt) < SLIDE_DUR;
  lastTurnAt = now;

  if (currentSlide || handoffPending) {
    // 上一段动画没结束：先把它瞬间落到终点，让目标页完整存在一帧，
    // 下一帧再开始下一页的加速动画。不是“吸附到一半再重播”。
    if (currentSlide) currentSlide.finishNow();
    handoffPending = { delta, fast };
    if (!handoffRaf) {
      handoffRaf = requestAnimationFrame(() => {
        handoffRaf = 0;
        const p = handoffPending;
        handoffPending = null;
        if (p) turnNow(p.delta, p.fast);
      });
    }
    return;
  }
  turnNow(delta, fast);
};

  // 关书时作废在途的翻页动画：序号一到，所有待执行的回调都自行退出；
  // 再把残留的舞台层摘掉、把当前舞台的位移与过渡吸附回原位 ——
  // 否则下次开书会看见上一次的半个画面叠在下面。
  CM.cancelTurn = function () {
    slideSeq++;
    lastTurnAt = 0;
    if (handoffRaf) { cancelAnimationFrame(handoffRaf); handoffRaf = 0; }
    handoffPending = null;
    currentSlide = null;
    $('#reader').querySelectorAll('[data-pan]').forEach(x => {
      if (x.id === 'stage') {
        x.removeAttribute('data-pan');
        x.style.transition = '';
        x.style.transform = '';
      } else x.remove();
    });
  };
})();
