
(function () {
  const CM = window.CM, $ = CM.$;
  const KEY = 'comicmr-sidebar-open';

  CM.initLayout = function () {
    const body = document.body;
    const btn = $('#btn-nav');
    const brand = $('#sidebar-brand');
    const main = $('#main');

    const setOpen = open => {
      body.classList.toggle('nav-open', open);
      if (btn) {
        btn.setAttribute('aria-expanded', String(open));
      }
      CM.store.set(KEY, open);   // 交给 core.js 的 CM.store：JSON 存、写失败就算了
    };

    let open = CM.store.get(KEY, false);
    setOpen(open);

    // ☰ 的整块红色正方形都是热区；只绑容器一次，内部按钮点击会冒泡上来。
    // 这根栏现在常驻在主界面、阅读器和各面板之上，所以 ☰ 按状态分派：
    //   书架态 —— 只展开 / 收起按钮名字（菜单浮层盖住书架，主区不位移）；
    //   阅读态 —— 就是原来阅读器顶栏那个 ☰，只切换「控件显示 / 纯阅读」。
    if (brand) brand.onclick = () => {
      if (CM.reading && CM.reading()) {
        if (CM.toggleChrome) CM.toggleChrome();
        return;
      }
      setOpen(!body.classList.contains('nav-open'));
    };

    // 点右侧内容区收起菜单
    if (main) main.addEventListener('click', () => {
      if (body.classList.contains('nav-open')) setOpen(false);
    });

    // 选中态互斥：只换背景色，不附带收起菜单等其它动作。
    // 参与的是左栏功能组（「书库首页 / 当前阅读 / 资源库 / 回收站」），加上列底那颗「设置」——
    // 它是整页入口，进来后也应该像书库那几格一样亮着，否则页面已经切到设置、
    // 左边还停在书库首页。（列底原来那颗全屏已按用户要求删掉，不再参与。）
    const scroll = $('#sidebar-scroll');
    if (scroll) scroll.addEventListener('click', e => {
      const item = e.target && e.target.closest ? e.target.closest('.nav-item') : null;
      if (!item || item.classList.contains('disabled')) return;
      if (!item.classList.contains('rail-shelf') && item.id !== 'btn-settings') return;
      scroll.querySelectorAll('.nav-item.is-active').forEach(x => x.classList.remove('is-active'));
      item.classList.add('is-active');
    });

    // 程序性切换（不是点出来的）也要能把选中块挪过去：进设置亮 ⚙，退出来再放回原来那格。
    CM.railActive = function (id) {
      const s = $('#sidebar-scroll');
      if (!s) return;
      s.querySelectorAll('.nav-item.is-active').forEach(x => x.classList.remove('is-active'));
      if (!id) return;
      const el = document.getElementById(id);
      if (el) el.classList.add('is-active');
    };
    CM.railActiveId = function () {
      const s = $('#sidebar-scroll');
      const e = s && s.querySelector('.nav-item.is-active');
      return e ? e.id : null;
    };

    // 悬停标在哪个按钮上，用指针坐标 + elementFromPoint 算，而不是靠 mouseover/mouseout：
    // 指针走得快时事件会漏，残留的 .is-hover 会让已经移开的按钮继续亮着。
    // 也不用 CSS :hover —— 库管理 / 设置这类整页视图盖上来时它会丢，
    // 选中块就停在暗红、看不见「提亮」那一步。
    const side = $('#sidebar');
    if (side) {
      const pointHover = e => {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const item = el && el.closest ? el.closest('.nav-item') : null;
        side.querySelectorAll('.nav-item.is-hover').forEach(x => {
          if (x !== item) x.classList.remove('is-hover');
        });
        if (item && side.contains(item)) item.classList.add('is-hover');
      };
      document.addEventListener('pointermove', pointHover, {passive: true});
      document.addEventListener('mousemove', pointHover, {passive: true});
      // 按下态也自己管：pointerdown 挂 .is-press，松手 / 取消 / 窗口失焦时摘掉。
      // 用类名而不是 :active —— 按住不放时 :active 在指针捕获、整页浮层等情形下会掉，
      // 背景就退回透明（用户实测按着不放整块变空）。
      const clearPress = () => {
        side.querySelectorAll('.nav-item.is-press').forEach(x => x.classList.remove('is-press'));
        const brand = $('#sidebar-brand');
        if (brand) brand.classList.remove('is-press');
      };
      document.addEventListener('pointerdown', e => {
        pointHover(e);
        const el = document.elementFromPoint(e.clientX, e.clientY);
        // ☰ 按下时整块矩形（连品牌红底）一起缩，所以标记挂在 #sidebar-brand 上，
        // 而不是里面那层 100% 的透明按钮 —— 只缩内层会留下四周不动红边。
        const brand = el && el.closest ? el.closest('.sidebar-brand') : null;
        if (brand && side.contains(brand)) brand.classList.add('is-press');
        const item = el && el.closest ? el.closest('.nav-item') : null;
        if (item && side.contains(item) && !item.classList.contains('disabled')) item.classList.add('is-press');
      }, {passive: true});
      document.addEventListener('pointerup', clearPress, {passive: true});
      document.addEventListener('pointercancel', clearPress, {passive: true});
      window.addEventListener('blur', clearPress);
      document.documentElement.addEventListener('mouseleave', () => {
        side.querySelectorAll('.nav-item.is-hover').forEach(x => x.classList.remove('is-hover'));
      });
      // 任何一个左栏按钮点下去都先闪一下选中红（约 70ms），再落到各自的常态：
      // 可选中按钮落到选中红、鼠标还停着时继续过渡到提亮红；其余按钮回到悬停灰。
      side.addEventListener('click', e => {
        const item = e.target && e.target.closest ? e.target.closest('.nav-item') : null;
        if (!item || item.classList.contains('disabled')) return;
        item.classList.remove('hit');
        void item.offsetWidth;             // 强制重排，让 .hit 这一格重新生效
        item.classList.add('hit');
        setTimeout(() => item.classList.remove('hit'), 70);
      });
    }

    // 「书架首页」：回到目录树最顶层（菜单保持原状态，不额外收起）。
    // 走 CM.goHome()，层级切换带退场缓动（和 Backspace / ↑ 同一套口径）。
    const home = $('#btn-home');
    if (home) home.onclick = () => {
      if (CM.goHome) CM.goHome();          // 内部会先退出库管理页，再回顶层
      else { CM.CUR = 'root'; CM.clearSearch(); if (CM.TREE) CM.render(); CM.scrollTopAll(); }
    };

    // 「当前阅读」：全库里读到一半的内容，按最小文件夹层级收拢（见 shelf.js 的 CM.readBuild）。
    const reading = $('#btn-reading');
    if (reading) reading.onclick = () => {
      if (CM.openReading) CM.openReading();
    };

    // 「回收站」：左栏第四格，进的是真正的一整页（见 shelf.js 的 CM.openTrash）：
    // 无论里面有没有东西都能进，内容是把所有未恢复批次里「每一本被删的单本」平铺罗列，
    // 卡片与书架 / 当前阅读用同一套网格。从资源库 / 设置这类整页里点它，
    // 先把那一页收掉（openTrash 内部也会做这件事）。
    const bin = $('#btn-bin');
    if (bin) bin.onclick = () => {
      if (CM.openTrash) CM.openTrash();
    };

    // 全屏 / 还原两态开关。入口有三路：书架顶栏左上那颗 #ct-full、阅读器顶栏 #rt-full、F 键
    // （左侧栏列底那颗 #r-full 已按用户要求删除，这里不再有 fsBtn 这一路）。
    // 三路最终都转发给 Electron 壳的 window.api.toggleFullscreen —— 主进程 setFullScreen(true/false)，
    // 由系统把窗口铺满屏幕并让出任务栏；再调一次回到原来的边框 / 尺寸 / 位置。
    // 浏览器里单独调试（没有任何外壳桥）时退到标准 Fullscreen API，行为一致。
    const FULL_D = 'M3.5 7.5V3.5h4M16.5 7.5V3.5h-4M3.5 12.5v4h4M16.5 12.5v4h-4';
    const REST_D = 'M7.5 3.5v4h-4M12.5 3.5v4h4M7.5 16.5v-4h-4M12.5 16.5v-4h4';
    // 同一套图形的 16px 网格版（阅读器顶栏 .ico 是 16px 盒子，路径按 0.8 缩放）
    const FULL_16 = 'M2.8 6V2.8h3.2M13.2 6V2.8h-3.2M2.8 10v3.2h3.2M13.2 10v3.2h-3.2';
    const REST_16 = 'M6 2.8v3.2h-3.2M10 2.8v3.2h3.2M6 13.2v-3.2h-3.2M10 13.2v-3.2h3.2';
    {
      // 书架顶栏那颗全屏（左栏那颗已删，它现在是「两态」的主入口与状态源）
      const ctBtn = $('#ct-full'), ctPath = $('#ct-full-path');
      // 阅读器顶栏那颗全屏（第二处入口，同样由 paintFull 同帧刷新）
      const rtBtn = $('#rt-full'), rtPath = $('#rt-full-path'), rtLabel = $('#rt-full-label');
      const paintFull = on => {
        const full = !!on;
        if (ctBtn) {
          ctBtn.classList.toggle('is-fullscreen', full);
          ctBtn.setAttribute('aria-label', full ? '退出全屏' : '全屏');
        }
        if (ctPath) ctPath.setAttribute('d', full ? REST_D : FULL_D);
        if (rtBtn) {
          rtBtn.classList.toggle('is-fullscreen', full);
          rtBtn.setAttribute('aria-label', full ? '退出全屏' : '全屏');
        }
        // 阅读器那颗用 16px 网格（rbtn 的 .ico 是 16px 盒子），所以路径按 0.8 缩放
        if (rtPath) rtPath.setAttribute('d', full ? REST_16 : FULL_16);
        if (rtLabel) rtLabel.textContent = full ? '还原' : '全屏';
      };
      CM.paintFullscreen = paintFull;        // 快捷键 / 外部调用也能复用这一套两态

      // 全屏只走这一条路：按钮与 F 键都落到壳的 toggle-fullscreen IPC。
      // 不要退成 document.documentElement.requestFullscreen()：那只是页面进 HTML5 全屏，
      // 窗口外层仍带系统描边，等于没全屏。
      CM.toggleFullscreen = async function (wantFull) {
        if (typeof wantFull !== 'boolean')
          wantFull = !(ctBtn && ctBtn.classList.contains('is-fullscreen'));
        // 先清掉可能残留的 HTML5 全屏（旧路径留下的），避免两套全屏叠在一起
        if (document.fullscreenElement) {
          try { await document.exitFullscreen(); } catch (e) { /* 忽略 */ }
        }
        paintFull(wantFull);
        // ① 壳里的全屏：走 flip.js 的转场（整页缩放 + 压暗 / 对焦），壳只负责真切窗口
        if (window.api && typeof window.api.toggleFullscreen === 'function') {
          try {
            const on = CM.fsToggle ? await CM.fsToggle(wantFull)
                                   : await window.api.toggleFullscreen(wantFull);
            paintFull(!!on);
            return !!on;
          } catch (e) {
            paintFull(!wantFull);
            return !wantFull;
          }
        }
        // ② 浏览器里调试（没有任何外壳桥）就用标准 Fullscreen API
        try {
          if (wantFull) { await document.documentElement.requestFullscreen(); paintFull(true); }
          else if (document.fullscreenElement) { await document.exitFullscreen(); paintFull(false); }
        } catch (e) { paintFull(!wantFull); }
        return wantFull;
      };

      if (ctBtn) ctBtn.onclick = () => { CM.toggleFullscreen(); };
      if (rtBtn) rtBtn.onclick = () => { CM.toggleFullscreen(); };
      if (window.api && typeof window.api.onFullscreen === 'function') {
        window.api.onFullscreen(on => paintFull(!!on));   // 壳里状态变了（F11 / 系统）也同步
      }
      document.addEventListener('fullscreenchange', () => {
        if (!(window.api && window.api.toggleFullscreen)) paintFull(!!document.fullscreenElement);
      });
    }

    /* ---- 列间距自适应，且「处处等距」：列缝、首列到左边框、末列到右边框，
       三处永远是同一个宽度。
       做法：n 列 + (n+1) 条缝 = 整幅可用宽 W（首尾各算一条缝），
       所以 gap = (W - n*cardW) / (n+1)，左右留白也直接用这个值
       （.wrap 的横向 padding 读的是同一个 CSS 变量 --grid-gap）。
       书架宽度一变（窗口缩放、进全屏、跨过 640px 断点）就重算。
       行间距不在这里管，仍由 card.css 的 --card-gap-y 控制。 */
    CM.fitCardGaps = function () {
      const wrap = $('#shelf-wrap'), grid = $('#grid');
      if (!wrap || !grid) return;
      const W = wrap.clientWidth;             // 含左右留白：padding 也由 --grid-gap 供给
      if (W <= 0) return;                     // 被整页视图盖住时宽度是 0，保留上一次结果
      const narrow = window.matchMedia('(max-width:640px)').matches;
      const cardW = narrow ? 132 : 160;       // 与 card.css 的断点同口径
      const min = narrow ? 12 : 20;
      const max = narrow ? 24 : 40;
      const cols = Math.max(1, Math.floor((W - min) / (cardW + min)));
      let gap = (W - cols * cardW) / (cols + 1);
      gap = Math.max(min, Math.min(max, gap));
      document.documentElement.style.setProperty('--grid-gap', gap.toFixed(2) + 'px');
      grid.style.gridTemplateColumns = 'repeat(' + cols + ', ' + cardW + 'px)';
      grid.style.columnGap = gap.toFixed(2) + 'px';
      // 卡片高度（封面 2/3 + 文字区 61px），给 card.css 的 contain-intrinsic-size 用：
      // 超长列表里屏外的卡片按这个高度占位，滚动条长度与真实排版一致。
      grid.style.setProperty('--card-est-h', Math.round(cardW * 1.5 + 61) + 'px');
    };
    CM.fitCardGaps();
    const shelfWrap = $('#shelf-wrap');
    if (shelfWrap && window.ResizeObserver) {
      let pending = 0;
      const ro = new ResizeObserver(() => {
        if (pending) return;
        pending = requestAnimationFrame(() => { pending = 0; CM.fitCardGaps(); });
      });
      ro.observe(shelfWrap);
    }
    window.addEventListener('resize', () => CM.fitCardGaps());
  };
})();
