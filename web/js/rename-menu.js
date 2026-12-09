/* rename-menu.js —— 设置页「智能重命名」那颗 ⚙ 的浮层，以及重命名配置的落盘。

   打开时贴在齿轮正下方，两段内容：
     ① 默认预设 —— 从文件夹名里认出卷号，显示成「第 x 卷」，单条开关；
     ② JMComic 规则 —— 7 条可勾选/可拖动排序的字段，面板可滚动。
   任何改动都写回 data/rename.json，后端原地重算节点标题，随后这里重新拉一次树；
   只改显示名，磁盘上的目录名一个字节都不动。
   点面板外面、按 Esc 都收起（Esc 走捕获阶段并拦下，否则会连带把设置页一起退掉）。

   从 settings.js 拆出来：它自带内存态（RM）、落盘节流、拖拽排序和一整块浮层渲染，
   和设置页那几行「点睛/label/下拉」不是一类东西，也基本不共用局部变量。
   依赖：core.js 的 CM / $；设置页在打开齿轮时调 CM.rmSync() + CM.toggleRenameMenu()，
   退出设置页时调 CM.closeRenameMenu()，因此本文件必须排在 settings.js 之前。 */

(function renameMenu() {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

/* ---------------------------------------------------- 智能重命名浮层（界面）
   点「智能重命名」行尾那颗 ⚙ 打开，贴在齿轮正下方。两段内容：
     ① 默认预设 —— 从文件夹名里认出卷号，显示成「第 x 卷」，单条开关；
     ② JMComic 规则 —— 6 条可勾选规则，条目比上段多，所以面板高度留足、可滚动。
   **本轮只做界面**：勾选状态存在 RM（内存）里，不落盘、也不动磁盘上的目录名；
   接功能时把 RM 接到 util_common.display_name / 扫描侧即可，这里不用再改。 */
const RM_W = 392;            // 面板宽：够放进「规则名 + 原名 → 新名」两行而不折行
/* 七条 = JMComic 客户端「人工改名」用的字段：车号 + 六个槽位（见
   JMComic-Crawler-Python/local/app/manual_rename.py 的 SLOT_ORDER / SLOT_LABEL），
   框里只写字段名，不带说明文字；车号是命名的必填前缀，所以排在最前 */
const RM_JM = [
  ['aid',    '车号'],
  ['person', '作者'],
  ['circle', '社团'],
  ['hanhua', '汉化组'],
  ['expo',   '展号'],
  ['work',   '作品'],
  ['title',  '标题'],
];
// 规则顺序（可拖动排序）：单独存一份 key 数组，渲染按它走；默认值就是 RM_JM 的原始顺序
const RM_ORDER_DEF = RM_JM.map(row => row[0]);
const RM_DEF = { volume: true, jmAll: true,
                 jm: { aid: true, person: true, circle: true, hanhua: true, expo: true, work: true, title: true },
                 order: RM_ORDER_DEF.slice() };
const RM = { volume: RM_DEF.volume, jmAll: RM_DEF.jmAll, jm: Object.assign({}, RM_DEF.jm), order: RM_DEF.order.slice() };

/* ---------------------------------------------------- 配置落盘（与书库联动）
   RM 是浮层里的内存态；任何改动都写回 data/rename.json，随后重建目录树，
   卡片标题就按新配置重新生成 —— 只改显示名，磁盘上的目录名一个字节都不动。
   默认预设开 → 七个字段用空格连接；关 → 用下划线。 */
let rmSaveT = null;

function rmSave() {
  const cfg = { volume: RM.volume, jmAll: RM.jmAll,
                jm: Object.assign({}, RM.jm), order: RM.order.slice() };
  if (rmSaveT) clearTimeout(rmSaveT);
  rmSaveT = setTimeout(async () => {
    rmSaveT = null;
    try {
      /* 这些开关只影响显示名：后端落盘后原地重算节点标题（毫秒级），
         不再触发 /api/rescan 全量重扫磁盘，所以这里只重新拉一次树。 */
      await CM.post('/api/rename/config', cfg);
      await CM.load();
    } catch (e) { /* 存不上就保持内存态，不打断手上的操作 */ }
  }, 350);
}

// 进浮层前跟后端对齐一次：刷新页面后开关不会跳回默认
let rmSynced = false;

async function rmSync() {
  if (rmSynced) return;
  rmSynced = true;
  try {
    const r = await CM.api('/api/jmcomic');
    const c = r && r.config;
    if (!c) return;
    RM.volume = !!c.preset;
    RM.jmAll = !!c.jmAll;
    if (c.jm) RM_JM.forEach(row => { RM.jm[row[0]] = !!c.jm[row[0]]; });
    if (Array.isArray(c.order)) {
      const keep = c.order.filter(k => RM_JM.some(row => row[0] === k));
      RM.order = keep.concat(RM_ORDER_DEF.filter(k => keep.indexOf(k) < 0));
    }
  } catch (e) { /* 后端没起也不影响打开界面 */ }
}

/* 分区：启用的条永远排在前面，停用的永远压在下面 —— 任何状态变化后渲染前调一次，
   顺序就只有一种合法形态，停用条既不能被拖动、也没机会挤到启用条中间 */
function rmNormalizeOrder() {
  const on = RM.order.filter(k => RM.jm[k]);
  const off = RM.order.filter(k => !RM.jm[k]);
  RM.order = on.concat(off);
}

/* 一条规则 = 一根可拖动的透明白框条：框里只有标签库名（不带说明），右端圆形斜杠是唯一操作入口 ——
   按一下停用（并沉到列表末尾），再按一下恢复。停用态用 `.is-off` 表达（框线更淡、名称压暗）。 */
function rmChecksHtml() {
  return RM.order.map(function (k) {
    const row = RM_JM.filter(r => r[0] === k)[0];
    if (!row) return '';
    const name = row[1], off = !RM.jm[k];
    return '<div class="rm-check' + (off ? ' is-off' : '') + '" data-k="' + k + '">'
      + '<span class="rm-check-txt">'
      + '<span class="rm-check-name">' + CM.esc(name) + '</span>'
      + '</span>'
      + '<button class="rm-ban" type="button" aria-pressed="' + (off ? 'true' : 'false')
      + '" aria-label="' + (off ? '恢复这条规则' : '停用这条规则') + '">'
      + '<svg viewBox="0 0 14 14" aria-hidden="true">'
      + '<circle cx="7" cy="7" r="5.4"/><path d="M3.4 10.6 10.6 3.4"/>'
      + '</svg>'
      + '</button>'
      + '</div>';
  }).join('');
}

function renameMenuHtml() {
  rmNormalizeOrder();
  return ''
    + '<div class="rm-head">'
    +   '<button class="rm-close" type="button" aria-label="关闭智能重命名设置">'
    +     '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 2.2 9.8 9.8M9.8 2.2 2.2 9.8"/></svg>'
    +   '</button>'
    +   '<div class="rm-title">智能重命名</div>'
    + '</div>'
    + '<div class="rm-body">'
    +   '<div class="rm-preset-line">'
    +     '<span class="rm-preset-label">默认预设</span>'
    +     '<button class="set-toggle' + (RM.volume ? ' on' : '') + '" id="rm-tog-volume" type="button"'
    +       ' aria-expanded="' + (RM.volume ? 'true' : 'false') + '">'
    +       '<span class="st-track"><span class="st-knob"></span></span>'
    +       '<span class="st-state">' + (RM.volume ? '开' : '关') + '</span>'
    +     '</button>'
    +   '</div>'
    +   '<div class="rm-fold' + (RM.volume ? '' : ' is-collapsed') + '" id="rm-fold-volume"><div class="rm-fold-in">'
    +     '<div class="rm-row-desc">单本「第 X 卷」；多本把 _ · ‐ ~ ｜ 换成空格。<br>'
    +       '适用 JMComic 规则的目录不适用「第 X 卷」规则。</div>'
    +     '<div class="rm-eg">'
    +       '<span class="rm-eg-label">示例：</span>'
    +       '<div class="rm-eg-rows">'
    +         '<i>第3巻</i><span class="rm-eg-arrow">→</span><b>第 3 卷</b>'
    +         '<i>标题_副标题·番外</i><span class="rm-eg-arrow">→</span><b>标题 副标题 番外</b>'
    +       '</div>'
    +     '</div>'
    +   '</div></div>'
    +   '<div class="rm-list' + (RM.jmAll ? '' : ' is-all-off') + '">'
    +     '<div class="rm-group-head"><span class="rm-group-title">JMComic 规则</span>'
    +       '<div class="rm-group-right">'
    +         '<button class="set-toggle' + (RM.jmAll ? ' on' : '') + '" id="rm-tog-jm" type="button"'
    +           ' aria-expanded="' + (RM.jmAll ? 'true' : 'false') + '">'
    +           '<span class="st-track"><span class="st-knob"></span></span>'
    +           '<span class="st-state">' + (RM.jmAll ? '开' : '关') + '</span>'
    +         '</button>'
    +       '</div></div>'
    +     '<div class="rm-fold' + (RM.jmAll ? '' : ' is-collapsed') + '" id="rm-fold-jm"><div class="rm-fold-in">'
    +       '<div class="rm-row-desc">仅对 E:\\ACGN资源\\本子 及其子目录内的条目生效。</div>'
    +       rmChecksHtml()
    +     '</div></div>'
    +   '</div>'
    + '</div>'
    + '<div class="rm-foot">'
    +   '<button class="set-btn" id="rm-reset" type="button">恢复默认</button>'
    + '</div>';
}

let rmCloseT = null;

function closeRenameMenu() {
  const m = $('#rename-menu');
  if (!m || m.classList.contains('hidden')) return;
  if (rmCloseT) { clearTimeout(rmCloseT); rmCloseT = null; }
  m.classList.add('is-closing');
  rmCloseT = setTimeout(() => {
    m.classList.add('hidden');
    m.classList.remove('is-closing');
    m.style.visibility = '';
    rmCloseT = null;
  }, 120);
}
CM.closeRenameMenu = closeRenameMenu;   // 收起要用时对外可见（和 CM.closeSetMenu 同一个理由）

/* 改完 RM 之后重画一次面板：整块重建最省事，但要把 .rm-body 的滚动位置接回来，
   否则停在规则区中段时一按斜杠就跳回顶。 */
function rmRebuild(anchor, m, mutate) {
  const body = m.querySelector('.rm-body');
  const sc = body ? body.scrollTop : 0;
  if (mutate) mutate();
  openRenameMenu(anchor);
  const nb = m.querySelector('.rm-body');
  if (nb) nb.scrollTop = sc;
}

function openRenameMenu(anchor) {
  const m = $('#rename-menu');
  if (!m || !anchor) return;
  if (rmCloseT) { clearTimeout(rmCloseT); rmCloseT = null; }
  m.classList.remove('is-closing');
  m.innerHTML = renameMenuHtml();

  /* 先「隐形显示」量一次真实高度（max-height 生效后才有确定值），拿到高度再定位、
     最后显形 —— 否则面板会先在左上角闪一帧才跳到位。 */
  m.style.visibility = 'hidden';
  m.classList.remove('hidden');
  m.style.width = RM_W + 'px';
  const r = anchor.getBoundingClientRect();
  const w = RM_W + 2;                       // 左右各 1px 边框
  const h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.left - 1, window.innerWidth - w - 8)) + 'px';
  let top = r.bottom + 6;                   // 默认贴在齿轮下沿
  if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
  m.style.top = top + 'px';
  m.style.visibility = '';

  const closeBtn = m.querySelector('.rm-close');
  if (closeBtn) closeBtn.onclick = e => { e.stopPropagation(); closeRenameMenu(); };

  /* 默认预设那颗开关：就地切类名不重建节点（滑动过渡才播得出）；
     关掉时把这一段的说明与示例整块折起来，只留标题行 */
  const vol = m.querySelector('#rm-tog-volume');
  const foldV = m.querySelector('#rm-fold-volume');
  if (vol) vol.onclick = () => {
    RM.volume = !RM.volume;
    vol.classList.toggle('on', RM.volume);
    vol.setAttribute('aria-expanded', RM.volume ? 'true' : 'false');
    const st = vol.querySelector('.st-state');
    if (st) st.textContent = RM.volume ? '开' : '关';
    if (foldV) foldV.classList.toggle('is-collapsed', !RM.volume);
    rmSave();
  };

  /* JMComic 规则的总开关：关掉后整块规则不生效 —— 条整块折起来、只剩标题行，
     同时给列表挂上 is-all-off（万一折起动画被打断，条本身也不接受操作） */
  const jmTog = m.querySelector('#rm-tog-jm');
  const foldJ = m.querySelector('#rm-fold-jm');
  const jmList = m.querySelector('.rm-list');
  if (jmTog) jmTog.onclick = () => {
    RM.jmAll = !RM.jmAll;
    jmTog.classList.toggle('on', RM.jmAll);
    jmTog.setAttribute('aria-expanded', RM.jmAll ? 'true' : 'false');
    const st = jmTog.querySelector('.st-state');
    if (st) st.textContent = RM.jmAll ? '开' : '关';
    if (jmList) jmList.classList.toggle('is-all-off', !RM.jmAll);
    if (foldJ) foldJ.classList.toggle('is-collapsed', !RM.jmAll);
    rmSave();
  };

  /* JMComic 规则：右端圆形斜杠是唯一操作入口 —— 按一下停用，这条就沉到停用区末尾（并置灰），
     再按一下恢复启用、回到启用区末尾；条本身用 pointer 事件自己实现拖拽（不用 HTML5 draggable，
     那套只能带一个浏览器默认的半透明拖影，做不到「整条跟着鼠标走」）。
     被停用的条不参与排序：不能拖，且永远压在启用条下方 —— 启用条之间才可互换位置。 */
  m.onpointerdown = () => {
    m.querySelectorAll('.rm-check').forEach(x => {
      x.classList.remove('drag-over-top', 'drag-over-bottom');
      x.style.transform = '';   // 上一次拖拽若被系统中断，条会停在错位处，这里一并复位
    });
  };
  m.querySelectorAll('.rm-check').forEach(el => {
    const k = el.dataset.k;

    const ban = el.querySelector('.rm-ban');
    if (ban) {
      /* 斜杠常态 30% 灰、悬停半亮、按住那一下全亮，抬手渐隐回灰 */
      ban.onpointerdown = () => ban.classList.add('is-press');
      const unpress = () => setTimeout(() => ban.classList.remove('is-press'), 170);
      ban.addEventListener('pointerup', unpress);
      ban.addEventListener('pointercancel', unpress);
    }
    if (ban) ban.onclick = e => {
      e.stopPropagation();
      if (!k) return;
      rmRebuild(anchor, m, () => {
        RM.jm[k] = !RM.jm[k];
        const on = RM.order.filter(x => x !== k && RM.jm[x]);
        const off = RM.order.filter(x => x !== k && !RM.jm[x]);
        // 停用 → 落到停用区末尾；恢复 → 回到启用区末尾（停用区永远在下方，所以只能这么接）
        RM.order = RM.jm[k] ? on.concat([k], off) : on.concat(off, [k]);
      });
      rmSave();
    };

    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      if (!RM.jmAll) return;                                          // 总开关关着，整块不许动
      if (!RM.jm[k]) return;                                          // 停用的条不给拖
      if (e.target.closest && e.target.closest('.rm-ban')) return;   // 点斜杠走它自己的 click

      const rows = Array.prototype.slice.call(m.querySelectorAll('.rm-check'));
      const startIdx = rows.indexOf(el);
      const maxIdx = RM.order.filter(x => RM.jm[x]).length - 1;   // 启用区最后一格，往下一律不许
      const startY = e.clientY;
      const rowH = el.getBoundingClientRect().height + 14;   // 条高 + 上下各 7px 的间距
      let moved = false;
      let curIdx = startIdx;

      const onMove = ev => {
        const dy = ev.clientY - startY;
        if (!moved && Math.abs(dy) > 3) {
          moved = true;
          el.classList.add('rm-dragging');
        }
        if (!moved) return;
        el.style.transform = 'translateY(' + dy + 'px)';     // 整条跟着鼠标，只走垂直方向
        const steps = Math.round(dy / rowH);
        curIdx = Math.max(0, Math.min(maxIdx, startIdx + steps));   // 落点只允许落在启用区里
        /* 其余条实时让位：被跨过的那几条整体挪一格，拖动的条走到哪儿、空当就出现在哪儿 */
        rows.forEach((x, i) => {
          if (x === el) return;
          let shift = 0;
          if (curIdx > startIdx && i > startIdx && i <= curIdx) shift = -rowH;
          else if (curIdx < startIdx && i >= curIdx && i < startIdx) shift = rowH;
          x.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
        });
      };

      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        el.style.transform = '';
        el.classList.remove('rm-dragging');
        rows.forEach(x => { x.style.transform = ''; });        // 让位复位（重建前同一帧完成，看不到闪）
        if (!moved || curIdx === startIdx) return;
        const arr = RM.order.filter(x => x !== k);
        arr.splice(curIdx, 0, k);
        rmRebuild(anchor, m, () => { RM.order = arr; });
        rmSave();
      };

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });
  });

  /* 恢复默认 = 只开「默认预设」，其余开关（JMComic 总开关与 6 条单条规则）一律关掉 */
  const rst = m.querySelector('#rm-reset');
  if (rst) rst.onclick = () => {
    RM.volume = true;
    RM.jmAll = false;
    RM_JM.forEach(row => { RM.jm[row[0]] = false; });
    RM.order = RM_ORDER_DEF.slice();              // 顺序也一起回默认
    openRenameMenu(anchor);                 // 整块重建成默认态，比逐个还原省事
    rmSave();
  };
}

function toggleRenameMenu(anchor) {
  const m = $('#rename-menu');
  if (m && !m.classList.contains('hidden')) { closeRenameMenu(); return; }
  openRenameMenu(anchor);
}

/* 点面板外面收起；按 Esc 也收起 —— Esc 走捕获阶段并拦下，
   否则同一个 Esc 还会把设置页一起退掉。齿轮本身不算「外面」，交给它自己的 onclick 切换。 */
document.addEventListener('pointerdown', e => {
  const m = $('#rename-menu');
  if (!m || m.classList.contains('hidden')) return;
  const t = e.target;
  if (t && t.closest && (t.closest('#rename-menu') || t.closest('#sp-rename-gear'))) return;
  closeRenameMenu();
}, true);
document.addEventListener('keydown', e => {
  const m = $('#rename-menu');
  if (!m || m.classList.contains('hidden')) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRenameMenu(); }
}, true);

  /* 对外只有四个入口：设置页的齿轮、退出设置页、以及「与后端对齐」各用一个。 */
  CM.openRenameMenu = openRenameMenu;
  CM.toggleRenameMenu = toggleRenameMenu;
  CM.closeRenameMenu = closeRenameMenu;
  CM.rmSync = rmSync;
})();
