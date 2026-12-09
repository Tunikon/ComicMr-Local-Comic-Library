// ComicMr 的 Electron 外壳：只负责窗口、全屏、菜单栏和「拉起 Python 后端」这件事。
// 页面、书库、阅读器全在 web/ 里，后端全在 comicmr/ 里；这里不碰业务。

const { app, BrowserWindow, ipcMain, Menu, nativeTheme, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

// 打包版用 18050 + 正式 userData；避开代理软件常用的 5050/1080 等端口。
// 开发模式用 5051 + 独立的 ComicMrDev userData，两边可以同时开着、互不干扰。
const DEV = !app.isPackaged;
const PORT = Number(process.env.COMICMR_PORT || (DEV ? 5051 : 18050));
const ORIGIN = 'http://127.0.0.1:' + PORT;

if (DEV) {
  app.setPath('userData', path.join(app.getPath('appData'), 'ComicMrDev'));
}

/* ---- 可抛弃缓存不放在 userData 里 ----
   行业约定：缓存（HTTP 缓存、V8 字节码缓存）跟设置/书架/进度这类真数据分开放，
   真数据留在 Roaming userData，缓存丢进临时目录。
   实测依据：Chromium 的 `Code Cache` 是 profile 里唯一会被反复淘汰、重建的一簇
   （每次启动-关闭 20~30 个文件），而它没有公开开关能改位置（`--disk-cache-dir` 只管
   HTTP 缓存）。所以这里做两件事：
     1) HTTP 缓存走官方开关 `--disk-cache-dir` 指到临时目录；
     2) `Code Cache` 用**目录联接**钉到临时目录（建不成就算了，Chromium 会自己用默认位置）。
   代码缓存本来就可抛弃，丢了只是下次多编译一遍 JS，不影响任何用户数据。 */
const os = require('os');
const PROFILE = path.basename(app.getPath('userData'));
const CACHE_ROOT = path.join(os.tmpdir(), 'ComicMrCache', PROFILE);

function linkCodeCache(profileDir) {
  const target = path.join(CACHE_ROOT, 'code');
  const linkPath = path.join(profileDir, 'Code Cache');
  const cmd = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
  try {
    fs.mkdirSync(target, { recursive: true });
    const st = fs.lstatSync(linkPath, { throwIfNoEntry: false });
    if (st) {
      let to = '';
      if (st.isSymbolicLink()) {
        to = fs.readlinkSync(linkPath);
        if (to.startsWith('\\\\?\\')) to = to.slice(4);
      }
      if (st.isSymbolicLink() && path.resolve(to) === path.resolve(target)) return true;   // 已经是我们要的联接
      // 真实目录（旧版本留下的缓存）：挪到临时目录去，不删 —— 删会往回收站塞一堆条目
      const park = path.join(os.tmpdir(), 'ComicMrCache', PROFILE + '-code-old-' + Date.now());
      fs.mkdirSync(path.dirname(park), { recursive: true });
      fs.renameSync(linkPath, park);
    }
    require('child_process').execFileSync(cmd, ['/c', 'mklink', '/J', linkPath, target], { stdio: 'ignore' });
    return fs.lstatSync(linkPath).isSymbolicLink();
  } catch {
    return false;      // 无权限 / 被策略拦住 → 静静退回 Chromium 默认位置
  }
}

const CODE_CACHE_LINKED = linkCodeCache(app.getPath('userData'));
try { fs.mkdirSync(path.join(CACHE_ROOT, 'http'), { recursive: true }); } catch { /* 忽略 */ }
app.commandLine.appendSwitch('disk-cache-dir', path.join(CACHE_ROOT, 'http'));
app.commandLine.appendSwitch('disk-cache-size', String(256 * 1024 * 1024));   // 上限 256MB，够本地页面用

let win = null;
let server = null;

// 壳自己的日志（不进控制台，写到 userData/electron.log，排查用）
// 超过 1 MB 就截成最近 256 KB 再写：日志只是排查用，不能让它无限长。
const LOG_MAX = 1024 * 1024;
const LOG_KEEP = 256 * 1024;
function logLine(msg) {
  try {
    const p = path.join(app.getPath('userData'), 'electron.log');
    try {
      if (fs.statSync(p).size > LOG_MAX) {
        const buf = fs.readFileSync(p);
        let cut = buf.slice(buf.length - LOG_KEEP);
        const nl = cut.indexOf(0x0a);          // 从整行边界起，别留半行 / 半个汉字
        if (nl >= 0 && nl < cut.length - 1) cut = cut.slice(nl + 1);
        fs.writeFileSync(p, cut);
      }
    } catch (err) { /* 文件还不存在 / 读不动：照写，不挡启动 */ }
    fs.appendFileSync(p, new Date().toISOString().replace('T', ' ').slice(0, 19) + ' ' + msg + '\n');
  } catch (err) { /* 忽略 */ }
}

// ---------------------------------------------------------------- 后端路径
// 开发（npm start）：项目根就是 D:\ComicMr
// 打包后：resources/backend 下是 python/ comicmr/ web/ config.py start_server.py
function backendRoot() {
  const devRoot = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(devRoot, 'comicmr', '__init__.py'))) return devRoot;
  return path.join(process.resourcesPath, 'backend');
}

