/* reader-preload.js —— 翻页模式的原图预算式预解码。

   目标：在不缩放、不重编码、不改 /api/page 画质的前提下，把“当前屏附近”的页
   提前解码好；预算内整本全量，超预算只保留当前页前后的滚动窗口。

   为什么不是固定页数：
     每页解码后是 宽×高×4 字节，漫画单页可以只有 5MiB，也可以到 16~45MiB；
     固定 8~12 页对小书浪费、对大书又不够。这里按真实尺寸累计，硬顶 0.85GiB
     像素缓存，另留约 0.25GiB 给当前屏、双舞台和正在解码的临时缓冲。

   与旧实现的区别：
     · 缓存跨 renderReader 保留，普通翻页不再 gen++ / prune(keep) 把预热队列丢掉；
     · 满预算时从“离当前组最远”的页淘汰，低水位 0.70GiB 只在大幅腾挪时触发；
     · 翻页模式先放不带 src 的占位 <img>，adopt 命中就直接换成已解码元素，
       没命中才补 src，避免同一页被占位图和预热图各解码一次；
     · 首尾各钉一组（最多 4 页），“第一页 / 最后一页”按钮基本即时；
     · 跳页 / 拖动进度条时暂停后台预热，目标页优先；拖动目标防抖 140ms 预解码；
     · 连续滚动模式不介入，仍交给 scroll.js 自己的 warmAhead()。

   质量口径：保留原图 URL、原尺寸，不使用 canvas、不缩放、不重新编码。 */

