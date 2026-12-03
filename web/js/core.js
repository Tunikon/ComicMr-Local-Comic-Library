/* core.js —— 全局状态与通用函数。其它 ui_*.js 都挂在 window.CM 上协作。 */
window.CM = (function () {
  const CM = {};
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];

  CM.$ = $;
  CM.$$ = $$;
  CM.api = (u, o) => fetch(u, o).then(r => r.json());
  /* 所有「发一个 JSON 就完事」的 POST 统一走这里：
     头、stringify、返回 json 三件事只在一处，调用处只写 URL 和对象。
     body 省略时是空 POST（比如 /api/rescan）。 */
  CM.post = (u, body) => CM.api(u, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  // keyFollowDir: null = 跟随 config.py 的 KEY_UP_DOWN_FOLLOW_DIRECTION
  // 阅读控件显隐不存设置：只由单击 / H 键决定（见 reader-bar.js）
  // keepAwake：阅读时是否向系统申请屏幕常亮（设置页的「阅读时屏幕常亮」）
  //   smartPage   智能页面排列：双页模式下按页面尺寸识别跨页，跨页独占一屏
  //   smartRename 智能重命名：开=显示清洗后的书名，关=显示磁盘原名
  //   autoRefresh 自动刷新书库：启动时比对目录 mtime，有增删才重建
  //   autoCrop    自动探测页面边界：渲染时裁掉扫描白边 / 黑边
  // 开书过渡没有开关（原来的「阅读开场动画」已删除，见 reader.js 的 CM.readerCurtain）。
  // 连续滚动固定为条漫式纵向堆叠（不再有「纵向排布页面」这个轴开关）。
  // keymap 是设置页「快捷键」里可改的键位表：动作 → 键列表（空数组 = 未绑定）。
  // 改键位只写 CM.S.keymap，复位就是把 CM.KEYS_DEF 深拷一份回来。
  CM.KEYS_DEF = {
    dirPrev: ['arrowup'],            // 上一页（随阅读方向）
    dirNext: ['arrowdown'],          // 下一页（随阅读方向）
    prev:    ['arrowleft'],          // 向左（固定方向：LTR 下 = 上一页）
    next:    ['arrowright'],         // 向右（固定方向：LTR 下 = 下一页）
    home:    ['home'],               // 第一页
    end:     ['end'],                // 最后一页
    ui:      ['h'],                   // 控件显隐
    dual:    ['d'],                   // 单页 / 双页
    dir:     ['m'],                   // 漫画方向
    full:    ['f'],                   // 全屏
    back:    ['escape', 'backspace'], // 返回上一级（Esc 与 Backspace 同一条，见 CM.goBack）
  };
  CM.DEF = {theme:'dark', mode:'page', dual:false, dualCoverFirst:false,
            fit:'fit-page', dir:'ltr', bg:'#0b0c0f',
            keyFollowDir:null, keepAwake:false,
            smartPage:true, smartRename:true, autoRefresh:true, autoCrop:false,
            pageAnim:'slide', shelfBg:null,
            keymap: JSON.parse(JSON.stringify(CM.KEYS_DEF))};
  const raw = localStorage.getItem('comicmr-settings')
           || localStorage.getItem('shelf-settings') || '{}';
  const stored = JSON.parse(raw);
  CM.S = {...CM.DEF, ...stored};
  // 键位表按动作逐个合并：老存档没有 keymap、或以后新增了动作，都不会丢默认键
  CM.S.keymap = {...JSON.parse(JSON.stringify(CM.KEYS_DEF)), ...(stored.keymap || {})};
  // 已删除的设置项：老存档里可能还存着，读进来顺手剔掉，不让它挂在 CM.S 上当残留
  delete CM.S.readDots;      // 「阅读开场动画」开关已删除，开书过渡始终执行
  // 「上一页 / 下一页」（PageUp / 空格 / PageDown）两个动作已删除：
  // 老存档的 keymap 里还留着它们，不清掉的话 actionOf() 仍会把按键认成这两个动作
  delete CM.S.keymap.upPage;
  delete CM.S.keymap.downPage;
  // 「滚动 / 翻页切换」(S) 与「夜间背景切换」(N) 两个动作已删除：
  // 老存档的 keymap 里还留着它们，不清掉的话 actionOf() 仍会把 S / N 认成这两个动作
  delete CM.S.keymap.scroll;
  delete CM.S.keymap.night;
  delete CM.S.night;         // 夜间纯黑底已删除，阅读器底色固定走 CM.S.bg
  // 「返回上一级」原来拆成 esc（Esc）与 back（Backspace）两个动作，现已并成一条：
  // 老存档那份 esc 键位并进 back 里，再把 esc 剔掉，否则 Esc 会按旧表认成已不存在的动作
  const bk = [];
  (CM.S.keymap.esc || []).forEach(k => { if (k && bk.indexOf(k) < 0) bk.push(k); });   // Esc 排在前面
  (CM.S.keymap.back || []).forEach(k => { if (k && bk.indexOf(k) < 0) bk.push(k); });
  delete CM.S.keymap.esc;
  if (bk.indexOf('escape') < 0) bk.unshift('escape');
  if (!bk.length) bk.push('backspace');
  CM.S.keymap.back = bk;

  // 界面共享状态
  CM.TREE = null;         // 服务端返回的目录树
  CM.CUR = 'root';        // 当前所在节点
  CM.SEARCH = '';         // 搜索词（顶栏常驻搜索框输入的值，小写）
  CM.SEARCH_BASE = null;  // 搜索开始时顶栏停在哪：{reading:true} 或 {cur:'root'|节点id}；搜索期间标题/字号都按它算
  CM.SEARCH_SCOPE = null; // 搜索范围（搜索开始时所在的那一层）：节点 id、'root' 或 'trash'；
                          // 只在这棵子树里找，不再全库搜（「当前阅读」「回收站」按其自己的范围）
  CM.HIT = null;          // 搜索定位态：点过的那条搜索结果（跳到它所在那层后单独留亮、其余卡压暗，见 shelf.js）
  CM.READING = false;     // 是否停在「当前阅读」那个列表视图（全库未读完的内容，按最小文件夹层级收拢）
  CM.READ_CUR = 'root';   // 「当前阅读」里已经进到的那一层（'root' = 这一页的顶层）
  CM.READ_PATH = [];      // 「当前阅读」里往下走过的层，返回时逐层退回，走完才退出这一页
  CM.TRASH = false;       // 是否停在「回收站」列表视图（所有未恢复批次里被删的单本，平铺）
  CM.R = {node:null, name:'', pages:[], pi:0};  // 当前阅读中的一册
  CM.observer = null;     // 滚动模式的可见页观察器

  CM.save = () => localStorage.setItem('comicmr-settings', JSON.stringify(CM.S));

  /* 小型的 localStorage 读写助手：值一律走 JSON，读失败 / 没存过都回默认值。
     以前 toolbar.js / layout.js 各写了一套 try/catch，行为其实一模一样，统一到这里。
     只用于「界面偏好」这类丢了也无所谓的小状态，不碰 CM.S（那份有自己的合并规则）。 */
  CM.store = {
    get(key, dft) {
      try {
        const v = JSON.parse(localStorage.getItem(key));
        return v == null ? dft : v;
      } catch (e) { return dft; }
    },
    set(key, val) {
      try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
    },
  };

  // 清搜索状态：搜索框常驻（不清显隐），只清词与值；标题始终露着。
  // 任何「离开搜索」的路径（返回、Esc、回首页、进文件夹）都走这里，不用各自处理。
  CM.clearSearch = function () {
    CM.SEARCH = '';
    CM.SEARCH_BASE = null;
    CM.SEARCH_SCOPE = null;
    if (CM.clearHit) CM.clearHit();     // 搜索一收，定位态（那一张单独留亮）也一起收掉
    const q = $('#q');
    if (q) q.value = '';
  };

  // 滚动已经从整页（html）挪到右侧内容区自己的三个容器上：书架 / 设置 / 管理文件夹。
  // 这是「显式归零」的唯一入口：进新层 / 新页、回首页、切设置页签时把三个容器清 0；
  // 返回不再调用它，改走下面的 scrollRestore（按进入前的记忆还原）。
  CM.scrollTopAll = function () {
    ['#shelf-wrap', '#settings-page', '#roots-page'].forEach(sel => {
      const el = $(sel);
      if (el) el.scrollTop = 0;
    });
  };

  // 当前可见页面的滚动容器（书架 / 设置 / 管理文件夹三选一），键盘翻屏用它。
  CM.scrollBox = function () {
    if (CM.VIEW === 'settings') return $('#settings-page');
    if (CM.VIEW === 'roots') return $('#roots-page');
    return $('#shelf-wrap');
  };

  /* 滚动位置记忆：返回键要回到「进入之前停在哪」，而不是每次都被归零。
     键跟着视图状态走（同一层 / 同一页一个键）：
       shelf:<CUR> / read:<READ_CUR> / trash / settings:<tab> / roots。
     进入下一层前 scrollSave() 记下当前位置；返回落地后 scrollRestore() 按
     落地后的状态键取回来。没有记录过的新层仍然是 0（照旧从顶部进）。 */
  const SCROLL_MEM = Object.create(null);
  CM.scrollKey = function () {
    if (CM.VIEW === 'settings') return 'settings:' + (CM.STAB || 'general');
    if (CM.VIEW === 'roots') return 'roots';
    if (CM.TRASH) return 'trash';
    if (CM.READING) return 'read:' + (CM.READ_CUR || 'root');
    return 'shelf:' + (CM.CUR || 'root');
  };
  CM.scrollSave = function () {
    const box = CM.scrollBox();
    if (box) SCROLL_MEM[CM.scrollKey()] = box.scrollTop;
  };
  CM.scrollRestore = function () {
    const box = CM.scrollBox();
    if (!box) return;
    const v = SCROLL_MEM[CM.scrollKey()];
    box.scrollTop = (v === undefined ? 0 : v);
  };

  CM.toast = function (msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.remove('show'), 1900);
  };

  CM.applyTheme = function () {
    document.documentElement.dataset.theme = CM.S.theme;
    // 主题开关已经搬进设置页（左栏那颗「切换深浅色」删了），所以这里只换根节点属性；
    // 设置页里的下拉标签由 settings.js 自己在切换时同步。
  };

  CM.esc = s => String(s).replace(/[&<>"']/g,
    c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  // 「智能重命名」的唯一出口：开=服务端清洗过的 name，关=磁盘原名 raw。
  // 卡片标题、书架大标题、阅读器顶栏、中央信息层都走这里，不在各处再判断一次设置。
  CM.dispName = function (n) {
    if (!n) return '';
    if (CM.S.smartRename) return n.name || n.raw || '';
    return n.raw || n.name || '';
  };

  /* ------------------------------------------------------- 键盘：键位表
     键的统一写法：单字符小写（字母 / 数字 / 标点），空格写 space，
     其余用 KeyboardEvent.key 的小写形式（arrowup / pageup / escape / backspace…）。
     这样按键、显示、存取、比对只用一套字符串，不必在几处各写一遍映射。 */
  CM.keyId = function (e) {
    if (!e || typeof e.key !== 'string' || !e.key) return '';
    if (e.key === ' ') return 'space';
    return e.key.toLowerCase();
  };

  const KEY_NAMES = {
    arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
    space: '空格', pageup: 'PageUp', pagedown: 'PageDown',
    home: 'Home', end: 'End', escape: 'Esc', backspace: 'Backspace',
    enter: 'Enter', tab: 'Tab', delete: 'Delete',
  };
  CM.keyLabel = function (key) {
    if (!key) return '未设置';
    if (KEY_NAMES[key]) return KEY_NAMES[key];
    return key.length === 1 ? key.toUpperCase() : key;
  };

  // 旧的分段控件 CM.seg 已随设置抽屉删除：设置页只用下拉（.set-select）与开关（.set-toggle）。

  // 阅读进度按节点 id 存；旧格式带 chapter 字段，忽略以免误显示
  CM.progressOf = function (id) {
    const p = (CM.TREE.progress || {})[id];
    return (p && typeof p.page === 'number' && !('chapter' in p)) ? p.page : 0;
  };

  CM.pathOf = function (id) {
    // 回收站的伪节点不在目录树里（文件已经搬离库根），面包屑自己拼一条「回收站 / 书名」，
    // 阅读器顶栏就能照常显示这一册属于哪一页。
    const tn = (CM.TRASH_MAP && CM.TRASH_MAP[id]);
    if (tn) return [{id:'trash-root', name:'回收站'}, {id:id, name:tn.name}];
    const out = [];
    let n = CM.TREE.nodes[id];
    while (n) {
      out.unshift({id:n.id, name:n.name});
      n = n.parent ? CM.TREE.nodes[n.parent] : null;
    }
    return out;
  };

  /* 顶栏按钮统一手感：悬停提亮 → 按下略微缩小 + 更亮 → 松手回默认底色，
     指针仍停在按钮上也不再亮（.is-settled 压住悬停），离开按钮才恢复。
     覆盖三类：书架顶栏 .ct-btn、各整页顶栏 .back-btn、阅读器顶栏 .rbtn。
     左栏 .nav-item 有自己的一套四态动效，不在这里管。 */
  CM.bindTopbarPress = function () {
    const SEL = '.ct-btn,.back-btn,.reader-actions .rbtn';
    let held = null;

    document.addEventListener('pointerdown', e => {
      const b = e.target.closest(SEL);
      if (!b) return;
      held = b;
      b.classList.remove('is-settled');
      b.classList.add('is-press');
    });

    const settle = () => {
      if (!held) return;
      held.classList.remove('is-press');
      held.classList.add('is-settled');
      held = null;
    };
    document.addEventListener('pointerup', settle);
    document.addEventListener('pointercancel', settle);
    window.addEventListener('blur', settle);

    document.addEventListener('pointerout', e => {
      const b = e.target.closest(SEL);
      if (!b) return;
      if (e.relatedTarget && b.contains(e.relatedTarget)) return;
      b.classList.remove('is-settled');
    });
  };
  CM.bindTopbarPress();

  /* ------------------------------------ 取数据时的左栏指示（↻ 箭头）
     「书架首页」那一格在取数据时，图标淡出、原位换成一个 16px 的 ↻ 圆弧箭头，
     1.1s 一圈匀速自转；形状与左栏其它图标同一套画法（描线、`currentColor`、圆头圆角），
     所以颜色和质感跟旁边那颗一致。图形在 navspin.js，样式在 layout.css。
     沿革：这里先后试过「5 颗点横向冲刺」「conic-gradient + mask 的细环」「SVG 渐细弧带」，
     都不是「幅度与信息量不匹配、看着像加载条」，就是「细端被抗锯齿摊成灰、和淡轨道并排成两种颜色」。

     显隐只跟真实等待有关：CM.load（首拉 / 重拉目录树）、重新扫描、自动刷新、库根增删，
     都通过 busyBegin / busyEnd 计数 —— 多段流程叠在一起也不会提前收掉。
     极快的请求也不会让箭头闪一下：navspin.js 的规则是「至少转满一圈（1.1s）才熄，
     刷新真的结束就停」。旋转由它自己逐帧算角度（不是 CSS animation），所以刷新再久也只是
     一直转、不会停住，停的时候停在当前角度淡出、不回正。 */
  (function () {
    CM.busyBegin = function () { if (window.CMNavSpin) window.CMNavSpin.show(); };
    CM.busyEnd = function () { if (window.CMNavSpin) window.CMNavSpin.hide(); };
    // 包一段异步流程：成功 / 抛错都会收尾，异常不会让箭头一直转下去。
    // restart 参数保留旧签名（原来表示「从头重放一整段」），箭头没有「段」的概念，忽略即可。
    CM.withBusy = async function (fn) {
      CM.busyBegin();
      try { return await fn(); }
      finally { CM.busyEnd(); }
    };
  })();

  /* ------------------------------------------------ 整页视图的「壳」进出
     设置页、资源库页都是「盖住书架的一整页」：进页要藏起书架网格与右侧工具组、
     标题换成页名、返回箭头改成退出语义；退页反过来并重新渲染书架。
     这两步原先在 ui_panels / ui_roots 里各抄了一遍（连注释都一样），现在只留这一处；
     页面自身内容仍由各自的模块（settings.js / roots.js）负责。
     **这段不能删**：settings.js（设置页）与 roots.js（资源库页）都直接调它，
     删掉就是「点设置 / 点资源库 / 点封面后进不了下一页，界面停在书架上」。
     opts: {page, title, rail, backLabel}；rail 是左栏要亮起的按钮 id。 */
  CM.enterFullPage = function (opts) {
    const page = $('#' + opts.page);
    if (page) page.classList.remove('hidden');
    $('#shelf-wrap').classList.add('hidden');
    $('#cover-tools').classList.add('hidden');
    if (CM.railActive && opts.rail) CM.railActive(opts.rail);
    const h1 = $('#h1');
    if (h1 && opts.title) h1.textContent = opts.title;
    const back = $('#ct-back');
    if (back) {
      back.classList.remove('hidden');
      back.setAttribute('aria-label', opts.backLabel || '退出这一页');
    }
  };

  CM.leaveFullPage = function (opts) {
    const page = $('#' + opts.page);
    if (page) page.classList.add('hidden');
    $('#shelf-wrap').classList.remove('hidden');
    $('#cover-tools').classList.remove('hidden');
    if (CM.railActive && opts.rail) CM.railActive(opts.rail);
    const back = $('#ct-back');
    if (back) back.setAttribute('aria-label', '返回上一级');
    CM.render();          // 恢复标题 / 网格 / 返回箭头显隐
  };

  /* ---------------------------------------- 按钮不留焦点（统一焦点环的收尾）
     现象：用鼠标点过某个按钮（左栏 ⚙、＋、顶栏 ⋯ 等）之后再随便按一个键，
     Chromium 会把这个还带着焦点的按钮升级成 :focus-visible，于是画出一圈
     系统默认的 #E59700 橙框 —— 看着像「这个按钮被选中了」，跟按钮真实状态无关。
     顺带还有第二个坑：空格键会把带焦点的按钮再触发一次（刚点过设置，一按空格
     又开了一遍设置页）。
     做法：鼠标按下的那一刻就决定「这一下点完把焦点还给页面」，pointerup 时 blur。
     只处理 button —— 搜索框 / 下拉这类真要留住焦点的输入控件不动。
     纯键盘（Tab / 快捷键）过来的焦点仍会保留 :focus-visible，样式在 base.css 里换成
     自家的细描边，不再是系统橙框。 */
  (function () {
    let pending = null;
    document.addEventListener('pointerdown', e => {
      const b = e.target && e.target.closest && e.target.closest('button');
      pending = (b && !b.disabled) ? b : null;
    }, true);
    document.addEventListener('pointerup', e => {
      const b = pending; pending = null;
      if (!b) return;
      // 同一个按钮上的按下 / 抬起才算；提前在 mousedown 阶段 blur 会让部分按钮丢掉 click
      if (e.target === b || (b.contains && b.contains(e.target))) b.blur();
    }, true);
    document.addEventListener('pointercancel', () => { pending = null; }, true);
  })();

  return CM;
})();