function pythonExe(root) {
  const candidates = [
    path.join(root, 'python', 'python.exe'),
    path.join(root, 'runtime', 'python', 'python.exe'),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return 'python';
}

// 可写数据放 userData（portable / 免安装 / 安装器三种形态下都不会丢）：
// 只给后端一个稳定的 BASE，随包资源由 COMICMR_BUNDLE 指向只读目录。
function seedUserData(root) {
  const dataRoot = app.getPath('userData');
  try {
    fs.mkdirSync(path.join(dataRoot, 'data'), { recursive: true });
    const seed = path.join(root, 'data');
    if (!fs.existsSync(seed)) return dataRoot;
    for (const name of fs.readdirSync(seed)) {
      if (!name.toLowerCase().endsWith('.json')) continue;
      const target = path.join(dataRoot, 'data', name);
      if (!fs.existsSync(target)) fs.copyFileSync(path.join(seed, name), target);
    }
  } catch (err) {
    // 播种失败不该阻断启动：后端会自己建目录
  }
  return dataRoot;
}

function startServer() {
  const root = backendRoot();
  const dataRoot = seedUserData(root);
  const exe = pythonExe(root);
  const script = path.join(root, 'start_server.py');

  server = spawn(exe, [script], {
    cwd: root,
    windowsHide: true,          // 不弹控制台窗口
    stdio: 'ignore',
    env: {
      ...process.env,
      COMICMR_BASE: dataRoot,
      COMICMR_BUNDLE: root,
      COMICMR_PORT: String(PORT),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
    },
  });
  server.on('error', () => { server = null; });
  server.on('exit', () => { server = null; });
  /* 后端在整个开屏期间满负荷扫盘（首次启动要建整棵树），会把渲染进程的合成线程挤掉，
     实测开屏第 2.3s 有过一次约 110ms 的主线程停顿（进度线看着就是顿一下）。
     把后端降到「低于正常」优先级：它还是会把活干完，但不再抢界面那份 CPU。 */
  lowerPriority(server.pid, 'python');
}

// 把子进程降到低于正常优先级（Windows / POSIX 都支持；失败就算了，不影响功能）
function lowerPriority(pid, tag) {
  if (!pid) return;
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch (err) {
    logLine('setPriority ' + tag + ' failed: ' + err);
  }
}

function ping() {
  return new Promise((resolve) => {
    const req = http.get(ORIGIN + '/api/health', (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => { req.destroy(); resolve(false); });
  });
}

async function waitServer(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ping()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

/* 换文档前先把开屏画面淡到黑（loading.html 的 body.fade，180ms）。
   新文档的首帧要等 HTML/JS/CSS 解析完才画得出来（实测换文档后约 100~150ms 才有第一帧），
   这段空白里旧画面的徽章已经没了、新画面的还没到 —— 以前屏幕上是「亮 → 全黑 → 又亮起来」，
   再叠上进度线在新文档里从 0 重跑，看起来就是开屏动画卡了一下。
   让旧画面自己沉到黑，换文档就发生在全黑的那一帧，屏幕上不会有任何跳变。 */
async function fadeSplash(w) {
  if (!w || w.isDestroyed()) return;
  try {
    await w.webContents.executeJavaScript("document.body.classList.add('fade'); 'ok'", true);
  } catch (err) {
    logLine('splash fade skipped: ' + err);
  }
  await new Promise((r) => setTimeout(r, 185));   // 比 .18s 的过渡多留一点，确保真的到黑
}

// ---------------------------------------------------------------- 系统标题栏配色
// 系统标题栏和界面顶部那条永远相邻，两者差一档，窗口最上面就像贴了一条别人的颜色。
// 关键问题是这个应用的上沿颜色**不是固定的**：
//   书库界面  顶栏 + 左栏  = #14171d（--toolbar-bg / --sidebar-bg）
//   阅读界面  顶栏 + 左栏  = #000
//   浅色主题  左栏        = #f9f9f9
// 所以标题栏必须跟着变，一次刷死必然有某个状态对不上（之前就是只在启动刷了一次）。
//
// 做法：起一个**常驻** PowerShell 进程，Add-Type 编译一次 C# 之后就只等标准输入上的
// 「COLORREF COLORREF」行去写 DWM 属性（35 caption / 34 border / 36 text）。
// 每次改色只是几毫秒的管道写入，切换模式不会有肉眼可见的延迟或闪色；
// 换成一次性 execFile 的话每次都要重启进程 + 现场编译（几百毫秒），切换会明显慢半拍。
//
// 具体色值由页面侧算（web/js/chrome.js）：它取「紧贴标题栏下方那一块的计算后颜色」发过来，
// 这里不再抄一份色值表，书库 / 阅读 / 浅色主题三种状态都自动对齐。
// 进程在窗口 show 之前就就绪并写入初始色，避免"上屏那一秒还是系统默认灰"。
const CAPTION_COLOR = 0x001D1714;   // COLORREF 低字节是 B：0x00BBGGRR，对应书库顶栏/左栏 #14171D
const CAPTION_TEXT = 0x00F1EAE7;    // 标题文字 #E7EAF1 → 0x00F1EAE7
let captionProc = null;
let captionKey = '';

// #RRGGBB → COLORREF(0x00BBGGRR)
function hexToColorRef(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return (((v & 0xff) << 16) | (v & 0xff00) | ((v >> 16) & 0xff)) >>> 0;
}

function writeCaption(color, text) {
  if (!captionProc || !captionProc.stdin || captionProc.stdin.destroyed) return false;
  try {
    captionProc.stdin.write(String(color) + ' ' + String(text) + '\n');
    return true;
  } catch (err) {
    logLine('caption write failed ' + err);
    return false;
  }
}

// 页面发来的实时配色：bg 来自紧贴标题栏的那块，fg 按亮度选深/浅字
function setCaptionColor(bgHex, fgHex) {
  const c = hexToColorRef(bgHex);
  if (c === null) return;
  const t = hexToColorRef(fgHex);
  const text = (t === null) ? CAPTION_TEXT : t;
  const key = c + ' ' + text;
  if (key === captionKey) return;
  captionKey = key;
  writeCaption(c, text);
}

function stopCaptionPainter() {
  if (!captionProc) return;
  try { captionProc.stdin.end(); } catch (err) { /* 忽略 */ }
  captionProc = null;
  captionKey = '';
}

// 常驻刷色进程：stdout 打一行 ready 表示 C# 编译完、可以接收颜色了
function startCaptionPainter() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !win || win.isDestroyed()) return resolve(false);
    let hwnd = 0;
    try {
      const buf = win.getNativeWindowHandle();
      hwnd = Number(buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0)));
    } catch (err) { return resolve(false); }
    if (!hwnd) return resolve(false);

    const script = [
      '$ProgressPreference = "SilentlyContinue"',
      'Add-Type -AssemblyName System.Drawing',
      "$src = @'",
      'using System;',
      'using System.Runtime.InteropServices;',
      'public class DwmCaption {',
      '  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int size);',
      '  [DllImport("gdi32.dll")] public static extern IntPtr CreateSolidBrush(uint color);',
      '  [DllImport("user32.dll", EntryPoint="SetClassLongPtrW")] public static extern IntPtr SetClassLongPtr(IntPtr h, int index, IntPtr val);',
      '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);',
      '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool SetWindowText(IntPtr h, string t);',
      '}',
      "'@",
      'Add-Type -TypeDefinition $src',
      '$h = [IntPtr]' + hwnd,
      /* 关掉 DWM 对这个窗口的过渡（DWMWA_TRANSITIONS_FORCEDISABLED = 3）。
         不关的话窗口从 hide → show 会带一段系统淡入：上屏头 3~4 帧窗口是半透明的，
         背后桌面（壁纸 / 别的窗口）透出来，肉眼看就是「启动时闪了一下」。
         必须在 show 之前设 —— 下面 ready 之后壳才 show。 */
      '$one = 1',
      '[void][DwmCaption]::DwmSetWindowAttribute($h, 3, [ref]$one, 4)',
      // caption 上的图标是 ICON_SMALL(0)；给一张 16×16 全透明 HICON，图标位就空了。
      // 任务栏 / Alt-Tab 用的是 ICON_BIG，不动它。
      '$bmp = New-Object System.Drawing.Bitmap(16, 16, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
      '$g = [System.Drawing.Graphics]::FromImage($bmp)',
      '$g.Clear([System.Drawing.Color]::Transparent)',
      '$g.Dispose()',
      '$ico = $bmp.GetHicon()',
      '[void][DwmCaption]::SetWindowText($h, "")',
      '[void][DwmCaption]::SendMessage($h, 0x0080, [IntPtr]0, $ico)',
      "[Console]::Out.WriteLine('ready')",
      '[Console]::Out.Flush()',
      'while ($true) {',
      '  $line = [Console]::In.ReadLine()',
      '  if ($null -eq $line) { break }',
      "  $parts = $line.Trim() -split ' '",
      '  if ($parts.Count -lt 2) { continue }',
      '  $c = [int]$parts[0]',
      '  $t = [int]$parts[1]',
      '  [void][DwmCaption]::DwmSetWindowAttribute($h, 35, [ref]$c, 4)',
      '  [void][DwmCaption]::DwmSetWindowAttribute($h, 34, [ref]$c, 4)',
      '  [void][DwmCaption]::DwmSetWindowAttribute($h, 36, [ref]$t, 4)',
      // 进出全屏会重建 caption，图标跟着一起补一遍（写色的频率很低，多这一条无所谓）
      '  [void][DwmCaption]::SetWindowText($h, "")',
      '  [void][DwmCaption]::SendMessage($h, 0x0080, [IntPtr]0, $ico)',
      '}',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    // Electron 主进程的环境 PATH 可能不含 System32\WindowsPowerShell，直接写绝对路径更稳
    const psPath = path.join(process.env.SystemRoot || 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const exe = fs.existsSync(psPath) ? psPath : 'powershell.exe';

    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    try {
      captionProc = spawn(exe,
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      logLine('caption painter spawn failed ' + err);
      captionProc = null;
      return resolve(false);
    }
    lowerPriority(captionProc.pid, 'caption');   // 编译 C# 也就几百毫秒，同样别抢界面
    let outBuf = '';
    captionProc.stdout.setEncoding('utf8');
    captionProc.stdout.on('data', (chunk) => {
      outBuf += chunk;
      if (!settled && outBuf.includes('ready')) {
        // 先写初始色，再放行 show —— 上屏第一帧就是对的
        writeCaption(CAPTION_COLOR, CAPTION_TEXT);
        captionKey = CAPTION_COLOR + ' ' + CAPTION_TEXT;
        done(true);
      }
    });
    captionProc.stderr.setEncoding('utf8');
    captionProc.stderr.on('data', (chunk) => {
      const s = String(chunk).trim();
      if (s) logLine('caption painter: ' + s);
    });
    captionProc.on('exit', (code) => {
      logLine('caption painter exit ' + code);
      captionProc = null;
      captionKey = '';
      done(false);
    });
    setTimeout(() => {
      if (!settled) { logLine('caption painter timeout'); done(false); }
    }, 2000);
  });
}

