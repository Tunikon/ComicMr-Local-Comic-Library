// 打包后补图标：electron-builder 的 signAndEditExecutable 关掉后不会写 exe 图标，
// 这里用 rcedit 手动补上（图标 + 版本信息）。只用在本机打包流程里，运行时不参与
// （package.json 的 pack:dir / pack:portable 末尾会调它）。
//
// 为什么不在原地改那个 exe：rcedit 的改法是「写一份新文件、把旧文件删掉再顶替」，
// 被它顶掉的那份旧 exe 有 180 MB 左右，会在 D: 盘回收站里留下一条记录 —— 每打一次包
// 就多一条，正是这一轮想清零的"条目数"。
// 所以：把 exe 复制到 **系统盘临时目录**（C: 盘，那边的删除是真删，不留记录）再改，
// 改完用写句柄把内容覆盖回 dist 里那份（覆盖写不产生删除动作），并 ftruncate 对齐长度，
// 最后清掉临时目录。这样一次打包在回收站里连一条都不会留下。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

// 本文件在 electron/tools/ 下，往上两级才是工程根
const root = path.resolve(__dirname, '..', '..');
const exe = path.join(root, 'dist', 'win-unpacked', 'ComicMr.exe');
const ico = path.join(root, 'assets', 'app_icon.ico');

if (!fs.existsSync(exe)) {
  console.error('patch-icon: 没找到 ' + exe);
  process.exit(1);
}
if (!fs.existsSync(ico)) {
  console.error('patch-icon: 没找到 ' + ico);
  process.exit(1);
}

// 临时目录必须和工程不在同一个盘：同一个盘上 rcedit 删旧文件照样进回收站
const rootDrive = path.parse(root).root.toLowerCase();
const candidates = [os.tmpdir(), process.env.TEMP, 'C:\\Windows\\Temp']
  .filter(Boolean)
  .filter(p => path.parse(p).root.toLowerCase() !== rootDrive);
if (!candidates.length) {
  console.error('patch-icon: 找不到与工程不同盘的系统临时目录，放弃（避免又往回收站塞一条）');
  process.exit(1);
}
const workDir = fs.mkdtempSync(path.join(candidates[0], 'cm-patch-'));
const workExe = path.join(workDir, 'ComicMr.exe');

const m = require('rcedit');
const rcedit = typeof m === 'function' ? m : (m.default || m.rcedit);

function cleanup() {
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结果 */ }
}

(async () => {
  fs.copyFileSync(exe, workExe);          // 先把「原件」搬到系统盘临时目录
  await rcedit(workExe, {
    icon: ico,
    'version-string': {
      FileDescription: 'ComicMr',
      ProductName: 'ComicMr',
      CompanyName: 'ComicMr',
      OriginalFilename: 'ComicMr.exe',
    },
  });
  // 覆盖写回：只用写句柄改内容 + 改长度，没有删除动作，所以不会在回收站留记录
  const patchedSize = fs.statSync(workExe).size;
  const fd = fs.openSync(exe, 'r+');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    const rd = fs.openSync(workExe, 'r');
    let pos = 0;
    try {
      for (;;) {
        const n = fs.readSync(rd, buf, 0, buf.length, pos);
        if (!n) break;
        fs.writeSync(fd, buf, 0, n, pos);
        pos += n;
      }
    } finally { fs.closeSync(rd); }
    fs.ftruncateSync(fd, pos);
  } finally { fs.closeSync(fd); }

  cleanup();
  const out = fs.statSync(exe).size;
  if (out !== patchedSize) {
    console.error('patch-icon: 回写后大小不符（' + out + ' vs ' + patchedSize + '）');
    process.exit(1);
  }
  console.log('patch-icon: ok -> ' + exe + '（' + out.toLocaleString() + ' B；临时件在系统盘，打完即清，回收站 0 条）');
})().catch(err => {
  cleanup();
  console.error('patch-icon: 失败 ' + err.message);
  process.exit(1);
});
