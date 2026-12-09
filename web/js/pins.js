/* pins.js —— 「指定排序」（锁定顺序）的界面部分，规则全在 toolbar.js 的 sortIds。

   用户口径（2026-12-01）：以前靠把两个文件夹改名成「1A-收藏」「1B-完结」把前缀顶到最前，
   嫌难看。要的是「多选几项 → 点『指定排序』→ 它们按右上角序号 1、2、3… 的顺序
   固定排在这一层的最前」，**其余没指定的照旧按当前排序规则（标题 A-Z 等）依次排**。

   阶段 159 改成**实时编辑态**（用户口径）：
     · 在多选态点「指定排序」 → 自动把这一层已经锁定的项全部勾上，进入 pin-mode；
     · 之后点卡片 / 扫选，勾选顺序实时写回本层锁定列表，网格立即按新顺序重排；
       取消勾选也会实时把该项从锁定列表移除；全部取消 = 清空本层锁定；
     · 再点一次「指定排序」退出 pin-mode，同时清空当前所有勾选；
     · pin-mode 中按钮呼吸浅紫色（pins.css），其他批量动作暂时收起，避免误用。

   数据规则仍在 toolbar.js：
     · 本文件只改「谁被锁 / 顺序」：CM.pinSelected(当前选中顺序)，按层存 comicmr-pins；
     · 每次重画网格后给锁定卡挂 .is-pinned + 左上角名次角标（pins.css）；
     · 右键「取消排序锁定」保留，pin-mode 中会同步把该卡移出选择集。

   回收站 /「当前阅读」是跨全库的特殊列表，不参与锁定（顶栏按钮在这两页也收起来）。 */