// ---------------------------------------------------------------- 窗口
/* 启动那一档：既是 BrowserWindow 的初始尺寸，也是设置页「窗口尺寸」无参还原的目标。
   两处必须同源，所以只在这里写一次，createWindow 与 reset-window 都读它。
   2026-11-23 起默认档改成 1600×900（用户要求首次打开 exe 就是这个尺寸）。 */
const DEFAULT_WIN = { w: 1600, h: 900 };

function createWindow() {
  nativeTheme.themeSource = 'dark';
  Menu.setApplicationMenu(null);

  const iconPath = fs.existsSync(path.join(process.resourcesPath || '', 'assets', 'app_icon.ico'))
    ? path.join(process.resourcesPath, 'assets', 'app_icon.ico')
    : path.join(__dirname, '..', 'assets', 'app_icon.ico');

  win = new BrowserWindow({
    width: DEFAULT_WIN.w,
    height: DEFAULT_WIN.h,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#14171d',   // 与左侧栏/标题栏同值：加载与启动界面那一瞬间不闪别的深灰
    show: false,
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  /* 标题栏（Windows 的 caption）是系统画的一条：窗口图标 + 标题文字都在上面。
     界面上只要一条**空条**（颜色跟着左栏走，见下面的 DWM 配色），所以：
       · 标题置空，并把页面的 page-title-updated 拦掉 —— 不拦的话 <title> 一变
         Electron 就会把 "ComicMr" 写回 caption；
       · 小图标（caption 用的 ICON_SMALL）换成 16×16 全透明，由下面的常驻 PowerShell
         进程去设（Electron 的 setIcon 会连任务栏那张大图标一起换掉，不能这么干）。 */
  win.on('page-title-updated', e => e.preventDefault());
  win.setTitle('');

  // 标题栏配色与页面首帧并行准备：窗口对象一建好就发起（这时 hwnd 已可用），
  // 但上屏要等它落地 —— 否则第一眼是系统默认灰，约 1 秒后才变色。
  // 最多等 1.4 秒，PowerShell 万一卡住也不能把窗口一直藏着。
  const captionReady = startCaptionPainter();
  win.once('ready-to-show', async () => {
    await Promise.race([captionReady, new Promise(r => setTimeout(r, 1400))]);
    if (!win || win.isDestroyed()) return;
    /* 上屏前先在隐藏状态里强制重绘一帧、留一点时间让它提交（隐藏窗口的合成表面
       在 Windows 上不保留，上屏后系统要先拿到一帧才有东西可画）。 */
    try { win.webContents.invalidate(); } catch (err) { logLine('invalidate failed: ' + err); }
    await new Promise(r => setTimeout(r, 70));
    if (!win || win.isDestroyed()) return;
    /* 即便先重绘了一帧，上屏的头一两帧客户区仍可能是**纯白**（实测：标题栏已是深色、
       客户区 253/255 白，约 2 帧 ≈30ms）—— 那是 DWM 还没拿到窗口内容时的默认底色，
       构造函数里的 backgroundColor、窗口类背景刷都盖不住（背景刷染成红色实测照样白），
       capturePage 逼渲染也压不住（实测那一帧照样 253）。所以分两层：
       ① 窗口层只做「先透明上屏、再一次性变不透明」——透明那 200ms 把白帧吞掉，不做
          逐级 alpha（那条实测既卡又不匀，DWM 在 alpha=0 时不组帧，首帧落地时 alpha
          已经爬到 0.5，只剩尾巴几档硬跳）；
       ② 真正的「渐入」交给页面自己：loading.html 的 .box 初始 opacity 0，上屏后壳给
          body 加 .ready，140ms 的 CSS transition 在合成器上跑 —— 60fps、匀速、无台阶，
          而且是暗底里的内容浮出来，不会透出桌面。 */
    try { win.setOpacity(0); } catch (err) { logLine('setOpacity(0) failed: ' + err); }
    /* 只用于自动化验收：录屏时把窗口压在最上层，免得被其它全屏窗口挡住拍不到。
       正常启动不受影响（默认不置顶）。 */
    if (process.env.CM_TOPMOST) { try { win.setAlwaysOnTop(true); } catch (err) { logLine('topmost failed: ' + err); } }
    win.show();
    /* 200ms 后才显形：头一两帧的白就落在这段里；显形的同时触发页面淡入，
       所以用户看到的是「深色窗口出现 → 徽章/字标/进度线 140ms 浮上来」。 */
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      try { win.setOpacity(1); } catch (err) { logLine('setOpacity(1) failed: ' + err); }
      try { win.webContents.executeJavaScript("document.body.classList.add('ready')", true); } catch (err) { logLine('ready failed: ' + err); }
    }, 200);
  });

  // 开发模式（npm start / 直接跑 electron.exe）下的改界面快捷键：
  // 壳里没有菜单栏，Ctrl+R / F5 默认不生效，这里手动接上；打包版不启用。
  // F5 或 Ctrl+R 刷新页面，F12 或 Ctrl+Shift+I 打开 DevTools（可实时调样式再回写文件）。
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = (input.key || '').toLowerCase();
      const ctrl = input.control || input.meta;
      if (key === 'f5' || (ctrl && !input.shift && key === 'r')) {
        event.preventDefault();
        win.webContents.reloadIgnoringCache();
      } else if (key === 'f12' || (ctrl && input.shift && key === 'i')) {
        event.preventDefault();
        win.webContents.toggleDevTools();
      }
    });
  }

  win.on('enter-full-screen', () => {
    logLine('enter-full-screen');
    if (win && !win.isDestroyed()) win.webContents.send('fullscreen-changed', true);
  });
  win.on('leave-full-screen', () => {
    logLine('leave-full-screen');
    fsSaved = null;                      // 真的回到窗口态了，还原几何可以丢掉
    fsWanted = false;
    if (fsGuard) { clearTimeout(fsGuard); fsGuard = 0; }
    if (win && !win.isDestroyed()) win.webContents.send('fullscreen-changed', false);
    // 排队中的「恢复默认窗口」：全屏时点的，退出全屏这一刻才真的生效
    setTimeout(() => flushPendingReset('leave-full-screen'), 0);
  });
  // 最大化时点的「恢复默认窗口」同理：等窗口自己取消最大化后再还原
  win.on('unmaximize', () => setTimeout(() => flushPendingReset('unmaximize'), 0));

  /* 尺寸实时回送：设置页「窗口尺寸」框里显示的是当前实际外框，
     用户手动拖边改大小时也要跟着变。Windows 在拖拽过程中会连续发 resize，
     这里做 50ms 尾随节流（拖动时约每 50ms 一次，松手后一定有最后一次），
     只回 { w, h }，页面自己决定要不要写进框里。 */
  let sizeTimer = 0;
  const pushSize = () => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    win.webContents.send('window-resized', { w: b.width, h: b.height, state: windowState(win) });
  };
  const queueSize = () => {
    if (sizeTimer) return;
    sizeTimer = setTimeout(() => { sizeTimer = 0; pushSize(); }, 50);
  };
  win.on('resize', queueSize);
  win.on('maximize', queueSize);
  win.on('unmaximize', queueSize);
  win.on('enter-full-screen', queueSize);
  win.on('leave-full-screen', queueSize);

  win.on('closed', () => {
    win = null;
    stopCaptionPainter();
  });

  // 站内链接之外一律交给系统浏览器，不在壳里开第二个窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.loadFile(path.join(__dirname, 'pages', 'loading.html'));

  /* 鼠标侧键（后退 / 前进）在 Chromium 里走的是「浏览器历史」，而这个窗口的历史栈只有
     「loading.html → index.html」两格：按一下后退就退回那张纯黑的开屏页 —— 用户看到的就是
     「页面直接变黑」，再按前进才回到书架。两头都堵死：
       · app-command 先拦掉侧键：后退改调页面自己的「返回上一级」（和 Esc / Backspace 同一套
         语义），前进什么也不做；
       · 每次文档加载完把历史栈清成只剩当前页，别的方式（键盘浏览器键 / 触摸板手势 /
         页面里的 history.back()）也就退不回加载页了。 */
  win.on('app-command', (e, cmd) => {
    if (cmd !== 'browser-backward' && cmd !== 'browser-forward') return;
    e.preventDefault();
    if (cmd === 'browser-backward' && win && !win.isDestroyed()) {
      win.webContents
        .executeJavaScript('window.CM && CM.goUp ? (CM.goUp(), 1) : 0')
        .catch(() => {});
    }
  });

  // 页面加载完就确认一次「桥有没有注进页面」，并记下全屏按钮的 CSS 坐标（排查点击落空用）
  win.webContents.on('did-finish-load', async () => {
    // 历史栈只留当前页：侧键 / 手势都退不回开屏页（加载 loading.html 时清一次，
    // 换到 index.html 后再清一次，之后 history.length 恒为 1）
    try { win.webContents.navigationHistory.clear(); }
    catch (err) { logLine('nav history clear failed ' + err); }
    try {
      const info = await win.webContents.executeJavaScript(`
        (function () {
          var b = document.getElementById('ct-full');
          var r = b ? b.getBoundingClientRect() : null;
          return JSON.stringify({
            url: location.href,
            btn: !!b,
            rect: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null,
            cm: !!(window.CM && window.CM.toggleFullscreen),
            bridge: !!(window.api && typeof window.api.toggleFullscreen === 'function'),
            zoom: window.devicePixelRatio,
            inner: [window.innerWidth, window.innerHeight]
          });
        })()
      `);
      logLine('did-finish-load ' + info);
    } catch (err) {
      logLine('bridge probe failed ' + err);
    }
  });
}

