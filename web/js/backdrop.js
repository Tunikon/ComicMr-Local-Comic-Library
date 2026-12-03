/* backdrop.js —— 书架页级背景：默认就是一块纯黑，不再挑封面虚化。
   右键「设为背景」可以手动指定某一册的封面源图（CM.S.shelfBg 存节点 id），
   那时取更大一档的缩略图、几乎不做模糊、遮罩换薄，并统一压暗 40%（见 backdrop.css）。
   顶栏 ⋯ 菜单的「恢复默认背景」把 shelfBg 清成 null，回到纯黑。
   只负责「背景用哪张图」，不参与目录树、卡片或阅读逻辑。 */
(function () {
  const CM = window.CM, $ = CM.$;

  CM.updateBackdrop = function () {
    const el = $('#shelf-backdrop');
    if (!el || !CM.TREE) return;
    const nodes = CM.TREE.nodes;
    const picked = CM.S.shelfBg && nodes[CM.S.shelfBg] && nodes[CM.S.shelfBg].cover
      ? CM.S.shelfBg : null;
    // 默认背景不取任何封面：少一次 600×900 的缩略图请求，也避免暗底上那层「别的图被压黑」的脏感。
    const cover = picked ? nodes[picked].cover : null;

    el.classList.toggle('is-picked', !!picked);
    const nonce = picked ? nodes[picked].nonce : null;
    el.style.setProperty('--shelf-image',
      cover ? `url("${CM.thumbUrl(cover, 1200, 1800, nonce)}")` : 'none');
  };
})();