(function readerPreload() {
  const CM = window.CM;

  const MIB = 1024 * 1024;
  const GIB = 1024 * MIB;
  const CACHE_HI = 0.85 * GIB;     // 已解码像素缓存硬上限
  const CACHE_LO = 0.70 * GIB;     // 大幅腾挪时的低水位
  const PIN_MAX = 64 * MIB;        // 首尾单组最多钉这么多，避免把大跨页也钉住
  const MAX_ACTIVE = 2;            // 后台同时解码 2 张
  const FIRST_DELAY = 110;         // 当前屏解完后稍等再开始
  const STEP_GAP = 24;             // 两张之间让出主线程
  const PREVIEW_DELAY = 140;       // 进度条拖动目标防抖

  let cache = new Map();           // url -> { img, bytes, pi, gi, ready, inflight, pinned, ... }
  let held = 0;                    // 已缓存（含在途）字节
  let inflight = 0;                // 正在 decode 的字节
  let active = 0;                  // 后台在途任务数（不含进度条预览）
  let queue = [];                  // 待预解码页序号
  let session = 0;                 // 开书 / 关书 / 换 URL 口径时 +1
  let paused = false;              // 跳页 / 拖动进度条时暂停后台
  let pinDone = false;
  let pinSig = '';
  let cacheMode = '';
  let timer = 0;
  let previewTimer = 0;
  let armSeq = 0;
  let schedules = 0;
  let timerFired = 0;
  let evictions = 0;
  let hits = 0;
  let misses = 0;

  const pinnedKeys = new Set();

  const groupsOf = () => (CM.R && CM.R.groups) || (CM.pairGroups && CM.pairGroups()) || null;
  const groupOf = (pi, groups) => (CM.groupOf ? CM.groupOf(pi, groups) : 0);

  function modeKey() {
    const cv = (CM.TREE && CM.TREE.rules && CM.TREE.rules.cropVersion) || 1;
    return (CM.S && CM.S.autoCrop ? 'crop' : 'raw') + ':' + cv;
  }

  function pageUrl(pi) {
    const pid = CM.R && CM.R.pages && CM.R.pages[pi];
    return typeof pid === 'string' ? CM.pageUrl(pid) : '';
  }

  /* 有真实尺寸才算得清预算；缺尺寸的页不预热，只让它按正常路径加载。 */
  function pageBytes(pi) {
    const d = CM.R && CM.R.dims && CM.R.dims[pi];
    if (!d || !(d[0] > 0) || !(d[1] > 0)) return 0;
    return d[0] * d[1] * 4;
  }

  function groupBytes(gi, groups) {
    let n = 0;
    (groups[gi] || []).forEach(pi => { n += pageBytes(pi); });
    return n;
  }

  function groupsSig(groups) {
    return groups.map(g => g.join('-')).join('|');
  }

  function bookInfo() {
    const pages = (CM.R && CM.R.pages) || [];
    let total = 0, unknown = 0;
    for (let i = 0; i < pages.length; i++) {
      const b = pageBytes(i);
      if (b) total += b;
      else unknown++;
    }
    return { total, unknown, count: pages.length,
             full: unknown === 0 && total > 0 && total <= CACHE_HI };
  }

  function currentGroup(groups) {
    return groupOf(CM.R.pi, groups);
  }

  /* 候选顺序：当前组之后，按最近翻页方向做 2:1 的前后倾斜；
     当前组不列入（它已经在舞台里，重复预热只会多解一份）。 */
  function planOrder(dir, groups, limit) {
    const k = currentGroup(groups);
    const out = [];
    let used = 0;
    const add = gi => {
      if (gi < 0 || gi >= groups.length || gi === k || used >= limit) return false;
      const gb = groupBytes(gi, groups);
      (groups[gi] || []).forEach(pi => {
        if (typeof CM.R.pages[pi] === 'string') out.push(pi);
      });
      used += gb;
      return true;
    };
    let f = 0, b = 0;
    const maxF = groups.length - 1 - k;
    const maxB = k;
    while ((f < maxF || b < maxB) && used < limit) {
      if (dir > 0) {
        if (f < maxF) add(k + ++f);
        if (f < maxF) add(k + ++f);
        if (b < maxB) add(k - ++b);
      } else if (dir < 0) {
        if (b < maxB) add(k - ++b);
        if (b < maxB) add(k - ++b);
        if (f < maxF) add(k + ++f);
      } else {
        if (f < maxF) add(k + ++f);
        if (b < maxB) add(k - ++b);
      }
    }
    return out;
  }

  function clearAll() {
    session++;
    paused = false;
    clearTimeout(timer); timer = 0;
    clearTimeout(previewTimer); previewTimer = 0;
    queue.length = 0;
    cache.forEach(rec => {
      try { rec.img.removeAttribute('src'); } catch (e) {}
      rec.evicted = true;
    });
    cache.clear();
    pinnedKeys.clear();
    held = 0; inflight = 0; active = 0;
    pinDone = false; pinSig = '';
  }

  CM.cancelPreload = clearAll;

  function resetForMode() {
    clearAll();
    cacheMode = modeKey();
  }

  function unpinAll() {
    pinnedKeys.clear();
    cache.forEach(rec => { rec.pinned = false; });
    pinDone = false;
  }

  function recKey(pi) { return pageUrl(pi); }

  function canEvict(rec) {
    // 只淘汰已经解完的页：在途页即使从 Map 里删掉，decode 的临时内存仍在，
    // 删了也不释放预算，反而会让账目虚低。
    return rec && rec.ready && !rec.pinned && !rec.adopted && !rec.evicted;
  }

  function evictOne(targetPi, groups) {
    const k = targetPi == null ? currentGroup(groups) : groupOf(targetPi, groups);
    let best = null, bestScore = -1;
    cache.forEach(rec => {
      if (!canEvict(rec)) return;
      const d = Math.abs((rec.gi == null ? k : rec.gi) - k);
      // 优先淘汰已就绪的页（能立刻释放 held）；同样距离时淘汰更旧的。
      const s = d * 4 + (rec.ready ? 2 : 0) + (rec.lastUse || 0) * 0.0001;
      if (s > bestScore) { bestScore = s; best = rec; }
    });
    if (!best) return 0;
    cache.delete(best.key);
    held -= best.bytes;
    best.evicted = true;
    evictions++;
    try { best.img.removeAttribute('src'); } catch (e) {}
    return best.bytes;
  }

  function evictUntil(need, targetPi, groups) {
    let guard = 0, freed = 0;
    while (held + inflight + need > CACHE_HI && guard++ < 4096) {
      const n = evictOne(targetPi, groups);
      if (!n) return false;
      freed += n;
    }
    // 只有一次要腾出较大空间时才降到低水位，避免每页都反复淘汰 / 重载。
    if (freed > 96 * MIB) {
      while (held + inflight > CACHE_LO && guard++ < 4096) {
        if (!evictOne(targetPi, groups)) break;
      }
    }
    return held + inflight + need <= CACHE_HI;
  }

  function loadPage(pi, opts, done) {
    if (!CM.R || !CM.R.pages || CM.S.mode === 'scroll') return null;
    const key = recKey(pi);
    if (!key) return null;
    const existing = cache.get(key);
    if (existing) {
      if (opts && opts.pinned) {
        existing.pinned = true;
        pinnedKeys.add(key);
      }
      return existing;
    }
    const bytes = pageBytes(pi);
    if (!bytes) return null;

    const groups = groupsOf();
    if (!groups) return null;
    if (!evictUntil(bytes, pi, groups)) return null;

    const img = new Image();
    img.loading = 'eager';
    img.decoding = 'async';
    img.alt = '';
    img.src = key;

    const rec = {
      key, img, bytes, pi,
      gi: groupOf(pi, groups),
      ready: false, inflight: true, pinned: !!(opts && opts.pinned),
      evicted: false, adopted: false, lastUse: 0, session, created: true
    };
    cache.set(key, rec);
    inflight += bytes;
    if (rec.pinned) pinnedKeys.add(key);

    const finish = ok => {
      if (rec.settled) return;
      rec.settled = true;
      if (rec.session !== session) {
        // 已经关书 / 换书，预算状态已被 clearAll 归零，这里只让 Promise 收尾。
        return;
      }
      if (rec.inflight) { inflight -= rec.bytes; rec.inflight = false; }
      if (rec.evicted) {
        if (done) done();
        return;
      }
      if (!ok) {
        cache.delete(key);
        pinnedKeys.delete(key);
        rec.evicted = true;
        try { rec.img.removeAttribute('src'); } catch (e) {}
      } else {
        // 命中前已经被 adopt 到舞台上：不再计入缓存，但仍是当前屏的像素。
        if (!rec.adopted) held += rec.bytes;
        rec.ready = true;
      }
      if (done) done();
    };

    try {
      if (img.decode) img.decode().then(() => finish(true), () => finish(false));
      else {
        img.addEventListener('load', () => finish(true), { once: true });
        img.addEventListener('error', () => finish(false), { once: true });
      }
    } catch (e) {
      finish(false);
    }
    return rec;
  }

  /* 当前屏的画已经解完才启动预热；首屏/翻页刚落地时，先让 waitPics 拿到像素。 */
  function startPump(my) {
    if (my !== session || paused) return;
    if (!CM.R || !CM.R.pages || CM.S.mode === 'scroll') return;
    while (active < MAX_ACTIVE && queue.length) {
      const pi = queue.shift();
      if (!(pi >= 0) || typeof CM.R.pages[pi] !== 'string') continue;
      if (cache.has(recKey(pi))) continue;
      const rec = loadPage(pi, {}, () => {
        active = Math.max(0, active - 1);
        clearTimeout(timer);
        timer = setTimeout(() => startPump(my), STEP_GAP);
      });
      if (rec) active++;
    }
  }

  function armPump(my, groups, info, wantPins) {
    const seq = ++armSeq;
    // 首屏刚落地时自己还在解码；这里只等一个很短的固定窗口，不依赖 img.decode()
    // 的 Promise（同一 URL 正在首屏解码时它可能一直不落地），保证预热一定会启动。
    clearTimeout(timer);
    timer = setTimeout(() => {
      timerFired++;
      if (my !== session || seq !== armSeq || paused) return;
      if (wantPins && !pinDone && !info.full) { pinDone = true; ensurePins(groups, info); }
      startPump(my);
    }, FIRST_DELAY);
  }

  function pinGroup(gi, groups) {
    const g = groups[gi];
    if (!g || !g.length) return;
    const current = currentGroup(groups);
    if (gi === current) return;
    const bytes = groupBytes(gi, groups);
    if (!bytes || bytes > PIN_MAX) return;
    g.forEach(pi => {
      const rec = loadPage(pi, { pinned: true }, () => {
        active = Math.max(0, active - 1);
        startPump(session);
      });
      if (rec && rec.created && !rec.settled) active++;
      if (rec && !rec.evicted) { rec.pinned = true; pinnedKeys.add(rec.key); }
    });
  }

  function ensurePins(groups, info) {
    if (info.full) return;
    // 末组优先：用户最常“跳到最后一页”；当前组已经在舞台里，pinGroup 会跳过。
    pinGroup(groups.length - 1, groups);
    pinGroup(0, groups);
  }

  function schedule() {
    schedules++;
    clearTimeout(timer); timer = 0;
    if (paused) return;
    if (!CM.R || !CM.R.pages || !CM.R.pages.length) return;
    if (CM.S.mode === 'scroll') {
      if (cache.size || inflight) resetForMode();
      return;
    }
    const mode = modeKey();
    if (mode !== cacheMode) resetForMode();
    const my = session;   // resetForMode 会 +1，必须取重置后的 session
    const groups = groupsOf();
    if (!groups || !groups.length) return;
    const info = bookInfo();
    if (!info.total && !info.unknown) return;

    const sig = groupsSig(groups);
    if (sig !== pinSig) { unpinAll(); pinSig = sig; }

    // 目标按当前位置重新计算；预算内只铺当前前后这一窗，不把整本书都过一遍。
    queue = planOrder((CM.R && CM.R.lastDir) || 0, groups, CACHE_HI);
    armPump(my, groups, info, !pinDone && !info.full);
  }

  CM.schedulePreload = schedule;

  CM.pausePreload = function () {
    paused = true;
    clearTimeout(timer); timer = 0;
    queue.length = 0;
  };

  CM.resumePreload = function () {
    paused = false;
    schedule();
  };

  /* 进度条拖动时的目标预览：防抖后只解最后停下的那一组，不碰中间扫过的页。 */
  CM.preloadPreview = function (pi) {
    if (!(pi >= 0) || !CM.R || !CM.R.pages || CM.S.mode === 'scroll') return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (!CM.R || !CM.R.pages || CM.S.mode === 'scroll') return;
      const groups = groupsOf();
      if (!groups) return;
      const gi = groupOf(pi, groups);
      if (gi === currentGroup(groups)) return;
      (groups[gi] || []).forEach(pid => {
        const p = CM.R.pages.indexOf(pid);
        if (p >= 0 && !cache.has(recKey(p))) loadPage(p, { foreground: true });
      });
    }, PREVIEW_DELAY);
  };

  CM.clearJumpPreview = function () {
    clearTimeout(previewTimer);
    previewTimer = 0;
  };

  /* 把当前 renderReader 生成的占位 <img> 换成缓存里的元素。
     命中就省掉一次解码；没命中才补 src，交给 waitPics() 正常等。
     未 ready 的元素也可以直接换进去：它和缓存共用同一个 Image 对象，
     waitPics() 会继续等它，不会再起第二份解码。 */
  CM.adoptPreloaded = function (stage) {
    if (!stage || !CM.R || !CM.R.pages) return;
    stage.querySelectorAll('img[data-i]').forEach(im => {
      const idx = Number(im.dataset.i);
      if (!(idx >= 0)) return;
      const pid = CM.R.pages[idx];
      if (typeof pid !== 'string') return;
      const key = CM.pageUrl(pid);
      const rec = cache.get(key);
      if (rec) {
        cache.delete(key);
        if (rec.ready) held -= rec.bytes;
        rec.adopted = true;
        pinnedKeys.delete(key);
        if (rec.ready) hits++; else misses++;
        const ready = rec.img;
        ready.dataset.i = String(idx);
        /* 预热里已经 decode 过的元素，翻页时不要再 decode 一次。
           实测第二次读同一本时，对已预热的大图重复 decode 会阻塞 100–280ms，
           表现就是慢速翻页偶发“先停一下，再开始动画”。 */
        if (rec.ready) ready.dataset.cmPre = '1';
        ready.alt = '';
        ready.loading = 'eager';
        ready.decoding = 'async';
        im.replaceWith(ready);
      } else {
        misses++;
        if (!im.getAttribute('src')) im.src = key;
      }
    });
  };

  CM.preloadStats = function () {
    let ready = 0;
    cache.forEach(rec => { if (rec.ready) ready++; });
    return {
      cacheBytes: held,
      inflightBytes: inflight,
      pages: cache.size,
      ready,
      pinned: pinnedKeys.size,
      active,
      paused,
      session,
      queue: queue.length,
      pinDone,
      armSeq,
      schedules,
      timer,
      timerFired,
      evictions,
      hits,
      misses,
      budget: { hi: CACHE_HI, lo: CACHE_LO, pinMax: PIN_MAX }
    };
  };

  CM.preloadReady = true;
  cacheMode = modeKey();
})();