// ---------------------------------------------------------------- 全屏 / 桥
/* Windows 的 setFullScreen 只有「瞬间换形态」这一种，没有过渡，硬切很难看。
   之前试过让窗口逐帧 setBounds 长到全屏：每一帧都要求整页按新宽度重排，观感发飘，桌面还会露出来 —— 否掉。
   也试过截图 + 缩放溶解：两端的排版列数不一样（窗口 6 列 / 全屏 13 列），末段溶解会叠出重影 —— 也否掉。

   现在这套只做两件事：
     进入：立刻真切全屏，由页面把整页内容先缩成「旧窗口那么大、压暗 + 轻微模糊」的姿态，
           再在 300ms 内放大到 1、回到清晰 —— 那一帧排版突变被压暗和模糊盖住，眼睛只看得到放大。
     退出：页面把内容缩回「还原后窗口该在的位置」，同时压暗 + 加模糊；缩到位后页面发 fs-restore，
           壳才真的退出全屏，页面再把模糊和压暗补回来（真实画面「对上焦」）。
   所以窗口尺寸只在退出动画的最后一刻变一次，而且那一帧页面正处在模糊 + 压暗状态，看不到硬切。
   这里只提供几何和「延迟还原」，动画全在页面（合成器）里跑。 */
let fsSaved = null;                      // 进全屏前的几何，退出时作为缩放目标
let fsGuard = 0;                         // 页面没接上时的兜底还原
let fsWanted = false;                    // 这次全屏是页面在管（退出交给页面收尾）

