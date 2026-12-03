/* keys.js —— 全局键盘规则（独立模块，便于单独验证）。

键位来自设置页「快捷键」里可改的 CM.S.keymap（见 core.js 的 CM.KEYS_DEF 默认表），
这里只负责「按下某个键 → 执行哪个动作」，不再硬编码任何键名：

    上一页（随阅读方向）/ 下一页（随阅读方向）  默认 ↑ / ↓，漫画方向下互换
    向左 / 向右                                默认 ← / →，固定字面左右（LTR 下即前一页 / 后一页）
    第一页 / 最后一页、控件显隐、单双页、漫画方向、全屏
    返回上一级（Esc / Backspace 同一个动作）

阅读控件显隐只由单击 / 控件显隐键决定，其它按键、翻页都不改变显隐。
（已删除的动作：PageUp / 空格 / PageDown 的「上一页 / 下一页」、S 的「滚动 / 翻页切换」、
  N 的「夜间背景切换」。非阅读态的整页滚动仍按原生键名转接给 CM.scrollBox()，
  见下方 !reading 分支。）
*/
(function () {
  const CM = window.CM;

  // 上下键是否随漫画方向互换；界面没手动切换时跟随 config.py
  CM.keyFollowDir = function () {
    if (CM.S.keyFollowDir !== null && CM.S.keyFollowDir !== undefined)
      return !!CM.S.keyFollowDir;
    return !!(CM.TREE && CM.TREE.rules &&
              CM.TREE.rules.keyUpDownFollowDirection);
  };

  // 四个方向键对应的翻页增量，供阅读器与测试共用（键位改过也仍然成立）
  CM.arrowDeltas = function () {
    const flip = CM.keyFollowDir() && CM.S.dir === 'rtl';
    return {
      arrowup: flip ? 1 : -1,
      arrowdown: flip ? -1 : 1,
      arrowleft: -1,
      arrowright: 1,
    };
  };

  // 键 → 动作。同一个键被多个动作占用时以表里先出现的为准（改键时就地交换，正常不会重复）
  CM.actionOf = function (key) {
    const km = CM.S.keymap || {};
    for (const act in km) {
      if ((km[act] || []).indexOf(key) >= 0) return act;
    }
    return null;
  };

  CM.initKeys = function () {
    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' && e.key !== 'Escape') return;
      const key = CM.keyId(e);
      const act = CM.actionOf(key);
      const reading = CM.reading();
      // 连发只对「条漫模式下的上下键」开放：长按那段的持续滚动就靠连发续命。
      // 其它键一律只认第一次 —— 显隐、翻页绝不能被按住连发刷屏。
      if (e.repeat) {
        const rolling = reading && CM.S.mode === 'scroll' &&
          (act === 'dirPrev' || act === 'dirNext');
        if (!rolling) return;
        /* 连发也必须吃掉默认滚屏：不然 Chromium 自己还会再滚一遍（原生 ~40px/次），
           于是「一次按键的位移翻倍」，而且那一路是它自己的平滑滚动，和我们写的 scrollTop
           互相拉扯 —— 底部新露出来的区域来不及栅格化，就是那条时不时闪一下的黑边。 */
        e.preventDefault();
        if (CMScroll) CMScroll.key(act === 'dirPrev' ? 'prev' : 'next', true);
        return;
      }

      // 返回上一级：Esc / Backspace 是同一个动作（键位页合在同一行），走同一个 CM.goBack()，
      // 也就是界面顶栏那颗返回键的行为（阅读器里 = 回书架，设置 / 库管理页 = 退出这页，
      // 搜索 / 「当前阅读」= 回进来前那一层，子层 = 回上一层）。四处必须一模一样。
      if (act === 'back') {
        e.preventDefault();
        if (CM.goBack) CM.goBack();
        return;
      }

      // 全屏是「整窗」的，不属于阅读器：书架、设置页、库管理页、阅读器里按 F 都要生效。
      // 以前这条落在 switch 里（只有 reading 才走得到），书架上一按 F 什么都不发生 —— 就是它。
      // 统一走窗口全屏（壳的 toggle-fullscreen IPC），和列底 ⛶ / 顶栏那颗同一条路；
      // 不能直接 requestFullscreen() —— 那只让页面进 HTML5 全屏，窗口边框与圆角还在。
      if (act === 'full') {
        e.preventDefault();
        if (CM.toggleFullscreen) { CM.toggleFullscreen(); return; }
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen?.();
        return;
      }

      if (!reading) {
        // 滚动已经从整页挪到内容区容器上：浏览器原生的 PageDown / PageUp / 空格 /
        // Home / End 不再生效，这里转接到当前页面容器，保持和改造前一样的手感。
        const box = CM.scrollBox && CM.scrollBox();
        if (box && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const step = Math.max(80, box.clientHeight - 80);
          if (e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); box.scrollBy(0, step); }
          else if (e.key === 'PageUp') { e.preventDefault(); box.scrollBy(0, -step); }
          else if (e.key === 'Home') { e.preventDefault(); box.scrollTop = 0; }
          else if (e.key === 'End') { e.preventDefault(); box.scrollTop = box.scrollHeight; }
        }
        return;
      }
      if (!act) return;

      const deltas = CM.arrowDeltas();
      if (act === 'dirPrev' || act === 'dirNext') {
        e.preventDefault();
        const next = act === 'dirNext';
        // 滚动判定统一交给 CMScroll（scroll.js）：
        //   页模式 → 超高页一按到顶 / 到底（瞬移，无过渡），已在那一头才算「翻页」
        //   条漫   → 每次瞬移一段适中距离，按住不放转为匀速持续滚动
        // 返回 false 才代表「画面已经在那一头了」，这时才翻页。
        if (CMScroll && CMScroll.key(next ? 'next' : 'prev', false)) return;
        CM.turn(deltas[next ? 'arrowdown' : 'arrowup']);
        return;
      }
      if (act === 'prev' || act === 'next') {
        e.preventDefault();
        CM.turn(deltas[act === 'prev' ? 'arrowleft' : 'arrowright']);
        return;
      }
      switch (act) {
        case 'home':     CM.R.pi = 0; CM.renderReader(true); break;
        case 'end':      CM.R.pi = CM.R.pages.length - 1; CM.renderReader(true); break;
        case 'dual':     CM.toggleDual(); break;
        case 'dir':      CM.S.dir = CM.S.dir === 'rtl' ? 'ltr' : 'rtl';
                         CM.save(); CM.renderReader(false); break;
        case 'ui':       if (CM.toggleChrome) CM.toggleChrome(); break;
      }
    });
  };
})();