(function () {
  const CM = window.CM;
  let pinMode = false;      // 当前是否在「指定排序」实时编辑态
  let applying = false;     // 自动勾选锁定项时压住 onSelectChanged，避免边勾边重写

  /* 这一层现在锁了哪些（顺序 = 锁定名次）。回收站 / 当前阅读没有「层」，一律当没锁。 */
  function pinList() {
    if (CM.TRASH || CM.READING) return [];
    return CM.pinsOf ? CM.pinsOf(CM.pinsKey()) : [];
  }

  function paintPins() {
    const list = pinList();
    const order = new Map(list.map((id, i) => [id, i + 1]));
    document.querySelectorAll('#grid .card').forEach(c => {
      const n = order.get(c.dataset.id);
      if (n) {
        c.classList.add('is-pinned');
        c.dataset.pin = String(n);
        c.title = '指定排序第 ' + n + ' 位';
      } else {
        c.classList.remove('is-pinned');
        delete c.dataset.pin;
        if (c.title && c.title.indexOf('指定排序第 ') === 0) c.title = '';
      }
    });
  }
  CM.paintPins = paintPins;

  /* 只认当前这一层的孩子：跨层 / 回收站伪节点一律过滤掉。
     空文件夹不在 TREE 里，但这里只处理被勾选的卡片，所以用 parent / children 双保险。 */
  function inLayer(ids) {
    const cur = CM.CUR || 'root';
    const nodes = (CM.TREE && CM.TREE.nodes) || {};
    const kids = (nodes[cur] && nodes[cur].children) || [];
    const kidSet = new Set(kids.map(String));
    return (ids || []).filter(id => {
      const n = CM.nodeOf ? CM.nodeOf(id) : nodes[id];
      if (!n) return false;
      return String(n.parent) === String(cur) || kidSet.has(String(id));
    });
  }

  /* 把当前选择集（插入顺序）写回本层锁定列表，并按新顺序重画。
     扫选进行中只更新锁定数据、不重排网格：卡片不能在指针底下边扫边跳；
     松手后的 sweep-end 通知会再走一次 syncPins({sweeping:false}) 补重排。 */
  function syncPins(opts) {
    if (!pinMode || applying) return;
    opts = opts || {};
    const ids = inLayer(CM.selectIds ? CM.selectIds() : []);
    if (CM.pinSelected) CM.pinSelected(ids);
    paintPins();
    if (!opts.sweeping && CM.render) CM.render();
  }

  function paintMode() {
    const btn = document.getElementById('ct-pin');
    document.body.classList.toggle('pin-mode', pinMode);
    if (btn) {
      btn.classList.toggle('is-pin-mode', pinMode);
      btn.setAttribute('aria-pressed', pinMode ? 'true' : 'false');
    }
  }

  /* ---------------------------------------------------------------- 进入 / 退出编辑态 */
  function enterPinMode() {
    if (CM.TRASH || CM.READING) { CM.toast('这一页不支持指定排序'); return; }
    if (!CM.TREE || !CM.TREE.nodes) { CM.toast('书库还没加载完'); return; }

    // 重置成「只有锁定项被选中」：先退出再进多选，避免把之前随手勾的临时选择带进来
    if (CM.selectOn && CM.selectOn()) CM.setSelectMode(false);
    CM.setSelectMode(true);

    pinMode = true;
    paintMode();

    // 自动勾上本层所有仍存在的锁定项（顺序照旧 = 锁定名次 1、2、3…）
    applying = true;
    const pinned = inLayer(pinList());
    pinned.forEach(id => { if (CM.nodeOf && CM.nodeOf(id)) CM.toggleSel(id); });
    applying = false;

    // 用当前选择集再写一次：顺手清掉已经失效的旧 id（改名 / 删除 / 移层后的残留）
    syncPins({});
    CM.toast('已进入指定排序：点卡片实时调整，再点一次退出');
  }

  function exitPinMode(opts) {
    opts = opts || {};
    if (!pinMode) return;
    pinMode = false;
    applying = false;
    paintMode();
    // 退出编辑态就取消所有勾选，避免把「指定排序」时的选择带进普通多选操作。
    // silent 来自退出多选本身：外层 setSelectMode(false) 会统一清空，这里不用重复。
    if (!opts.silent && CM.clearSel) CM.clearSel();
    if (!opts.silent) CM.toast('已退出指定排序，已取消所有选中');
  }

  CM.isPinMode = () => pinMode;
  CM.enterPinMode = enterPinMode;
  CM.exitPinMode = exitPinMode;

  /* ---------------------------------------------------------------- 顶栏按钮
     点第一下：进入实时编辑态；点第二下：退出编辑态（不是退出多选）。 */
  const btn = document.getElementById('ct-pin');
  if (btn) btn.onclick = function () {
    if (!CM.selectOn || !CM.selectOn()) { CM.toast('先进多选模式再操作指定排序'); return; }
    if (pinMode) exitPinMode();
    else enterPinMode();
  };

  /* ---------------------------------------------------------------- 选择集 -> 锁定列表
     select-mode.js 在卡片点击 / 扫选改完选择集后统一通知这里。 */
  CM.onSelectChanged = function (meta) {
    if (!pinMode || applying) return;
    syncPins({ sweeping: !!(meta && meta.sweeping) });
  };

  /* 退出多选（按钮、返回、换层、进整页）时自动结束 pin-mode；切换函数保留原逻辑。 */
  const setSelectMode = CM.setSelectMode;
  CM.setSelectMode = function (v) {
    if (!v && pinMode) exitPinMode({ silent: true });
    return setSelectMode.apply(this, arguments);
  };

  /* 右键「取消排序锁定」：pin-mode 中把该卡也移出选择集，否则下一次选择变化
     会按旧选择把它重新写回锁定列表。 */
  const unpin = CM.unpin;
  if (typeof unpin === 'function') {
    CM.unpin = function (id) {
      const r = unpin.apply(this, arguments);
      if (pinMode && CM.selectOn && CM.selectOn()) {
        const sel = CM.selectIds ? CM.selectIds() : [];
        if (sel.indexOf(id) >= 0 && CM.toggleSel) CM.toggleSel(id);
      }
      return r;
    };
  }

  /* ---------------------------------------------------------------- 与重画网格的接缝
     select-mode.js 已经把 CM.render 包过一层（贴多选序号），这里再包一层贴锁定角标：
     排序 / 筛选 / 搜索 / 刷新 / 换层之后都会重走 CM.render，角标自然跟着走。 */
  const render = CM.render;
  CM.render = function () {
    render.apply(this, arguments);
    paintPins();
  };

  paintMode();
  paintPins();
})();