const FS_GUARD_MS = 1200;

function fsRect(r) { return { x: r.x, y: r.y, w: r.width, h: r.height }; }

function restoreFullscreenNow() {
  if (fsGuard) { clearTimeout(fsGuard); fsGuard = 0; }
  fsWanted = false;
  if (win && !win.isDestroyed() && win.isFullScreen()) win.setFullScreen(false);
}

ipcMain.handle('fs-geom', () => {
  if (!win || win.isDestroyed()) return null;
  const outer = win.getBounds();
  const content = win.getContentBounds();
  const display = screen.getDisplayMatching(outer).bounds;
  return {
    content: fsRect(content),
    display: fsRect(display),
    saved: fsSaved ? fsRect(fsSaved.content) : null,
    full: win.isFullScreen(),
  };
});

ipcMain.handle('toggle-fullscreen', (_e, want) => {
  if (!win || win.isDestroyed()) return false;
  const w = win;
  const target = (typeof want === 'boolean') ? want : !w.isFullScreen();
  logLine('toggle-fullscreen want=' + String(want) + ' target=' + target);

  if (target) {
    if (w.isFullScreen()) return true;
    if (!fsSaved) fsSaved = { outer: w.getBounds(), content: w.getContentBounds() };
    fsWanted = true;
    w.setFullScreen(true);                 // 页面已经盖好了暗底，这一下切在它后面
    return true;
  }

  if (!w.isFullScreen()) return false;
  /* 退出不在这里切：页面要先把内容缩到「还原后窗口的位置」，那一刻才允许窗口变小。
     页面缩完会发 fs-restore；万一页面没接上（比如动画被打断），1.2 秒后自己还原，
     不能把窗口卡在全屏里。 */
  fsWanted = true;
  if (fsGuard) clearTimeout(fsGuard);
  fsGuard = setTimeout(restoreFullscreenNow, FS_GUARD_MS);
  return false;
});

