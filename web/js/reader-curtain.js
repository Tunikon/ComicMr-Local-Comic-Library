/* reader-curtain.js —— 开书过渡：幕布压黑 → 封面从书架卡片位置 FLIP 飞到中央 → 交叉淡入。

   startRead() 里调一次 CM.readerCurtain(id, riseMs)，翻页 / 显隐 / 改设置都不重放；
   没有开关，这一版是唯一的开书过渡（设置页原来的「阅读开场动画」已删除）。

   从 reader.js 拆出来：它是纯动画编排（一条 setTimeout 链 + 一段 FLIP 矩阵计算），
   和「配对、适配、进度」这些阅读逻辑没有交集，只是恰好都由开书触发。
   对外两个口：CM.readerCurtain()（放动画）、CM.curtainReset()（关书时清干净，
   否则下一次开书的起点会被上一次的内联 transform 占着）。

   依赖：core.js 的 CM / $，以及 reader.css 里的 #reader-curtain 与 .rc-cover。 */

(function readerCurtain() {
  const CM = window.CM, $ = CM.$;

// ---------------------------------------------------------------- 开书过渡（2026-11 重做）
// 旧的「整层上移 256ms + 一排点跑 1179ms + 交叉淡入」已整套删掉：动作太多、像加载条。
// 新版只有一条线：幕布 90ms 压黑 → 封面从书架上它那张卡片的位置飞出来（FLIP，
// 起点是卡片里 .cover 的 rect，终点是幕布里封面落位后的 rect，两个都实测），
// 落到屏幕中央并放大到适读尺寸 → 停一下 → 与阅读画面交叉淡入（240ms）。总约 750ms。
// 找不到卡片（从「当前阅读」入口进、或卡片已被过滤掉）时退化成「就地轻放大淡入」。
const FLY = 380;       // 封面飞行 + 放大
const HOLD = 130;      // 飞到位后停一下，让人看清这是哪本
const CURTAIN_FADE = 240;   // 幕布淡出 / 画面淡入（与 --reader-page-in 同值）
const READER_RISE = 0;      // 兼容旧签名：开场不再需要整层位移
const EASE_FLY = 'cubic-bezier(.22,.61,.36,1)';

function coverStartRect(id) {
  // 起点取书架上那张卡的封面。用 data-id 精确定位，避免和别的卡片混；
  // 卡片滚出视口或不在 DOM 里就返回 null，交给退化路径。
  const el = document.querySelector('#grid .card[data-id="' + id + '"] .cover');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 24 || r.height < 24) return null;
  if (r.bottom < 8 || r.top > window.innerHeight - 8) return null;
  if (r.right < 8 || r.left > window.innerWidth - 8) return null;
  return r;
}

// 开书过渡：startRead 里调一次，翻页 / 显隐 / 改设置都不重放。
// 没有开关：这一版是唯一的开书过渡，始终执行（原来是设置页的「阅读开场动画」，已删除）。
CM.readerCurtain = function (id, riseMs) {
  const c = $('#reader-curtain'), rd = $('#reader');
  if (!c || !rd) return;
  clearTimeout(CM._curtainT); clearTimeout(CM._curtainFade); clearTimeout(CM._curtainRise);

  // 节点一律先问 CM.nodeOf：回收站里的伪节点不在目录树里，但它们也有一张现算的封面
  // （startRead 把 /api/pages 回传的封面页 id 补上），开书那段 FLIP 飞行照样有图可飞。
  const n = ((CM.nodeOf ? CM.nodeOf(id) : CM.TREE && CM.TREE.nodes[id])) || {};
  const img = $('#rc-cover'), name = $('#rc-name'), bg = $('#rc-bg');
  const frame = $('#rc-frame'), age = $('#rc-age'), ageT = $('#rc-age-t');
  const coverUrl = n.cover ? CM.thumbUrl(n.cover, 520, 780) : '';
  if (name) name.textContent = (CM.R && CM.R.name) || n.name || '';
  if (img) { if (coverUrl) img.src = coverUrl; else img.removeAttribute('src'); }
  if (bg) { if (coverUrl) bg.src = coverUrl; else bg.removeAttribute('src'); }
  // 没有封面时整层（含封条）一起藏起来，免得幕布中央空一块
  if (frame) frame.classList.toggle('no-cover', !coverUrl);
  // 回收站里的书：大封面右上角也带那条封条，文案跟卡片上一样是「还剩多久自动清理」
  if (age && ageT) {
    const on = !!(n.trash && n.at && CM.trashLeft);
    age.classList.toggle('hidden', !on);
    ageT.textContent = on ? CM.trashLeft(n.at, n.keepDays) : '';
  }

  c.classList.add('on');
  c.classList.remove('reveal');
  rd.classList.add('curtain-wait');      // 幕布期间舞台藏住，免得透出半张图
  rd.classList.remove('page-in');

  if (!img) {
    // 结构缺失（正常不会发生）：不卡在幕布上，直接交叉淡入
    CM._curtainT = setTimeout(() => {
      rd.classList.remove('curtain-wait');
      rd.classList.add('page-in');
      c.classList.remove('on');
      CM._curtainFade = setTimeout(() => rd.classList.remove('page-in'), CURTAIN_FADE + 60);
    }, 120);
    return;
  }
  // ① 先让封面隐形并清掉上次的内联样式，量出它的落位矩形（宽高由 CSS 的 2:3 定死，
  //    不用等图片解码 —— 这就是把 .rc-frame 从 max-width 改成固定 aspect-ratio 的原因）
  const flyEl = frame || img;              // FLIP 挂在 .rc-frame 上：封面 + 封条一起飞
  flyEl.style.cssText = '';
  img.style.cssText = '';
  const target = flyEl.getBoundingClientRect();
  // 封条上的字由 CSS 按 .rc-frame 的宽度等比算（card.css 的 9.375cqw），这里不用再写 --ca
  const start = coverStartRect(id);

  const fly = () => {
    c.classList.add('reveal');           // 背景虚化 + 书名开始淡入
    if (target.width > 40 && start) {
      // ② FLIP：transform-origin 取左上角，位移量直接用两个 rect 的左上角之差，
      //    缩放比 = 卡片封面宽 / 幕布封面宽。先写起始帧、下一帧才挂过渡，
      //    否则样式在同一帧内改两次会被合并成「没有起点」。
      const s = Math.min(start.width / target.width, 1.8);
      flyEl.style.transformOrigin = '0 0';
      flyEl.style.transition = 'none';
      flyEl.style.transform = 'translate(' + (start.left - target.left).toFixed(2) + 'px,'
                            + (start.top - target.top).toFixed(2) + 'px) scale(' + s.toFixed(4) + ')';
      flyEl.style.opacity = '1';
      requestAnimationFrame(() => {
        flyEl.style.transition = 'transform ' + FLY + 'ms ' + EASE_FLY;
        flyEl.style.transform = 'none';
      });
    } else {
      // 退化：就地 0.92 → 1 轻放大并淡入，不用位移（没有起点就不会显得「跳了一下」）
      flyEl.style.transition = 'none';
      flyEl.style.transform = 'scale(.92)';
      flyEl.style.opacity = '0';
      requestAnimationFrame(() => {
        flyEl.style.transition = 'transform ' + FLY + 'ms ' + EASE_FLY + ', opacity 200ms ease';
        flyEl.style.transform = 'none';
        flyEl.style.opacity = '1';
      });
    }
    // ③ 飞到位 + 停留之后再等首图解码（本地通常早已就绪），最多再等 1.4s
    CM._curtainT = setTimeout(tick, FLY + HOLD);
  };

  const ready = () => {
    const im = $('#stage img');
    return !!im && im.complete && im.naturalWidth > 0;
  };
  const fadeIn = () => {
    rd.classList.remove('curtain-wait');
    rd.classList.add('page-in');
    c.classList.remove('on');
    CM._curtainFade = setTimeout(() => {
      rd.classList.remove('page-in');
    }, CURTAIN_FADE + 60);
  };
  let waited = 0;
  const tick = () => {
    if (ready() || waited >= 1400) { fadeIn(); return; }
    waited += 80;
    CM._curtainT = setTimeout(tick, 80);
  };

  if (riseMs > 0) CM._curtainRise = setTimeout(fly, riseMs);
  else fly();
};

  // 关书时把幕布恢复到「还没开过」的状态：定时器全停、飞行留下的内联样式清空
  CM.curtainReset = function () {
    clearTimeout(CM._curtainT); clearTimeout(CM._curtainFade); clearTimeout(CM._curtainRise);
    const cur = $('#reader-curtain');
    if (!cur) return;
    cur.classList.remove('fx-reader-in', 'on', 'reveal');
    const fr = cur.querySelector('.rc-frame'), cv = cur.querySelector('.rc-cover');
    if (fr) fr.style.cssText = '';   // 飞行留在 .rc-frame 上的位移 / 缩放清掉，下次开书的起点才不会被占着
    if (cv) cv.style.cssText = '';
  };
})();
