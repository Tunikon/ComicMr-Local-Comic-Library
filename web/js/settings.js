
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  const doc = (tag, cls) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    return el;
  };
  const CHEV = '<svg class="ico-chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.6 8.3l3.4 3.4 3.4-3.4"/></svg>';

  /* ------------------------------------------------------ 设置页：进 / 退 */
  const TABS = ['general', 'keys', 'about'];

  CM.openSettings = function () {
    if (CM.VIEW === 'settings') { CM.settingsTab(CM.STAB || 'general'); return; }
    if (CM.fxBusy && CM.fxBusy()) return;   // 整页动画没播完，先别叠第二次切换
    // 阅读中打开设置：先退阅读，避免整页压在阅读器浮层下面
    if (CM.reading && CM.reading()) CM.closeRead();
    // 进设置前记下书架停在哪；退出设置时还原，而不是回到顶部。
    if (CM.scrollSave) CM.scrollSave();
    // 左侧「设置」是从任何界面进入的顶层入口，一律「上移出现」——
    // 哪怕现在在库管理页，也只播一段进场动画，不再先播返回式的下坠。
    const wasRoots = CM.VIEW === 'roots';
    if (wasRoots) CM.openBrowse(false);   // 收起文件夹选择面板
    // 记住进来之前左栏亮着哪一格，退出设置时放回去
    CM._railPrev = CM.railActiveId ? CM.railActiveId() : null;
    CM.VIEW = 'settings';
    CM.viewFx('in', () => {
      const menu = $('#ct-menu');
      if (menu) menu.classList.add('hidden');
      if (wasRoots) $('#roots-page').classList.add('hidden');
      // 选中块跟着页面走：进来就亮 ⚙，和点「书库首页 / 资源库」时是同一种反馈
      CM.enterFullPage({ page: 'settings-page', title: '设置', rail: 'btn-settings', backLabel: '退出设置' });
      CM.scrollTopAll();
      CM.settingsTab('general');        // 每次进来都停在「通用」
    });
  };

  CM.closeSettings = function (done) {
    if (CM.VIEW !== 'settings') { if (done) done(); return; }
    if (CM.fxBusy && CM.fxBusy()) return;
    CM.VIEW = 'shelf';
    closeSetMenu(true);   // 整页要退场，浮层不能带着收回动画留在原地
    CM.closeRenameMenu();  // 重命名面板同理，别留到下次进设置页才冒出来（见 rename-menu.js）
    CM.viewFx('back', () => {
      // 退出设置：左栏选中块回到进来之前那一格（书库首页 / 资源库）
      CM.leaveFullPage({
        page: 'settings-page',
        rail: CM._railPrev || (CM.CUR === 'root' ? 'btn-home' : null),
      });
      if (CM.scrollRestore) CM.scrollRestore();
      if (done) done();
    });
  };

  CM.settingsTab = function (tab) {
    if (TABS.indexOf(tab) < 0) tab = 'general';
    CM.STAB = tab;
    $$('#sp-tabs .sp-tab').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
    TABS.forEach(t => { const p = $('#sp-' + t); if (p) p.classList.toggle('hidden', t !== tab); });
    // 通用页是两列布局，中线那条白色分隔线挂在整页背景上（settings.css 的 .is-general）
    const page = $('#settings-page');
    if (page) page.classList.toggle('is-general', tab === 'general');
    if (tab === 'general') CM.renderSettings();
    if (tab === 'keys') renderKeys();
    if (tab === 'about') renderAbout();
    CM.scrollTopAll();
  };

  /* ------------------------------------------------------- 控件：下拉浮层 */
  /* 收起下拉浮层：默认播 120ms 收回动画（clip-path 从上沿往下收 + 淡出），
     页面切换这类需要它立刻消失的场合传 true，直接隐藏。 */
  function closeSetMenu(instant) {
    const m = $('#set-menu');
    if (!m || m.classList.contains('hidden')) return;
    if (m._closeT) { clearTimeout(m._closeT); m._closeT = null; }
    const clearOpen = () => { if (m._btn) { m._btn.classList.remove('is-open'); m._btn = null; } };
    if (instant) {
      clearOpen();
      m.classList.add('hidden');
      m.classList.remove('is-closing');
      return;
    }
    m.classList.add('is-closing');
    m._closeT = setTimeout(() => {
      m.classList.add('hidden');
      m.classList.remove('is-closing');
      clearOpen();          // 收起播完再让下拉框恢复常态，收起途中它一直是「打开」的样子
      m._closeT = null;
    }, 120);
  }
  // 书架首页（⌂）从设置页直接切回主界面时要先收掉下拉浮层，所以把这一句导出
  CM.closeSetMenu = closeSetMenu;

  function openSetMenu(btn, opts, cur) {
    const menu = $('#set-menu');
    /* 上一次的收回动画如果还在跑，先掐掉并把状态清干净，
       否则新菜单会带着 is-closing 一起来，看着是「一出现就消失」。 */
    if (menu._closeT) { clearTimeout(menu._closeT); menu._closeT = null; }
    menu.classList.remove('is-closing');
    // 下拉框自己进「打开」态：边框提亮、底色换成浮层同色，和下面接出来的列表连成一块
    if (menu._btn && menu._btn !== btn) menu._btn.classList.remove('is-open');
    menu._btn = btn;
    btn.classList.add('is-open');
    menu.innerHTML = opts.map(([v, t]) =>
      `<button class="set-menu-item${v === cur ? ' is-current' : ''}" `
      + `data-v="${CM.esc(v)}" role="menuitem">${CM.esc(t)}</button>`).join('');
    menu.classList.remove('hidden');
    const r = btn.getBoundingClientRect();
    const w = Math.max(120, Math.round(r.width));
    menu.style.width = w + 'px';
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
    /* 浮层直接盖在下拉框身上（top 取框的顶边，不是底边），第一行高度与框同高，
       所以展开后「框」被列表首行原位替换掉，不会出现框里一个「深色」、
       下面列表里又一个「深色」的两层观感。 */
    menu.style.top = Math.min(r.top, window.innerHeight - menu.offsetHeight - 8) + 'px';
    $$('#set-menu .set-menu-item').forEach(it => {
      it.onclick = e => { e.stopPropagation(); closeSetMenu(); if (it.dataset.v !== cur) btn._pick(it.dataset.v); };
    });
  }

  
  function field(parent, label, desc) {
    const w = doc('div', 'sp-field');
    const l = doc('div', 'sp-label');
    l.textContent = label;
    w.appendChild(l);
    const box = doc('div', 'sp-ctrl');
    w.appendChild(box);
    if (desc) {
      const d = doc('div', 'sp-desc');
      d.textContent = desc;
      w.appendChild(d);
    }
    parent.appendChild(w);
    return box;
  }

  function selectBox(box, opts, value, pick, disabled, id) {
    const b = doc('button', 'set-select');
    b.type = 'button';
    if (id) b.id = id;
    const t = doc('span', 'ss-val');
    const hit = opts.find(o => o[0] === value) || opts[0];
    t.textContent = hit ? hit[1] : '';
    b.appendChild(t);
    b.insertAdjacentHTML('beforeend', CHEV);
    b._pick = v => { pick(v); CM.renderSettings(); };
    if (disabled) {
      b.disabled = true;
    } else {
      b.onclick = e => { e.stopPropagation(); openSetMenu(b, opts, value); };
    }
    box.appendChild(b);
    return b;
  }

  function toggleBox(box, on, pick, id, after) {
    const b = doc('button', 'set-toggle');
    b.type = 'button';
    if (id) b.id = id;
    b.innerHTML = '<span class="st-track"><span class="st-knob"></span></span><span class="st-state"></span>';
    let cur = !!on;
    b.classList.toggle('on', cur);
    const state = b.querySelector('.st-state');
    state.textContent = cur ? '开' : '关';
    b.onclick = () => {
      // 就地切类名、不重绘整页：重绘会把按钮换成新节点，轨道的滑动过渡就来不及播
      cur = !cur;
      b.classList.toggle('on', cur);
      state.textContent = cur ? '开' : '关';
      pick(cur);
      CM.save();
      if (after) after();
    };
    box.appendChild(b);
    return b;
  }

  /* --------------------------------------------------------------- 选项表
     设置页只剩两个下拉：主题与语言（语言是占位，只有中文一项）。
     阅读器的适应方式 / 单双页 / 漫画方向由阅读器自己的顶栏菜单负责，不在这里重复。 */
  const THEME  = [['dark', '深色'], ['light', '浅色']];
  const LANG   = [['zh', '简体中文']];

  /* --------------------------------------------------------- 通用页：正文 */
  

  // 改完「智能重命名」：书架标题、卡片、阅读器顶栏 / 中央信息层一起换名字
  function refreshNames() {
    if (CM.TREE) CM.render();
    if (!CM.reading || !CM.reading() || !CM.R.node) return;
    const n = CM.TREE.nodes[CM.R.node];
    $('#r-title').textContent = CM.pathOf(CM.R.node)
      .map(x => CM.dispName(CM.TREE.nodes[x.id])).join(' / ');
    CM.R.name = CM.dispName(n);
    if (CM.setReaderInfo) CM.setReaderInfo(n);
  }

  /* --------------------------------------------------------- 窗口尺寸这一行 */
  /* 用户口径：标题叫「窗口尺寸」，里面给四档**预置标准尺寸**，选中哪一档窗口就改成哪一档
     （外框值）。四档就是图里那份清单：2560×1440 / 1920×1080 / 1600×900 / 1280×720。
     **改尺寸不动位置**：以当前左上角为锚点伸缩，不再把窗口拉回屏幕中央（用户明确否掉了居中）；
     只有「改完会跑到屏幕外」时壳才把溢出的那截推回来，正常尺寸不会挪动坐标。
     框内文字显示的是**当前窗口的实际尺寸**（拖边改过大小也照样对），不是预置值 ——
     预置只是「可选的几档」，当前状态得如实反映；**手动拖边时这串数字实时跟着变**
     （壳的 `resize` 事件 50ms 节流后回送 `window-resized`）。
     外形与「主题 / 语言」共用下拉那一套（.set-select：占满整列、31px 高、同样的底与边框、
     文字左 12px、右侧同样一颗 11px chevron），所以一列下来是齐的。
     **没有说明小字**；位置照旧排在最前面，与「主题」那列对齐（x=74、宽 300）。
     浏览器里预览（没有 api）时置灰，点它只提示一句，不做无声失败。 */
  const WIN_SIZES = [['2560x1440', 2560, 1440], ['1920x1080', 1920, 1080],
                     ['1600x900', 1600, 900], ['1280x720', 1280, 720]];
  const winFmt = (w, h) => w + ' × ' + h;
  // 当前尺寸若正好是某一档，菜单里就把那一行标成当前；记在节点 dataset 上，
  // 这样实时刷新那条监听（只挂一次）总能读到最新的值，不会被旧闭包冻住
  const winKeyOf = (w, h) => {
    const hit = WIN_SIZES.find(x => x[1] === w && x[2] === h);
    return hit ? hit[0] : '';
  };

  function winSizeField(parent) {
    const box = field(parent, '窗口尺寸');
    box.parentElement.classList.add('sp-aside');   // 两列布局：挂到右列第一行
    const b = doc('button', 'set-select sp-win-sel');
    b.type = 'button';
    b.id = 'sp-win-sel';
    const t = doc('span', 'ss-val');
    t.textContent = winFmt(1600, 900);
    b.appendChild(t);
    b.insertAdjacentHTML('beforeend', CHEV);
    box.appendChild(b);

    const hasApi = !!(window.api && window.api.resetWindow);
    const opts = WIN_SIZES.map(([k, w, h]) => [k, winFmt(w, h)]);
    b.dataset.cur = '';
    const syncCur = (w, h) => {
      t.textContent = winFmt(w, h);
      b.dataset.cur = winKeyOf(w, h);
    };

    /* 点了某一档：壳把窗口改到那一档（处在全屏 / 最大化时先记下、退出后再改）。
       提示语照用户口径改成「已设置为 …」，而不是原来那句「已恢复默认窗口」。 */
    const apply = async (key) => {
      const hit = WIN_SIZES.find(x => x[0] === key);
      if (!hit) return;
      const label = winFmt(hit[1], hit[2]);
      if (!hasApi) { CM.toast('这个入口只在桌面版里可用'); return; }
      const r = await window.api.resetWindow(hit[1], hit[2]);
      const state = (r && r.state) ? r.state : ((r && r.ok !== false) ? 'normal' : 'gone');
      if (state === 'normal' && r && r.w) syncCur(r.w, r.h);
      if (state === 'normal') CM.toast('已设置为 ' + label);
      else if (state === 'fullscreen') CM.toast('已记下：退出全屏后设置为 ' + label);
      else if (state === 'maximized') CM.toast('已记下：取消最大化后设置为 ' + label);
      else CM.toast('窗口调整失败');
    };

    if (!hasApi) {
      b.disabled = true;
      return box;
    }
    b.onclick = e => {
      e.stopPropagation();
      openSetMenu(b, opts, b.dataset.cur || '');
    };
    // 与 selectBox 同一个约定：菜单选中行回调到这里（不整页重绘，只改框内文字）
    b._pick = k => apply(k);
    // 初值取实际外框（不是 DEFAULT_WIN），拖边改过大小也显示对
    if (window.api.windowSize) {
      window.api.windowSize().then(v => { if (v && v.w) syncCur(v.w, v.h); }).catch(() => {});
    }
    /* 排队的那次真正落地时，壳会回一声（带实际尺寸），这里把框内文字改对再补一句提示。
       整个页面只挂一次监听（renderSettings 每次切页签都会重跑，不加闸会叠出多条）。 */
    if (window.api.onWindowReset && !CM._winResetHooked) {
      CM._winResetHooked = true;
      window.api.onWindowReset(v => {
        if (v && v.w) {
          const el = $('#sp-win-sel .ss-val');
          if (el) {
            el.textContent = winFmt(v.w, v.h);
            const btn = $('#sp-win-sel');
            if (btn) btn.dataset.cur = winKeyOf(v.w, v.h);
          }
          CM.toast('已设置为 ' + winFmt(v.w, v.h));
        } else CM.toast('已设置为所选尺寸');
      });
    }
    /* 尺寸实时回送：手动拖边改大小（双击标题栏最大化 / 全屏进出同理）时，
       框里那串数字跟着变。同样是只挂一次；设置页不在前时不做事（节点不存在就跳过）。 */
    if (window.api.onWindowResized && !CM._winResizedHooked) {
      CM._winResizedHooked = true;
      window.api.onWindowResized(v => {
        if (!v || !v.w) return;
        const el = $('#sp-win-sel .ss-val');
        if (!el) return;
        el.textContent = winFmt(v.w, v.h);
        const btn = $('#sp-win-sel');
        if (btn) btn.dataset.cur = winKeyOf(v.w, v.h);
      });
    }
    return box;
  }

  CM.renderSettings = function () {
    const p = $('#sp-general');
    if (!p) return;
    p.innerHTML = '';

    // 第一行：窗口尺寸（与下面「主题 / 语言 / …」同一条 x 轴起点、同一个列宽）
    winSizeField(p);

    /* 主题：原本是左栏那颗「切换深浅色」，按用户要求整颗删除后落到这里 */
    const themeBox = field(p, '主题');
    selectBox(themeBox,
              THEME, CM.S.theme, v => { CM.S.theme = v; CM.save(); CM.applyTheme(); },
              false, 'sp-sel-theme');
    /* 语言：与截图同形，但本项目只有中文，做成不可展开的下拉 */
    const langBox = field(p, '语言');
    selectBox(langBox, LANG, 'zh', () => {}, true, 'sp-sel-lang');

    
    const smartBox = field(p, '智能页面排列',
          '双页阅读时自动识别跨页，让对开的两页保持完整。');
    toggleBox(smartBox, CM.S.smartPage, on => {
      CM.S.smartPage = on;
      // 重新判定跨页：丢掉这一册已经取过的尺寸结论，下次配对重新请求
      if (CM.R) { CM.R.dimsFor = null; CM.R.dims = null; }
    }, 'sp-tog-smart', () => CM.refreshReading());

    const renameBox = field(p, '智能重命名');
    toggleBox(renameBox, CM.S.smartRename, on => { CM.S.smartRename = on; },
              'sp-tog-rename', refreshNames);
    /* 这一行右侧单独挂一颗齿轮入口（先只做按钮，点了不接功能）：
       图标沿用左栏「设置」那颗 ⚙，字号比它小一档；位置紧跟在标题文字后面，
       热区就是字形本身，不铺一块方形按钮底。 */
    (function () {
      const row = renameBox.closest('.sp-field');
      const label = row && row.querySelector('.sp-label');
      if (!label) return;
      label.classList.add('has-gear');
      const g = doc('button', 'sp-gear');
      g.type = 'button';
      g.id = 'sp-rename-gear';
      /* 不写 title：悬停时会冒出那行系统提示文字。无障碍名字留在 aria-label 上。 */
      g.setAttribute('aria-label', '重命名设置');
      g.textContent = '⚙';
      /* 点齿轮 → 先跟后端对齐一次配置（data/rename.json），再铺开浮层；再点一次收起 */
      g.onclick = e => {
        e.stopPropagation();
        (async () => { await CM.rmSync(); CM.toggleRenameMenu(g); })();
      };
      label.appendChild(g);
    })();

    const refreshBox = field(p, '自动刷新书库');
    toggleBox(refreshBox, CM.S.autoRefresh, on => { CM.S.autoRefresh = on; },
              'sp-tog-refresh', () => { if (CM.S.autoRefresh) CM.autoRefreshCheck(true); });

    const edgeBox = field(p, '自动探测页面边界',
          '自动裁掉页面四周的白边 / 黑边，让画面更满。');
    toggleBox(edgeBox, CM.S.autoCrop, on => { CM.S.autoCrop = on; },
              'sp-tog-edge', () => CM.refreshReading());

    const awakeBox = field(p, '阅读时屏幕常亮');
    toggleBox(awakeBox, CM.S.keepAwake, on => { CM.S.keepAwake = on; },
              'sp-tog-awake', () => { if (CM.applyWakeLock) CM.applyWakeLock(); });
  };


  /* ------------------------------------------------------- 快捷键页（可改键） */
  /* 键位表存在 CM.S.keymap（默认表见 core.js 的 CM.KEYS_DEF）。
     一行一个动作；动作有多个键时同一行排开几颗键帽。点键帽就进入监听态，按下想用的键
     即保存，Esc 取消，再点同一颗键帽也取消；这个键原本被别的动作占着时两处互换。
     底部「重置为默认」把整张表深拷回 CM.KEYS_DEF。鼠标操作不是按键，只在页脚说明。 */
  const ACTIONS = [
    ['dirPrev', '上一页（随阅读方向）'],
    ['dirNext', '下一页（随阅读方向）'],
    ['prev', '向左'],
    ['next', '向右'],
    ['home', '本册首页'],
    ['end', '本册末页'],
    ['ui', '纯阅读 / 全套控件切换'],
    ['dual', '单页 / 双页切换'],
    ['dir', '漫画方向开关'],
    ['full', '全屏'],
    ['back', '返回上一级'],
  ];

  let capState = null;   // {act, idx} —— 正在等按键的那个槽

  function stopCapture() {
    document.removeEventListener('keydown', onCaptureKey, true);
    capState = null;
  }

  function assignKey(act, idx, key) {
    const km = CM.S.keymap;
    const arr = (km[act] || (km[act] = [])).slice();
    while (arr.length <= idx) arr.push('');
    const old = arr[idx];
    // 别的动作占着这个键：有旧键就换过去，没有就把它删掉
    Object.keys(km).forEach(a => {
      if (a === act) return;
      const other = km[a] || [];
      const j = other.indexOf(key);
      if (j < 0) return;
      if (old) other[j] = old;
      else other.splice(j, 1);
    });
    arr[idx] = key;
    // 同一动作里不能有重复键：只保留当前这一槽
    km[act] = arr.filter((k, i) => (k ? k === key ? i === idx : true : i === idx));
    if (!km[act].length) km[act] = [''];
    stopCapture();
    CM.save();
    renderKeys();
    CM.toast('已改键：' + CM.keyLabel(key));
  }

  function onCaptureKey(e) {
    if (!capState) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { stopCapture(); renderKeys(); return; }
    const key = CM.keyId(e);
    if (key) assignKey(capState.act, capState.idx, key);
  }

  function startCapture(act, idx) {
    const same = capState && capState.act === act && capState.idx === idx;
    if (capState) { stopCapture(); renderKeys(); if (same) return; }   // 再点同一颗键帽 = 取消
    const chip = $$('#sp-keys .key-chip')
      .find(c => c.dataset.act === act && Number(c.dataset.idx) === idx);
    if (!chip) return;
    capState = {act, idx};
    chip.classList.add('is-capturing');
    chip.textContent = '按下按键';
    document.addEventListener('keydown', onCaptureKey, true);
  }

  function renderKeys() {
    stopCapture();
    const p = $('#sp-keys');
    p.innerHTML = '';
    ACTIONS.forEach(([act, label]) => {
      const keys = (CM.S.keymap[act] || ['']).slice();
      // 一个动作的所有键帽排在同一行里（Esc + Backspace 并列），不再为第二枚键另起一行
      const row = doc('div', 'sp-key-row');
      const lab = doc('span', 'sp-key-label');
      lab.textContent = label;
      const box = doc('span', 'sp-keys-box');
      keys.forEach((key, idx) => {
        const chip = doc('button', 'kbd key-chip' + (key ? '' : ' is-empty'));
        chip.type = 'button';
        chip.textContent = CM.keyLabel(key);
        chip.dataset.act = act;
        chip.dataset.idx = String(idx);
        chip.onclick = () => startCapture(act, idx);
        box.appendChild(chip);
      });
      row.appendChild(lab);
      row.appendChild(box);
      p.appendChild(row);
    });

    const reset = doc('button', 'set-btn sp-keys-reset');
    reset.type = 'button';
    reset.textContent = '重置为默认';
    reset.onclick = () => {
      stopCapture();
      CM.S.keymap = JSON.parse(JSON.stringify(CM.KEYS_DEF));
      CM.save();
      renderKeys();
      CM.toast('快捷键已重置为默认');
    };
    p.appendChild(reset);

    const note = doc('div', 'sp-note sp-keys-note');
    note.innerHTML = '<p>取消换键：Esc</p>'
      + '<p>键位被占用时自动互换；按了没反应的键换一个试；某个动作一个键都不剩时，点「重置为默认」。</p>';
    p.appendChild(note);
  }

  /* ---------------------------------------------------------- 关于 ComicMr */
  const VERSION = '1.0.0';
  function renderAbout() {
    const p = $('#sp-about');
    const nodes = (CM.TREE && CM.TREE.nodes) || {};
    const books = Object.values(nodes).filter(n => n && n.hasPages && n.pageCount);
    const pages = books.reduce((s, n) => s + (Number(n.pageCount) || 0), 0);
    p.innerHTML = ''
      + '<div class="sp-about">'
      + '<div class="sp-about-name">ComicMr</div>'
      + '<div class="sp-about-ver">' + VERSION + '</div>'
      + '<h3>运行状态</h3>'
      + '<div class="kv"><b>索引规模</b><span>' + Object.keys(nodes).length + ' 个节点 / '
      + books.length + ' 册 / ' + pages + ' 页</span></div>'
      + '<div class="kv"><b>服务地址</b><span>' + location.origin + '（只监听本机）</span></div>'
      + '<div class="kv"><b>设置存放</b><span>界面设置存本机浏览器，阅读进度存服务端 data/progress.json</span></div>'
      + '<h3>支持格式</h3>'
      + '<div class="kv"><b>图片</b><span>.jpg / .jpeg / .png / .webp / .gif / .bmp</span></div>'
      + '<div class="kv"><b>电子书</b><span>.epub（仅图片型，纯文字小说不读）</span></div>'
      + '</div>';
  }

  /* ------------------------------------------------- 屏幕常亮（Wake Lock） */
  /* 只在「阅读器可见 + 开关打开 + 标签页在前台」时持有；系统在切走标签页时
     会自动 release，所以每次回到前台都重新申请一次（visibilitychange 里调用）。 */
  let wakeLock = null;
  CM.applyWakeLock = async function () {
    const want = !!(CM.S.keepAwake && CM.reading && CM.reading()
                    && navigator.wakeLock && document.visibilityState === 'visible');
    if (want && !wakeLock) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch (e) { wakeLock = null; }
    } else if (!want && wakeLock) {
      try { await wakeLock.release(); } catch (e) {}
      wakeLock = null;
    }
  };

  
  let autoChecked = false;
  let autoAt = 0;
  const AUTO_MIN_GAP = 4000;      // 来回切窗口时别连打接口：两次比对之间至少隔这么久
  CM.autoRefreshCheck = async function (force) {
    if (!CM.S.autoRefresh) return false;
    if (!force && autoChecked) return false;          // 启动那一次已经比过了
    const now = Date.now();
    if (now - autoAt < AUTO_MIN_GAP) return false;    // 节流：alt-tab 连切也不会每次都扫
    autoAt = now;
    autoChecked = true;
    try {
      // 启动 / 回前台的这一次 mtime 比对也算「刷新实体检查」，同样挂点阵（几毫秒就收）
      const r = await CM.withBusy(() => CM.post('/api/refresh', {auto: true}));
      if (r && r.changed) {
        await CM.load();
        // 自动刷新同样不弹文字提示，刷新这件事只由左栏点阵动画表达
        return true;
      }
    } catch (e) {}
    return false;
  };

  
  const autoRefreshOnFront = () => {
    if (document.visibilityState === 'hidden') return;
    if (CM.autoRefreshCheck) CM.autoRefreshCheck(true);
  };
  window.addEventListener('focus', autoRefreshOnFront);
  document.addEventListener('visibilitychange', autoRefreshOnFront);

  /* ------------------------------------------------------------- 绑定 */
  CM.initPanels = function () {
    const bs = $('#btn-settings');
    if (bs) bs.onclick = () => CM.openSettings();
    $$('#sp-tabs .sp-tab').forEach(b => {
      b.onclick = () => CM.settingsTab(b.dataset.tab);
    });
    // 点空白关掉下拉浮层（Esc 在 keys.js 里另外处理）
    document.addEventListener('click', e => {
      const m = $('#set-menu');
      if (!m || m.classList.contains('hidden')) return;
      if (m.contains(e.target)) return;
      closeSetMenu();
    });
    // 切回标签页时系统已经放掉了屏幕常亮，重新按当前状态申请一次
    document.addEventListener('visibilitychange', () => {
      if (CM.applyWakeLock) CM.applyWakeLock();
    });
    // 「显示规则 ≡」抽屉已整块删除：配置 / 目录树口径属于后端内容，
    // 不再出现在界面里（/api/config、/api/rules 两个接口保留给调试与后续工具用）。
  };

  // 页面启动：先初始化各模块，再拉目录树；树到位后做一次自动刷新比对
  CM.applyTheme();
  CM.initShelf();
  CM.initReader();
  CM.initReaderBar();
  CM.initReaderMenu();
  CM.initRoots();
  CM.initKeys();
  CM.initLayout();
  CM.initToolbar();
  CM.initPanels();
  CM.load().then(() => CM.autoRefreshCheck()).catch(() => {});
})();