ipcMain.on('fs-restore', () => restoreFullscreenNow());

ipcMain.handle('is-fullscreen', () => (win && !win.isDestroyed() ? win.isFullScreen() : false));

// -------------------------------------------------- 窗口尺寸（设置页那一行）
/* 设置页「窗口尺寸」下拉框：选中某一档预置尺寸 → 窗口改到那一档并在当前屏幕上居中。
   启动那一档仍由 DEFAULT_WIN（与 createWindow 同一处定义）决定，这里只做「改尺寸」这一件事。

   **生效条件（用户口径）**：只对「非全屏、非最大化」的窗口立即生效。
   处在最大化 / 全屏时点它，不立刻把窗口拽出那个状态，只记一个 pendingSize，
   等窗口自己退出该状态（unmaximize / leave-full-screen）后再改 —— 这样不会跟
   全屏那套「页面收尾 + fs-restore」流程抢方向盘，也不会让用户点一下窗口突然跳档。 */

let pendingSize = null;          // 已请求、但当前处在最大化 / 全屏，等退出后再改到这一档

/* 判定「现在是不是处在全屏 / 最大化」。
   isMaximized() 在个别时序上会假阳性（新窗口刚 show、或刚被外部 MoveWindow 过之后，
   它报 maximized 而外框其实还是默认那一档 1600×900），所以再加一道外框比对：真最大化的外框
   会铺满当前屏幕的 workArea，否则按普通窗口算。 */
