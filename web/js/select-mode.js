
(function () {
  const CM = window.CM;
  const $ = s => document.querySelector(s);

  let on = false;
  const sel = new Set();

  const btn = () => $('#ct-select');

  function paintCards() {
    // Set 的迭代顺序 = 插入顺序，所以 map 里的值就是「第几个选中的」
    const order = new Map([...sel].map((id, i) => [id, i + 1]));
    document.querySelectorAll('#grid .card').forEach(c => {
      const n = order.get(c.dataset.id) || 0;
      c.classList.toggle('is-selected', !!n);
      if (n) c.dataset.seln = String(n);
      else delete c.dataset.seln;
    });
  }

  function paintBtn() {
    const b = btn();
    if (!b) return;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  /* ---------------------------------------------------------------- 对外接口 */
  CM.selectOn = () => on;
  CM.selectIds = () => [...sel];
  CM.selectCount = () => sel.size;
  /* 选择集变化的统一出口（阶段 159）：卡片点击 / 扫选都会在改完 sel 并贴完选中态后调一次；
     pins.js 用它做「指定排序」编辑态的实时锁定。扫选期间传 sweeping:true，让订阅方先只更新
     锁定数据、等松手再重排网格，避免卡片在指针底下边扫边跳。 */
  CM.onSelectChanged = null;
  function notifySelect(meta) {
    if (typeof CM.onSelectChanged !== 'function') return;
    try { CM.onSelectChanged(meta || {}); } catch (e) { console.error(e); }
  }

  // 勾 / 取消勾某一本（多选态外调用无效；节点不存在也忽略）
  // 数据源用 CM.nodeOf：回收站里的卡是伪节点（不在 CM.TREE.nodes 里），也要能勾。
  CM.toggleSel = function (id) {
    if (!on) return;
    const n = CM.nodeOf ? CM.nodeOf(id) : (CM.TREE && CM.TREE.nodes && CM.TREE.nodes[id]);
    if (!n) return;
    if (sel.has(id)) sel.delete(id);
    else sel.add(id);
    paintCards();
    notifySelect({ source: 'toggle' });
  };

  // 只清空勾选、不退出多选模式：指定排序退出时用它把编辑态的选择收干净
  CM.clearSel = function () {
    if (!on) return;
    sel.clear();
    paintCards();
    notifySelect({ source: 'clear' });
  };

  CM.setSelectMode = function (v) {
    on = !!v;
    // 退出多选态时顺手把正在拖的选择框收掉（扫选状态见本文件下半段）
    if (!on) { if (sweep) endSweep(); sel.clear(); }
    paintCards();
    paintBtn();
    // 多选态给整页挂一个类：顶栏在多选态里把「排序 / 筛选 / 全屏」这三组收起来，
    // 空出来的位置留给「多选之后的批量动作」（见 toolbar.css 的 body.select-mode 段）。
    document.body.classList.toggle('select-mode', on);
  };

  CM.toggleSelect = function () { CM.setSelectMode(!on); };
  CM.clearSelect = function () { if (on) CM.setSelectMode(false); };

  /* ---------------------------------------------------------------- 扫选（按住拖过一片 = 批量勾上 / 批量取消）
     多选态里勾一批书最省事的办法：按住左键在网格上拖过去，**扫到的卡片直接改勾选状态**
     （按追加顺序编号 1、2、3…，与一张张点击的口径完全一致）。

     两个方向，靠**起手那张卡**来定，拖出阈值那一刻定死：
       · 起手点在**没选中**的卡上，或落在空白处 → 这一趟「批量勾上」（扫到的都进选中集）；
       · 起手点在**已经选中**的卡上 → 这一趟「批量取消」（扫到的已选项全部摘掉，
         没选中的扫过去不动）。同一条手势既能成批加也能成批减，还能接着上一批反着扫。

     判定看的是「起点到当前点围成的矩形」与卡片矩形是否相交，不是鼠标轨迹本身：
     手快划过一整排时中间那几张不会因为 pointermove 太稀被漏掉。这个矩形**只用来判命中、
     不画到界面上**（用户不要那圈选择框，嫌影响观感）：反馈全靠被扫中的卡片自己亮起来、
     带上序号。拖出 SWEEP_MIN 像素才算「扫」，没拖出去就松手仍是原来的一次点击
     （点一下勾 / 取消勾），两种手势互不干扰。

     松手后浏览器还会补一次 click（落在最后那张卡上），必须吞掉，否则刚扫完的最后一张
     会被当成「再点一下」又翻回去 —— 见本段末尾的 eatClick。

     贴住内容区上下边缘时自己滚（按时间算，约 720px/s），滚完重算卡片坐标再判一次，
     一屏装不下的列表才能一路扫下去。出口：pointerup / pointercancel / 窗口失焦 /
     退出多选态（Esc、返回、换层）都立刻收状态。 */
  const SWEEP_MIN = 5;          // 拖出这么多像素才算「扫」而不是「点」
  const SWEEP_EDGE = 72;        // 距内容区上下边多少像素内开始自己滚
  const SWEEP_V = 720;          // 自己滚的速度（像素 / 秒），越贴边越快，到边是满速
  const SWEEP_CAP = 40;         // 单帧位移上限：卡一下（dt 被夹到 60ms）也不会猛窜一段

  let sweep = null;             // { pid, sx, sy, x, y, moved, t }（t = 上一帧时间，算自动滚的位移）
  /* 一条 rAF 链：贴边自动滚的时候这一帧做完直接排下一帧，指针一动又排一次。
     链号**只在决定「还要不要继续」时才归零**（不是每帧开头归零）——否则同一帧里进来的
     scroll 事件会看见 0 再排一条，两条链一叠，滚速就翻倍往上叠。 */
  let rafChain = 0;
  let eatClick = false, eatTimer = 0;

  const wrapOf = () => document.getElementById('shelf-wrap');

  // 起点 → 当前点围出的矩形（视口坐标，只用于命中判定）。当前点夹进内容区，
  // 这样鼠标划到顶栏 / 左栏上时判定范围也不会跟着跑出去。
  // **不往界面上画这个框**（用户要求：拖的时候出现矩形框影响观感）——
  // 反馈全靠被扫到的卡片自己亮起来、带上序号。
  function sweepRect() {
    if (!sweep) return null;
    const w = wrapOf();
    let x = sweep.x, y = sweep.y;
    if (w) {
      const r = w.getBoundingClientRect();
      x = Math.min(Math.max(x, r.left), r.right);
      y = Math.min(Math.max(y, r.top), r.bottom);
    }
    return {
      l: Math.min(sweep.sx, x), r: Math.max(sweep.sx, x),
      t: Math.min(sweep.sy, y), b: Math.max(sweep.sy, y)
    };
  }

  // 把落在框里的卡片按当前模式并进 / 移出选中集（勾上时按 DOM 顺序追加，编号就是视觉顺序）
  function applyInRect(q) {
    if (!q || !sweep) return;
    const rm = sweep.mode === 'rm';
    let changed = false;
    document.querySelectorAll('#grid .card').forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.right < q.l || r.left > q.r || r.bottom < q.t || r.top > q.b) return;
      const id = c.dataset.id;
      if (!id || !CM.nodeOf(id)) return;
      if (rm) {
        if (!sel.has(id)) return;
        sel.delete(id);
        changed = true;
      } else {
        if (sel.has(id)) return;
        sel.add(id);
        changed = true;
      }
    });
    if (changed) {
      paintCards();
      notifySelect({ source: 'sweep', sweeping: true });
    }
  }

  function sweepFrame() {
    if (!sweep) { rafChain = 0; return; }
    // 位移按「时间」算而不是「每帧多少像素」：这台机器的 rAF 不受 vsync 限制时
    // 能跑到 200fps，按帧算就会快到 3 倍；rAF 回调带的那个时间戳在这儿也对不上
    // 真实间隔（实测按它算会一直算出 20ms），所以统一用 performance.now()。
    // dt 上限 60ms：卡顿一下也不会猛地窜出去。
    const now = performance.now();
    const dt = sweep.t ? Math.min(60, Math.max(0, now - sweep.t)) : 16.7;
    sweep.t = now;
    const q = sweepRect();
    applyInRect(q);
    // 贴近上下边缘就自己滚；滚完卡片坐标全变了，所以下一帧再判一遍
    const w = wrapOf();
    if (!w) { rafChain = 0; return; }
    const r = w.getBoundingClientRect();
    let k = 0;
    if (sweep.y < r.top + SWEEP_EDGE) k = -Math.min(1, (r.top + SWEEP_EDGE - sweep.y) / SWEEP_EDGE);
    else if (sweep.y > r.bottom - SWEEP_EDGE) k = Math.min(1, (sweep.y - (r.bottom - SWEEP_EDGE)) / SWEEP_EDGE);
    if (!k) { rafChain = 0; return; }
    let dy = SWEEP_V * (dt / 1000) * k;
    dy = Math.max(-SWEEP_CAP, Math.min(SWEEP_CAP, dy));
    const before = w.scrollTop;
    w.scrollTop = before + dy;
    // 还滚得动就自己排在下一帧；到底了 / 到顶了就收链，指针一动会再排一次
    rafChain = (w.scrollTop !== before) ? requestAnimationFrame(sweepFrame) : 0;
  }

  function scheduleSweep() {
    if (!sweep || !sweep.moved || rafChain) return;
    rafChain = requestAnimationFrame(sweepFrame);
  }

  function endSweep() {
    const moved = !!(sweep && sweep.moved);
    if (rafChain) cancelAnimationFrame(rafChain);
    rafChain = 0;
    sweep = null;
    document.body.classList.remove('is-sweeping');
    // 扫选期间只更新了选择集，这里补一次「结束」通知：订阅方（pins.js）收到后再重排网格
    if (moved) notifySelect({ source: 'sweep-end', sweeping: false });
    return moved;
  }

  function onSweepDown(e) {
    if (!on || e.button !== 0) return;
    // 内容区右侧那条覆盖式滚动条（scrollbar.js）自己处理拖动，不掺和
    if (e.target.closest && e.target.closest('.ol-sb')) return;
    eatClick = false;
    clearTimeout(eatTimer);
    // 起手那张卡：拖起来之后靠它决定这一趟是「批量勾上」还是「批量取消」
    const card = e.target.closest && e.target.closest('.card');
    const startId = (card && card.dataset.id) || null;
    sweep = {pid: e.pointerId, sx: e.clientX, sy: e.clientY,
             x: e.clientX, y: e.clientY, moved: false, t: 0,
             startId: startId, mode: 'add'};
  }

  function onSweepMove(e) {
    if (!sweep || e.pointerId !== sweep.pid) return;
    sweep.x = e.clientX;
    sweep.y = e.clientY;
    if (!sweep.moved) {
      const dx = sweep.x - sweep.sx, dy = sweep.y - sweep.sy;
      if (Math.sqrt(dx * dx + dy * dy) <= SWEEP_MIN) return;
      sweep.moved = true;
      // 起手那张已经选中 → 这一趟扫的是「批量取消」；否则（含空白处起手）是「批量勾上」。
      // 只在拖起来那一刻定一次，拖到一半不会因为扫到的卡片状态变了而反复翻。
      sweep.mode = (sweep.startId && sel.has(sweep.startId)) ? 'rm' : 'add';
      document.body.classList.add('is-sweeping');
      // 拖起来之后才抢指针：早一步抢，卡片就收不到那次 click，点一下勾选会失效
      const w = wrapOf();
      try { if (w) w.setPointerCapture(sweep.pid); } catch (_) {}
    }
    scheduleSweep();
  }

  function onSweepUp(e) {
    if (!sweep || e.pointerId !== sweep.pid) return;
    if (endSweep()) {
      // 松手后那一次 click 落在网格上就吞掉（捕获阶段拦在卡片之前）
      eatClick = true;
      clearTimeout(eatTimer);
      eatTimer = setTimeout(() => { eatClick = false; }, 500);
    }
  }

  function initSweep() {
    const w = wrapOf();
    if (!w || w.dataset.sweepBound) return;
    w.dataset.sweepBound = '1';
    w.addEventListener('pointerdown', onSweepDown);
    window.addEventListener('pointermove', onSweepMove);
    window.addEventListener('pointerup', onSweepUp);
    window.addEventListener('pointercancel', onSweepUp);
    window.addEventListener('blur', () => { if (sweep) endSweep(); });
    // 扫选中途滚动（自己滚或滚轮）坐标会变：补一帧重判
    w.addEventListener('scroll', () => { if (sweep && sweep.moved) scheduleSweep(); }, {passive: true});
    window.addEventListener('click', e => {
      if (!eatClick) return;
      if (!(e.target && e.target.closest && e.target.closest('#grid'))) return;
      eatClick = false;
      clearTimeout(eatTimer);
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }
  initSweep();

  /* ---------------------------------------------------------------- 入口绑定 */
  const b = btn();
  if (b) b.onclick = () => { CM.toggleSelect(); };

  /* ---------------------------------------------------------------- 与其他模块的接缝
     ① 每次重画网格（排序 / 筛选 / 搜索 / 刷新）之后把勾选态贴回去；
     ② 换层（openNode）与返回（goBack）都退出多选 —— 返回键在多选态里只做「退出多选」；
     ③ 进设置 / 资源库这类整页视图同样退出。
     这几个函数都在 shelf.js / core.js 里定义，本文件在其后加载，可以在外面包一层。 */
  const render = CM.render;
  CM.render = function () {
    render.apply(this, arguments);
    paintCards();
  };

  const openNode = CM.openNode;
  CM.openNode = function () {
    CM.clearSelect();
    return openNode.apply(this, arguments);
  };

  const goBack = CM.goBack;
  CM.goBack = function () {
    // 返回键不再「先退多选」：用户口径是无论页面上挂着什么（多选勾选、搜索定位的压暗层），
    // 返回都是直接回上一级 —— 退出前把勾选收掉，剩下交给 shelf.js 的 goUp 正常回层。
    if (on) CM.clearSelect();
    return goBack.apply(this, arguments);
  };

  if (CM.enterFullPage) {
    const enter = CM.enterFullPage;
    CM.enterFullPage = function () {
      CM.clearSelect();
      return enter.apply(this, arguments);
    };
  }

  // 首帧：按钮复位（卡片上不留任何序号）
  paintBtn();
})();
