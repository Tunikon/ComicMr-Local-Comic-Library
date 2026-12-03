
(function () {
  const CM = window.CM, $ = CM.$, $$ = CM.$$;

  CM.PICK = {path:'', parent:'', open:false};
  CM.VIEW = 'shelf';            // 'shelf' = 书架网格；'roots' = 库管理页

  
  const ICO = {
    folder: '<svg class="ico-folder" viewBox="0 0 20 20" aria-hidden="true">'
          + '<path d="M2.6 15.4V6.1c0-.8.6-1.4 1.4-1.4h3.3c.3 0 .6.1.8.4l1.1 1.4h6.9'
          + 'c.8 0 1.4.6 1.4 1.4v7.5c0 .8-.6 1.4-1.4 1.4H4c-.8 0-1.4-.6-1.4-1.4z"/></svg>',
    trash:  '<svg class="ico-trash" viewBox="0 0 20 20" aria-hidden="true">'
          + '<path d="M4.2 6.4h11.6"/>'
          + '<path d="M7.9 4.1h4.2c.5 0 .9.4.9.9v1.4H7V5c0-.5.4-.9.9-.9z"/>'
          + '<path d="M5.7 6.4l.6 8.9c.05.8.7 1.4 1.5 1.4h4.4c.8 0 1.45-.6 1.5-1.4l.6-8.9"/>'
          + '<path d="M8.6 9.3v4.9M11.4 9.3v4.9"/></svg>',
    chevR:  '<svg class="ico-chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M8.3 6.6l3.4 3.4-3.4 3.4"/></svg>'
  };

  /* 某个库根下有多少本书：服务端 /api/roots 已经在 store_roots.describe()
     里按磁盘路径前缀数好了（树里不带 path，前端数不出来）。 */
  CM.countBooks = function (root) {
    return (root && typeof root.books === 'number') ? root.books : 0;
  };

  /* ------------------------------------------------------------ 页面渲染 */
  CM.renderRootsPage = async function () {
    const box = $('#roots-rows');
    if (!box) return;
    const r = await CM.api('/api/roots');
    if (!r || !r.roots) return;
    if (!r.roots.length) {
      box.innerHTML = '<div class="roots-empty">还没有库根目录，点上面的按钮添加一个本机文件夹</div>';
      return;
    }
    box.innerHTML = r.roots.map(x => {
      const n = CM.countBooks(x);
      return `<div class="root-row${x.exists ? '' : ' is-missing'}">`
        + ICO.folder
        + `<b class="rr-name">${CM.esc(x.name)}${x.exists ? '' : ' <span class="rr-warn">路径已失效</span>'}</b>`
        + `<span class="rr-path">${CM.esc(x.path)}</span>`
        + `<span class="rr-count">${n} 本漫画</span>`
        + `<button class="rr-del" data-path="${CM.esc(x.path)}" aria-label="移除这个库根">${ICO.trash}</button>`
        + `</div>`;
    }).join('');
    $$('#roots-rows .rr-del').forEach(b => {
      b.onclick = e => { e.stopPropagation(); CM.removeRoot(b.dataset.path); };
    });
  };

  /* --------------------------------------------------- 整页的进 / 退（缓动）
     与书架层级切换同一套口径（整块 #main 一起动）：进场是「整页从下方升上来 256ms」，
     退场是「整页整体下坠 160ms」，都走 CM.viewFx，不在这里另写一套。
     左侧「资源库」是顶层入口：从任何界面（含设置页）点它都是上移出现，
     所以这里也要把另一个整页收掉，避免两页叠着。 */
  CM.openRootsPage = function () {
    if (CM.VIEW === 'roots') return;
    if (CM.fxBusy && CM.fxBusy()) return;   // 整页动画没播完，先别叠第二次切换
    // 左栏「资源库」在阅读态也能点：先把阅读器浮层收掉，否则整页会被它盖住
    if (CM.reading && CM.reading()) CM.closeRead();
    // 进资源库前记下书架停在哪；退出这一页时还原，而不是回到顶部。
    if (CM.scrollSave) CM.scrollSave();
    const wasSettings = CM.VIEW === 'settings';
    if (wasSettings && CM.closeSetMenu) CM.closeSetMenu(true);   // 收起设置页的下拉浮层（立即）
    CM.VIEW = 'roots';
    CM.viewFx('in', () => {
      const menu = $('#ct-menu');
      if (menu) menu.classList.add('hidden');
      if (wasSettings) $('#settings-page').classList.add('hidden');
      // 选中块跟着页面走（从设置页切过来时也要换到「资源库」）
      CM.enterFullPage({ page: 'roots-page', title: '资源库', rail: 'btn-roots', backLabel: '退出这一页' });
      CM.scrollTopAll();
      CM.renderRootsPage();
    });
  };

  CM.closeRootsPage = function (done) {
    if (CM.VIEW !== 'roots') { if (done) done(); return; }
    if (CM.fxBusy && CM.fxBusy()) return;
    CM.VIEW = 'shelf';
    CM.openBrowse(false);
    CM.viewFx('back', () => {
      // 退出资源库：选中块回到「书库首页」；如果进来之前停在回收站，就还给它
      CM.leaveFullPage({ page: 'roots-page', rail: CM.TRASH ? 'btn-bin' : 'btn-home' });
      if (CM.scrollRestore) CM.scrollRestore();
      if (done) done();
    });
  };

  /* ------------------------------------------------------- 文件夹选择面板 */
  CM.openBrowse = function (open) {
    const box = $('#roots-browse');
    if (!box) return;
    const want = (open === undefined) ? !CM.PICK.open : !!open;
    CM.PICK.open = want;
    if (!want) CM.closeRbMenu();
    box.classList.toggle('hidden', !want);
    const btn = $('#roots-add');
    if (btn) btn.classList.toggle('is-open', want);
    if (want) CM.browseTo(CM.PICK.path || '');
  };

  CM.browseTo = async function (path) {
    CM.closeRbMenu();
    const d = await CM.api('/api/browse?path=' + encodeURIComponent(path || ''));
    CM.PICK.path = d.path || '';
    CM.PICK.parent = d.parent || '';
    $('#rb-path').textContent = d.path || '此电脑（选择磁盘）';

    // 一行一个文件夹：单击进去看下一层；右键（或点这行右侧的「设为库根」）
    // 直接把这一层设为库根 —— 不再用双击，双击在列表里太容易误触。
    const rows = d.folders.map(f => `
      <div class="rb-row" data-path="${CM.esc(f.path)}">
        <span class="rb-ico">${ICO.folder}</span>
        <span class="rb-name">${CM.esc(f.name)}</span>
        <span class="rb-act">
          <button class="rb-set" type="button" data-path="${CM.esc(f.path)}">设为库根</button>
        </span>
      </div>`).join('');
    $('#rb-list').innerHTML = rows || '<div class="rb-empty">这一层没有子文件夹</div>';
    let lastPath = '', lastAt = 0;
    $$('#rb-list .rb-row').forEach(row => {
      row.onclick = () => {
        // 双击的第二下直接吞掉：以前双击是「设为库根」，现在只认右键；
        // 不拦的话连点两下会一口气进两层。
        const now = Date.now();
        if (row.dataset.path === lastPath && now - lastAt < 330) { lastPath = ''; lastAt = 0; return; }
        lastPath = row.dataset.path; lastAt = now;
        CM.browseTo(row.dataset.path);
      };
      row.oncontextmenu = e => {
        e.preventDefault(); e.stopPropagation();
        CM.openRbMenu(row.dataset.path, e.clientX, e.clientY);
      };
    });
    $$('#rb-list .rb-set').forEach(b => {
      b.onclick = e => { e.stopPropagation(); CM.addRoot(b.dataset.path); };
    });
    // 「上一层」在磁盘根目录回「此电脑」那一层（parent 为空），到磁盘列表就禁用
    const up = $('#rb-up');
    if (up) up.disabled = !CM.PICK.path;
    if (d.error) CM.toast(d.error);
  };

  /* ---------------------------------------------------------- 文件夹右键菜单 */
  /* 双击在列表里太容易误触（点快了就变成加库根），改成右键：位置跟随鼠标，
     贴右 / 贴底时夹进视口。菜单材质与顶栏下拉、封面右键菜单同源。 */
  CM.openRbMenu = function (path, x, y) {
    const m = $('#rb-menu');
    if (!m || !path) return;
    const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
    m.innerHTML = `<button class="rb-menu-item" type="button">${ICO.folder}<span>设为库根</span></button>`
      + `<div class="rb-menu-path">${CM.esc(name)}</div>`;
    m.classList.remove('hidden');
    const pad = 8, w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(pad, Math.min(x, window.innerWidth - w - pad)) + 'px';
    m.style.top = Math.max(pad, Math.min(y + 2, window.innerHeight - h - pad)) + 'px';
    m.querySelector('.rb-menu-item').onclick = () => { CM.closeRbMenu(); CM.addRoot(path); };
  };

  CM.closeRbMenu = function () {
    const m = $('#rb-menu');
    if (m) m.classList.add('hidden');
  };

  /* ------------------------------------------------------------ 增 / 删 */
  CM.afterRootsChange = async function (r) {
    CM.CUR = 'root'; CM.clearSearch();
    await CM.load();                     // 重新拉目录树；VIEW=roots 时只刷这一页
    CM.toast(`${r.msg} · 现在 ${r.nodes} 个节点`);
  };

  CM.addRoot = async function (path) {
    if (!path || !path.trim()) { CM.toast('先选择一个文件夹，或粘贴完整路径'); return; }
    CM.toast('正在添加并重新扫描…');
    // 服务端加根 = 重新扫整个新目录，耗时在几秒级，整段都算刷新中
    await CM.withBusy(async () => {
      const r = await CM.post('/api/roots/add', {path:path.trim()});
      if (!r.ok) { CM.toast(r.msg || '添加失败'); return; }
      CM.openBrowse(false);                // 加完收起面板，回到库根列表
      await CM.afterRootsChange(r);
    });
  };

  CM.removeRoot = async function (path) {
    await CM.withBusy(async () => {
      const r = await CM.post('/api/roots/remove', {path});
      if (!r.ok) { CM.toast(r.msg || '移除失败'); return; }
      await CM.afterRootsChange(r);
    });
  };

  /* ------------------------------------------------------------ 绑定 */
  CM.initRoots = function () {
    const btn = $('#btn-roots');
    if (btn) btn.onclick = () => CM.openRootsPage();
    $('#roots-add').onclick = () => CM.openBrowse();
    $('#rb-up').onclick = () => {
      if (!CM.PICK.path) return;                 // 已经在「此电脑」这一层
      CM.browseTo(CM.PICK.parent || '');         // 磁盘根目录 → 回到磁盘列表
    };
    $('#rb-manual-add').onclick = () => CM.addRoot($('#rb-manual').value);
    $('#rb-manual').onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); CM.addRoot(e.target.value); }
    };
    // 点别处 / 滚动列表就把右键菜单收掉，避免它跟着一行已经滚走的文件夹悬在那
    document.addEventListener('mousedown', e => {
      if (!(e.target instanceof Element) || !e.target.closest('#rb-menu')) CM.closeRbMenu();
    });
    const list = $('#rb-list');
    if (list) list.addEventListener('scroll', () => CM.closeRbMenu(), {passive:true});
  };
})();