function windowState(w) {
  if (!w || w.isDestroyed()) return 'gone';
  if (w.isFullScreen()) return 'fullscreen';
  if (w.isMaximized()) {
    const b = w.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    if (b.width >= area.width - 2 && b.height >= area.height - 2) return 'maximized';
  }
  return 'normal';
}

/* 把窗口改成指定尺寸（外框值），**只动尺寸、不动位置**，返回落地后的实际尺寸。
   位置按用户口径保持不动：改尺寸以左上角为锚点（setSize 默认就是这么做的），
   不做任何居中 —— 之前那版会重新居中，用户明确要求取消。
   唯一的例外是「改完会跑到屏幕外」：那种情况下只把溢出的那部分推回来，
   让窗口仍然完整留在工作区里；正常尺寸下不会碰坐标。
   尺寸先按当前屏 workArea 收口：预置里的 2560×1440 就是整屏分辨率，原样套上去会顶出屏幕、
   把任务栏也盖住，因此夹到工作区；下限仍守着窗口的 minWidth / minHeight。 */
function applyWindowSize(w0, h0) {
  if (!win || win.isDestroyed()) return null;
  const w = win;
  if (windowState(w) === 'maximized') w.unmaximize();
  const here = w.getBounds();
  const area = screen.getDisplayMatching(here).workArea;
  const want = {
    w: Math.min(area.width, Math.max(980, Math.round(w0))),
    h: Math.min(area.height, Math.max(640, Math.round(h0))),
  };
  w.setSize(want.w, want.h, false);
  // 尺寸落定后再取一次外框：DPI 缩放下可能被取整，越界判断要按实际值算
  const b = w.getBounds();
  const a = screen.getDisplayMatching(b).workArea;
  const nx = Math.min(b.x, a.x + a.width - b.width);     // 只推「超出右边」那一截
  const ny = Math.min(b.y, a.y + a.height - b.height);   // 只推「超出下边」那一截
  if (nx !== b.x || ny !== b.y) {
    w.setPosition(Math.max(a.x, nx), Math.max(a.y, ny));
    logLine('set-window-size 越界回推 -> ' + JSON.stringify(w.getBounds()));
  }
  const out = w.getBounds();
  logLine('set-window-size ' + want.w + 'x' + want.h + ' -> ' + JSON.stringify(out));
  return { w: out.width, h: out.height };
}

