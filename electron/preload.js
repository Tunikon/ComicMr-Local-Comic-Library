// 只给页面暴露「窗口能力」，不暴露 Node。页面的全屏按钮/快捷键都走这里。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  toggleFullscreen: (want) => ipcRenderer.invoke('toggle-fullscreen', want),
  isFullscreen: () => ipcRenderer.invoke('is-fullscreen'),
  onFullscreen: (cb) => {
    ipcRenderer.on('fullscreen-changed', (_e, on) => cb(on));
  },
  // 全屏转场：页面要拿「当前客户区 / 整屏 / 上次进全屏前的几何」自己算缩放，
  // 退出则等页面把内容缩到位后发 fsRestore，壳才真正把窗口变回去。
  fsGeom: () => ipcRenderer.invoke('fs-geom'),
  fsRestore: () => ipcRenderer.send('fs-restore'),
  // 把「紧贴系统标题栏下方那一块的实际颜色」告诉外壳，让原生标题栏跟着刷成同色
  setChromeColor: (bg, fg) => ipcRenderer.send('chrome-color', bg, fg),
  // 设置页「窗口尺寸」下拉框：选中某一档预置尺寸 → 窗口改到那一档并居中；
  // 不传尺寸则回到启动那一档（1320×900，数字由主进程给，页面不写死）
  resetWindow: (w, h) => ipcRenderer.invoke('reset-window', (w && h) ? { w, h } : null),
  windowDefaults: () => ipcRenderer.invoke('window-defaults'),
  // 当前外框尺寸 + 窗口状态：下拉框里显示的是实际尺寸，不是预置值
  windowSize: () => ipcRenderer.invoke('window-size'),
  // 窗口尺寸实时变化（手动拖边 / 双击标题栏最大化 / 全屏进出都会发，壳里 50ms 节流），
  // 设置页拿它把框里的数字实时改掉
  onWindowResized: (cb) => { ipcRenderer.on('window-resized', (_e, size) => cb(size)); },
  // 排队中的尺寸改动在退出全屏 / 取消最大化后真正生效时，壳回头通知页面一声（带上实际尺寸），
  // 好让页面把框内文字改对、再弹一句「已设置为 …」，不至于那一下没有任何反馈
  onWindowReset: (cb) => { ipcRenderer.on('window-reset-done', (_e, size) => cb(size)); },
});
