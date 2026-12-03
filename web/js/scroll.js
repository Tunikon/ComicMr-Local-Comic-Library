/* ---------------------------------------------------------------- 阅读器滚动
   两条硬约束决定了这套写法：
   ① 位移的「落点」必须是原生滚动 —— scrollTop 是真值，滚动条、边界、翻页判定、
      键盘跳页全都建在它上面，不许再另存一份偏移量。
   ② 位移的「过程」不能由主线程逐帧算 —— 主线程一忙（解码 960×1400 的页要 20~36ms、
      布局、GC），任何 rAF 动画都会当场停住，那就是之前反复出现的「顿」。

   所以分成两半（**只对连续滚动模式成立**）：
   - 位移：滚轮事件里直接把 scrollTop 写到目标（同步、精确，一格 120px 一步到位）；
   - 过程：只给视口附近那几页挂一段 **additive transform**（translate +step → 0，135ms
     ease-out）。WAAPI 的 additive 动画由合成线程驱动，主线程卡住它照样在跑；
     多次叠加是各自衰减后求和，所以连发滚轮不会互相打断、也不会掉队。
   代价是 wheel 监听必须 passive:false（要 preventDefault 才能自己落地位移），
   回调里只有几行算术 + 给 2~3 个元素挂动画，微秒级；真卡住的只会是「下一格晚一帧到」，
   而不是整段动画停住。

   **翻页模式不走这一套**：一页能滚的距离本来就不长，跟手没意义，反而容易滚过头误翻页。
   那边只数「滚了几次」——第 1 次从页首直接到底（或从任意位置回到顶），
   已经在那一头了，第 2 次才翻页。

   键盘也是同一套：↑↓ 一次按键只落 0.42 屏，落点照样当场写进 scrollTop（真值不变），
   过程借 glide 做一段 130~300ms 的合成线程短滚。以前是「一帧瞬移 0.8 屏」，看起来就是
   整屏被抽走一块，而且那一帧底部新露出来的区域还没栅格化 —— 于是「很快」和「闪黑条」
   是同一个毛病的两面。长按持续滚动同理：降到 0.55 屏/秒，一帧只走 8px 左右，栅格跟得上。 */