function applyDefaultWindow() {
  return !!applyWindowSize(DEFAULT_WIN.w, DEFAULT_WIN.h);
}

// 退出那两个状态后，把「排队中的尺寸改动」补上（排队的不一定是启动那一档）
function flushPendingReset(why) {
  if (!pendingSize) return;
  if (!win || win.isDestroyed()) { pendingSize = null; return; }
  if (windowState(win) !== 'normal') return;
  const want = pendingSize;
  pendingSize = null;
  logLine('pending size applied after ' + why);
  const r = applyWindowSize(want.w, want.h);
  // 这次是「退出状态后才生效」的，页面点选时已经提示过「已记下」，真正落地的一刻再回一句
  if (win && !win.isDestroyed()) win.webContents.send('window-reset-done', r || null);
}

ipcMain.handle('window-defaults', () => Object.assign({}, DEFAULT_WIN));

/* 当前外框尺寸：设置页「窗口尺寸」下拉框里显示的就是它（不是预置值，
   因为用户可以拖边改大小，显示实际值才不会撒谎）。 */
ipcMain.handle('window-size', () => {
  if (!win || win.isDestroyed()) return { w: DEFAULT_WIN.w, h: DEFAULT_WIN.h, state: 'gone' };
  const b = win.getBounds();
  return { w: b.width, h: b.height, state: windowState(win) };
});

/* 返回 { ok, state, w, h }：state = 'normal' | 'maximized' | 'fullscreen'；
   w / h 是实际落地尺寸（被 workArea 夹过之后的），页面据此决定提示语与框内文字。 */
ipcMain.handle('reset-window', (_e, size) => {
  if (!win || win.isDestroyed()) return { ok: false, state: 'gone' };
  const w0 = (size && size.w) ? size.w : DEFAULT_WIN.w;
  const h0 = (size && size.h) ? size.h : DEFAULT_WIN.h;
  const state = windowState(win);
  logLine('reset-window state=' + state + ' want=' + w0 + 'x' + h0);
  if (state === 'fullscreen' || state === 'maximized') {
    pendingSize = { w: w0, h: h0 };            // 不抢状态：等用户自己退出再改尺寸
    return { ok: true, state, w: Math.round(w0), h: Math.round(h0) };
  }
  const r = applyWindowSize(w0, h0);
  return r ? { ok: true, state: 'normal', w: r.w, h: r.h } : { ok: false, state: 'gone' };
});

// 页面算出的实时上沿配色（书库 / 阅读 / 浅色主题各不同），转给常驻刷色进程
ipcMain.on('chrome-color', (_e, bg, fg) => {
  setCaptionColor(bg, fg);
});

// ---------------------------------------------------------------- 生命周期
const locked = app.requestSingleInstanceLock();
if (!locked) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(async () => {
    startServer();
    createWindow();

    const ok = await waitServer(23000);
    if (!win || win.isDestroyed()) return;
    if (ok) {
      await fadeSplash(win);
      if (!win || win.isDestroyed()) return;
      win.loadURL(ORIGIN + '/index.html');
    } else {
      win.loadFile(path.join(__dirname, 'pages', 'error.html'));
    }
  });
}

app.on('window-all-closed', () => app.quit());

app.on('will-quit', () => {
  stopCaptionPainter();
  if (!server) return;
  try { server.kill(); } catch (e) { /* 忽略 */ }
  // 后端可能还挂着子进程，兜底按进程树清理
  try {
    spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { windowsHide: true });
  } catch (e) { /* 忽略 */ }
  server = null;
});


