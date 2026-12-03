// 打包前把旧 dist「改名归档」，而不是删掉 —— 让每轮打包在回收站里留 0 条记录。
//
// 背景：本机 D: 盘上的删除会被盘级机制接住，每删一个文件就在 $Recycle.Bin 里记一条，
// 所以「清掉旧产物」以前会在回收站里堆出几千条（虽然大多是 0 字节壳）。
// 但回收站是按「被删的顶层项」计数的（实测：500 个文件的目录整体删除 → 只 +1 条），
// 而同一块盘上的**改名**是原子的元数据操作，根本不产生回收站记录。
//
// 所以改成：dist → _trash\dist-YYYYMMDD-HHMMSS（改名，0 条），新产物写进全新的 dist。
// _trash 最多留 3 个版本（用户指定的上限），超出时把最老的那个**整目录**删掉 —— 那一次
// 只多 1 条记录，而且删的是自己的归档，跟构建中间态无关，坏了也不影响打包。
// 顺带的好处：旧产物完整留着，哪版构建不对，把 _trash 里那份改名回来就回退了。
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const dist = path.join(root, 'dist');
const trash = path.join(root, '_trash');
const KEEP = 3;                                  // 最多保留的旧版本数
const taskkill = 'C:\\Windows\\System32\\taskkill.exe';
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

function stamp(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function countTree(dir) {
  let files = 0, bytes = 0;
  const walk = d => {
    for (const it of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, it.name);
      if (it.isDirectory()) walk(f);
      else { files++; try { bytes += fs.statSync(f).size; } catch { /* 消失中，忽略 */ } }
    }
  };
  walk(dir);
  return { files, bytes };
}

function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

// 整目录送回收站：只有一条记录（实测过），而不是逐文件删出几千条
function recycleDir(dir) {
  const cmd = "Add-Type -AssemblyName Microsoft.VisualBasic; "
    + "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('" + dir + "','OnlyErrorDialogs','SendToRecycleBin')";
  try {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', cmd], { stdio: 'pipe' });
  } catch (e) {
    return { ok: false, msg: (e.stderr || '').toString().trim().split('\n')[0] || e.message };
  }
  return { ok: !fs.existsSync(dir), msg: '' };
}

// 关掉占着 dist 的进程：打包出来的 ComicMr.exe，以及从**本工程**跑起来的开发版 electron.exe。
// 别按名字一把杀 electron.exe —— 那会连带干掉用户别的 Electron 应用，所以按可执行文件路径过滤。
function killLocks() {
  try { execFileSync(taskkill, ['/IM', 'ComicMr.exe', '/F'], { stdio: 'ignore' }); } catch { /* 没在跑 */ }
  const q = "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | "
    + "Where-Object { $_.ExecutablePath -like '" + root.replace(/\\/g, '\\\\') + "*' } | "
    + "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  try { execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', q], { stdio: 'ignore' }); } catch { /* 没有就算了 */ }
}

// 1) 旧 dist 改名归档
if (fs.existsSync(dist)) {
  fs.mkdirSync(trash, { recursive: true });
  const before = countTree(dist);
  const target = path.join(trash, 'dist-' + stamp(new Date()));

  let renamed = false;
  for (let attempt = 0; attempt < 4 && !renamed; attempt++) {
    try { fs.renameSync(dist, target); renamed = true; }
    catch {
      // 文件被占着（多半是打包出来的 exe / 开发版还开着）：关掉进程、等一会儿再试
      if (attempt < 3) {
        killLocks();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400 * (attempt + 1));
      }
    }
  }
  if (!renamed) {
    console.error('stash-dist: 旧 dist 改名失败（试了 4 次，仍有进程占着里面的文件），本次中止，不去动它');
    process.exit(1);
  }

  // 校验：名字换了、内容一丝不少、旧名字确实空了
  const after = fs.existsSync(target) ? countTree(target) : { files: -1, bytes: -1 };
  if (fs.existsSync(dist) || after.files !== before.files || after.bytes !== before.bytes) {
    console.error('stash-dist: 改名后校验不一致（改名前 ' + before.files + ' 个文件 / ' + mb(before.bytes)
      + '，改名后 ' + after.files + ' 个 / ' + mb(after.bytes) + '，dist 还在=' + fs.existsSync(dist) + '），本次中止');
    process.exit(1);
  }
  console.log('stash-dist: 旧产物已归档 → ' + path.relative(root, target)
    + '（' + after.files + ' 个文件 / ' + mb(after.bytes) + '，改名不动磁盘数据，回收站 0 条）');
} else {
  console.log('stash-dist: 没有旧 dist（首次打包或上一轮已归档）');
}

// 2) 归档数量超限：把最老的整目录删掉（每个目录只算 1 条回收站记录）
let stashes = [];
try {
  stashes = fs.readdirSync(trash, { withFileTypes: true })
    .filter(it => it.isDirectory() && /^dist-\d{8}-\d{6}$/.test(it.name))
    .map(it => it.name)
    .sort().reverse();                             // 名字带时间戳，字典序倒排即从新到旧
} catch { /* 还没有 _trash */ }

while (stashes.length > KEEP) {
  const old = stashes.pop();
  const full = path.join(trash, old);
  const r = recycleDir(full);
  if (r.ok) console.log('stash-dist: 归档超过 ' + KEEP + ' 个，已把最老的 ' + old + ' 整目录送回收站（只占 1 条记录）');
  else {
    console.log('stash-dist: 归档超过 ' + KEEP + ' 个，但 ' + old + ' 没删掉（' + r.msg + '）；先留着，不影响打包');
    break;
  }
}
console.log('stash-dist: 当前保留归档 ' + Math.min(stashes.length, KEEP) + ' 个（上限 ' + KEEP + '）');