(function () {
  const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);
  const now = () => performance.now();
  const stage = () => document.querySelector('#stage');
  const roomOf = st => st ? Math.max(0, st.scrollHeight - st.clientHeight) : 0;

  /* ---------------------------------------------------------------- 意图游标 */
  const S = {st: null, want: 0, wAt: 0, gestureAt: 0, wPrev: 0, lastMode: '', glideEnd: 0};

  function bind(st) {
    if (S.st === st) return;
    stopGlide();                       // 换舞台了，旧元素上的缓动一律作废
    S.st = st; S.want = st.scrollTop;
    // 手离开滚轮一会儿（拖滚动条 / 键盘 / 跳页）就以真实位置为准
    st.addEventListener('scroll', () => {
      if (now() - S.wAt > 200) S.want = st.scrollTop;
    }, {passive: true});
  }

  /* 「一次滚动」的判定：滚轮是一次动作连发很多事件（间隔几十毫秒），
     同一个动作里的后续事件全部不算次数；间隔超过这个值才算「停住后重新滚」。
     有了它，一次长滚最多滚到底，不会一路数到底再翻页。 */
  const PAGE_GAP = 190;

  /* ---------------------------------------------------------------- 连续滚动的手感常数
     连续滚动（条漫）：一页接一页往下，一本要滚几十格 —— 要「快」，还要越滚越省力。
       speed 1.5：一格 120px 放大到 180px，慢慢看上照样能精确停在想要的位置；
       boost  连发间隔 <110ms 时最多再 +45%（快滚时一格约 260px），长条漫读起来不费手；
       glide  135ms，尾巴削短，一格收得干脆。

     翻页模式不需要手感常数：它不看幅度、只数次数，落地即到底（见 CMScroll.wheel）。 */
  const FEEL_SCROLL = {speed: 1.5, glideMs: 135, ease: 'cubic-bezier(.22,.95,.28,1)', boostIv: 110, boostMax: .45};

  /* ---------------------------------------------------------------- 键盘的手感常数
     一次按键走多远、走多快，是两个独立的事：
       KEY_STEP_R .45 —— 一页在 fit-width 下大约 2~4 屏，一下 0.45 屏既往前推得动，
                        又始终留着上下文（0.8 屏那版每按一下就把半屏内容跳过去，看着晕）；
       STEP_V 1200   —— 位移越大给的时长越长（150~360ms），观感速度恒定，
                        不会出现「全屏时一下甩得更快」；
       HOLD_R .62    —— 长按匀速 0.62 屏/秒（旧版 1.2 屏/秒，等于一秒钟掀过去一屏多）。 */
  const KEY_STEP_R = .45, STEP_V = 1200, STEP_MS = {lo: 150, hi: 360}, HOLD_R = .62;

  /* 正在跑的缓动动画。键盘 / 跳页 / 长按都是「瞬移」，动手之前必须把它们撤掉：
     它们给相邻页留着几十 px 的残量，瞬移一旦发生，那点残量就会在相邻两页之间
     撑出一条黑缝 —— 这就是「按键时偶尔闪一下黑」的来源（只在 wheel 刚滚完
     一个缓动周期内按键才出现，所以是「时不时」）。瞬移本来就不需要过渡，直接撤最对。

     但**只 cancel 还不够**：这些 transform 是去合成线程跑的，cancel() 只是把意图
     交给合成器，真正生效要等下一次提交。如果同一帧里就写完 scrollTop，那一帧会
     「带着旧残量 + 新位置」一起上屏，页间还是闪一条黑缝 —— 这就是为什么同一个毛病
     修好之后还会偶尔复现。所以下面 teleport() 统一做：撤完之后若真有动画被撤掉，
     落点推迟到下一帧再写（16ms，感觉不出来），保证上屏那一帧 transform 已经归零。 */
  const GA = new Set();

  function stopGlide() {
    let n = 0;
    GA.forEach(a => { try { a.cancel(); n++; } catch (e) {} });
    GA.clear();
    return n;
  }

  /* 瞬移统一入口：先撤缓动，必要时把落点挪到下一帧，绝不和残量同帧。
     所有「一步到位」的入口（按键、跳页、翻屏）都必须走这里，不要再自己写 scrollTop。
     连按时后一次瞬移会作废前一次还没落地的 rAF，所以用序号把旧的那次丢掉。 */
  let teleSeq = 0;

  function teleport(st, top) {
    const had = stopGlide();
    const target = clamp(Math.round(top), 0, roomOf(st));
    const my = ++teleSeq;
    const apply = () => {
      if (my !== teleSeq || !st.isConnected) return;
      st.scrollTop = target;
      S.want = st.scrollTop;
      warmAhead(st);
    };
    if (!had) apply();
    else requestAnimationFrame(apply);
  }

  /* 预解码：落点附近那几页如果还没解码，Chromium 会在**绘制时**同步解一张 960×1400 的图
     （20~36ms，那一帧必掉 —— 长按时的「偶尔顿一下」就是它，因为一张图一进画面只会赶上一次）。
     所以把前后各两屏的图先标 eager 再 decode 一遍。
     **旧的判断写反了**：`complete && naturalWidth` 只代表「下载完了」，不代表「解码好了」；
     而浏览器对 decoding=async 的图正是「下载完、留到第一次绘制才解」。所以那行 continue
     等于把真正需要预解码的图全跳过了 —— 现在用一个 data-warm 记号记住「已经排过队」，
     不再靠 complete 判断。只预热这个窗口，不是把整本读进内存。 */
  function warmAhead(st) {
    const top = st.scrollTop, vh = st.clientHeight;
    const lo = top - vh * .5, hi = top + vh * 2;
    const kids = st.children;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k.tagName !== 'IMG') continue;
      const off = k.offsetTop, h = k.offsetHeight;
      if (off + h < lo || off > hi) continue;
      if (k.loading !== 'eager') k.loading = 'eager';
      if (k.dataset.warm === '1') continue;        // 已经排过队，别每次扫都再叫一遍
      k.dataset.warm = '1';
      try { if (k.decode) k.decode().catch(() => {}); } catch (e) { /* 忽略 */ }
    }
  }

  function glide(st, step, dur) {
    if (!step) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const top = st.scrollTop, vh = st.clientHeight;
    /* 先确认「平移之后画面依然被内容盖满」。单页、或文档最头上/最底下时，
       往外一移就会在边缘露出底色（黑带），那还不如硬跳干净。 */
    let minTop = Infinity, maxBottom = -Infinity;
    const kids = st.children;
    for (let i = 0; i < kids.length; i++) {
      const o = kids[i].offsetTop - top, b = o + kids[i].offsetHeight;
      if (o < minTop) minTop = o;
      if (b > maxBottom) maxBottom = b;
    }
    if (step > 0 && minTop + step > 0) return;
    if (step < 0 && maxBottom + step < vh) return;

    const ms = dur || FEEL_SCROLL.glideMs;
    S.glideEnd = now() + ms;        // 长按要等这段跑干净了再接管，不然撤残量会当场弹一下
    const lo = top - vh * .6, hi = top + vh * 1.6;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      const off = k.offsetTop, h = k.offsetHeight;
      if (off + h < lo || off > hi) continue;
      const a = k.animate(
        [{transform: 'translate3d(0,' + step + 'px,0)'}, {transform: 'translate3d(0,0,0)'}],
        {duration: ms, easing: FEEL_SCROLL.ease, composite: 'add'}
      );
      GA.add(a);
      a.onfinish = a.oncancel = () => GA.delete(a);
    }
  }

  /* ---------------------------------------------------------------- 长按持续滚动
     这一段是**逐帧直写 scrollTop**（不需要平滑，匀速就是它该有的样子），所以每帧的主线程
     开销必须接近零，否则一帧被让出去就是肉眼看到的「顿一下」。两处历史坑都在这：
       ① `scrollHeight` / `clientHeight` 是布局读值 —— 写完 scrollTop 再读它们会当场
          强制一次布局（23 张 width:100% 的图，每帧两遍）。改成每 ~100ms 采一次存在 H 里；
       ② 新页进画面时才解码（一张 960×1400 要 20~36ms）—— 那一帧必掉。所以长按期间也
          照滚轮那套预热前两屏，只是按时间节流（100ms 一次，不是每帧）。 */
  const H = {on: false, dir: 'next', raf: 0, last: 0, timer: 0, room: 0, vh: 0, warmAt: 0, st: null, t0: 0};
  const WARM_IV = 100;                                   // 预热 / 采样布局的间隔（ms）
  const HOLD_RAMP = 160;                                 // 起速段：从 0 匀加速到这个档位（ms）

  function holdStop() {
    if (H.timer) clearTimeout(H.timer);
    H.timer = 0; H.on = false;
    if (H.raf) cancelAnimationFrame(H.raf);
    H.raf = 0; H.last = 0; H.st = null;
  }

  function holdFrame(ts) {
    const st = H.st || stage();
    if (!H.on || !st || !st.isConnected || !CM.reading()) { holdStop(); return; }
    /* 起手那一下的短滚还没跑完就先别接管：那时页上还挂着几十 px 的 additive 残量，
       逐帧直写 scrollTop 会把残量一直撑在页面上（那条黑缝）。等它天然归零再走。 */
    if (S.glideEnd > now() + 4) {
      H.raf = requestAnimationFrame(holdFrame);
      return;
    }
    if (ts - H.warmAt > WARM_IV) {                       // 节流：预热 + 重采布局
      H.warmAt = ts;
      H.vh = st.clientHeight;
      H.room = roomOf(st);
      warmAhead(st);
    }
    const dt = H.last ? Math.min(40, ts - H.last) : 16;
    H.last = ts;
    if (!H.t0) H.t0 = ts;
    /* 起速段：前 160ms 从 0 匀加速到目标速度。短滚那一段是 ease-out，收尾速度≈0，
       直接接匀速会是一个速度台阶（看着像「顿一下又走」）；加速上去就接得住了。 */
    const v = Math.max(240, H.vh * HOLD_R) * Math.min(1, (ts - H.t0) / HOLD_RAMP);
    const top = clamp(st.scrollTop + (H.dir === 'next' ? 1 : -1) * v * dt / 1000, 0, H.room);
    st.scrollTop = top;                                  // 长按是匀速，直接写，不加平滑
    S.want = top;
    if (top <= 0 || top >= H.room) { holdStop(); return; }   // 到头就停，别空转
    H.raf = requestAnimationFrame(holdFrame);
  }

  /* 210ms（或等起手短滚收尾，取大者）：短按（一般 100~180ms）不会带出额外位移，
     只有真按住才转成持续滚动。这里**不再 stopGlide()** —— 短滚的尾巴还在跑，
     撤掉会让画面当场弹回几十 px；改成等它跑完（holdFrame 里的 glideEnd 判断兜底）。 */
  function holdBegin(dir) {
    holdStop();
    H.dir = dir;
    const wait = Math.max(210, (S.glideEnd || 0) - now() + 20);
    H.timer = setTimeout(() => {
      H.on = true; H.last = 0; H.warmAt = 0; H.t0 = 0;   // warmAt/t0=0 → 第一帧先预热、起速
      H.st = stage();
      H.raf = requestAnimationFrame(holdFrame);
    }, wait);
  }

  /* ---------------------------------------------------------------- 对外接口 */
  const CMScroll = window.CMScroll = {};

  /* 滚轮，两种模式两套逻辑。

     翻页模式：**只数「手上了几下」，不看幅度**。一页能滚的距离不长（最多一屏出头），
     跟手没有意义，滚多了反而容易滚过头、误翻页。规则三条：
       ① 还没到底 / 到顶 → 这一下直接到底 / 到顶（整页移动，带原生缓动，有惯性感）；
       ② 已经在那一头 → 这一下才翻页（必须停住再滚，不会「滚到底顺手就翻过去」）；
       ③ 同一次动作里的后续事件全部不算次数（间隔 < PAGE_GAP 都并成一下），
          所以一次长滚最多滚到底，绝不会一路数到底再连翻好几页。
     方向只看 deltaY 的符号：一格 120px 也好、一记快滚 600px 也好，都算一下。

     连续滚动：跟手位移 + 快滚加速 + 合成线程 additive 缓动（见文件顶部）。 */
  CMScroll.wheel = function (e) {
    const st = stage();
    if (!st) return;
    bind(st);
    const dx = e.deltaX || 0;
    if (!e.deltaY && dx) return;          // 横向滚轮（Shift+滚轮）交回原生，别抢
    const raw = e.deltaY * (e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? st.clientHeight : 1));
    if (Math.abs(raw) < 3) return;        // 触控板的高频抖动噪声，不参与计数
    S.wAt = now();

    /* ---------------- 翻页模式 ---------------- */
    if (CM.S.mode !== 'scroll') {
      /* 翻页模式下这一整条原生的滚轮位移都不要 —— 包括同一次动作里的后续事件，
         否则浏览器会自己滚掉 120px，状态就乱了。 */
      e.preventDefault();
      const t = now();
      const gap = t - (S.gestureAt || 0);
      S.gestureAt = t;
      /* ③ 「一次滚动」以**手上那一下**为单位：同一次动作里滚轮会连发很多事件
         （间隔几十毫秒），这些全部不计数。间隔超过 PAGE_GAP 才算「停住后重新滚」。
         不这样的话，一次长滚的尾巴会一路数到底 → 翻页 → 再数 → 再翻，一下跳好几页。 */
      if (gap < PAGE_GAP) return;

      const down = raw > 0;
      const r = roomOf(st);
      /* 新页还没落位时（图片高度还是 0）room 会假性等于 0，那一格就会被判成
         「已经在底 → 翻页」，一记回声能把刚翻过来的页又翻过去。等它有高度再计数。 */
      if (r === 0 && !Array.prototype.some.call(st.children, c => c.offsetHeight > 0)) return;
      const atEnd = down ? st.scrollTop >= r - 2 : st.scrollTop <= 2;
      if (!atEnd) {                                  // ① 这一下：一次到底 / 到顶
        const target = down ? r : 0;
        S.want = target;
        if (r > 2 && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
          // 用原生 smooth：一次动作只发一次，没有互相重置的问题，缓动由 Chromium 自己给，
          // 尾巴有「惯性感」；比硬跳舒服，也不会像逐帧插值那样在主线程上抢时间。
          st.scrollTo({top: target, behavior: 'smooth'});
        } else {
          st.scrollTop = target;
        }
        return;
      }
      // ② 已经在那一头：**这一下**算翻页（同一次动作里的后续事件已经被上面挡掉，
      //    所以不会滚到底顺手就翻过去，也不会一下翻好几页）
      const d = CM.arrowDeltas();
      CM.turn(d[down ? 'arrowdown' : 'arrowup']);
      return;
    }
    /* ---------------- 连续滚动 ---------------- */
    if (S.lastMode !== CM.S.mode) { S.lastMode = CM.S.mode; S.wPrev = 0; }
    const ix = now();
    const iv = ix - (S.wPrev || 0);
    S.wPrev = ix;
    const boost = iv < FEEL_SCROLL.boostIv
      ? 1 + FEEL_SCROLL.boostMax * ((FEEL_SCROLL.boostIv - iv) / FEEL_SCROLL.boostIv)
      : 1;
    const dy = raw * FEEL_SCROLL.speed * boost;

    const r = roomOf(st);
    const before = st.scrollTop;
    const next = clamp(before + dy, 0, r);
    const step = next - before;
    if (step) {
      e.preventDefault();
      st.scrollTop = next;
      S.want = next;
      /* 长按持续滚动期间不要再挂缓动：那一段是逐帧直写，残量会一直撑在页上，
         和 new scrollTop 同帧上屏就又成一条黑缝。按住时滚轮直接落，不加缓动。 */
      if (!H.on) glide(st, step);
    }
  };

  /* 连续滚动里的一「步」：落点照旧当场写进 scrollTop（真值不变，滚动条 / 翻页判定全看它），
     过程交给 glide 去合成线程补一段短滚 —— 和滚轮用的是同一套，只是时长按位移换算。
     一步的距离按屏高走（KEY_STEP_R），所以全屏和窗口态的手感一致，不会「全屏时一下甩更远」。 */
  function roll(st, dir) {
    const step = Math.max(140, Math.round(st.clientHeight * KEY_STEP_R));
    const before = st.scrollTop, r = roomOf(st);
    const next = clamp(before + (dir === 'next' ? step : -step), 0, r);
    const d = Math.round(next - before);
    if (!d) return false;
    S.wAt = now();
    st.scrollTop = next;
    S.want = next;
    glide(st, d, clamp(Math.abs(d) / STEP_V * 1000, STEP_MS.lo, STEP_MS.hi));
    warmAhead(st);
    return true;
  }

  // 走一段（条漫里给程序入口用：进度条、Home/End 之类的翻屏），不启动长按
  CMScroll.step = function (dir) {              // dir: 'next' | 'prev'
    const st = stage();
    if (!st) return false;
    holdStop();
    if (CM.S.mode === 'scroll') return roll(st, dir);
    /* 页模式这一下本来就是瞬移，走 teleport：它会先撤掉 wheel 留下的缓动残量，
       必要时把落点推到下一帧，保证不会出现「旧残量 + 新位置」同帧上屏的那一下黑缝。 */
    const step = Math.max(140, Math.round(st.clientHeight * .8));
    teleport(st, st.scrollTop + (dir === 'next' ? step : -step));
    return true;
  };

  // 方向键 / PageUp / PageDown：true = 已经在滚，false = 已经在那一头，让调用方翻页
  CMScroll.key = function (dir, repeat) {       // dir: 'next' | 'prev'
    const st = stage();
    if (!st) return false;

    if (CM.S.mode === 'scroll') {
      if (repeat) {                             // 连发（长按）只是给持续滚动续命
        if (!H.on && !H.timer) holdBegin(dir);
        return true;
      }
      roll(st, dir);                             // 一段适中的距离，短滚过渡，不再一帧瞬移
      holdBegin(dir);                            // 短按就停在这一段；按住才进入匀速
      return true;
    }

    // 页模式：超高页一次到顶 / 到底（瞬移、零过渡），已经在那一头了才让调用方翻页
    holdStop();
    const r = roomOf(st);
    if (r > 2) {
      if (dir === 'next' && st.scrollTop < r - 2) { teleport(st, r); return true; }
      if (dir === 'prev' && st.scrollTop > 2) { teleport(st, 0); return true; }
    }
    return false;
  };

  // 进度条 / 缩略图跳页：条漫里瞬移到目标页顶端（不用 scrollIntoView，它会连带滚别的祖先）
  CMScroll.jumpTo = function (el) {
    const st = stage();
    if (!st) return;
    holdStop(); bind(st);
    teleport(st, el ? el.offsetTop : 0);
  };

  CMScroll.stop = holdStop;
  CMScroll.room = () => roomOf(stage());

  // 松手就停：keyup 必须用捕获阶段，避免被别处的 stopPropagation 吃掉
  document.addEventListener('keyup', e => {
    const act = CM.actionOf && CM.actionOf(CM.keyId(e));
    if (act === 'dirPrev' || act === 'dirNext') holdStop();
  }, true);
  window.addEventListener('blur', holdStop);
})();
