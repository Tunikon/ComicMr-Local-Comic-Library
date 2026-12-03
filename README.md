<p align="center">
  <img src="docs/assets/hero.png" alt="ComicMr - Local Comic Library — 本地漫画库阅读器" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Tunikon/ComicMr-Local-Comic-Library/releases/tag/v1.0.0">
    <img src="https://img.shields.io/badge/Download-v1.0.0-e06a9a?style=flat-square&logo=github&logoColor=white&labelColor=0b0c0f" alt="Download v1.0.0">
  </a>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-63d6dc?style=flat-square&logo=windows&logoColor=white&labelColor=0b0c0f" alt="Windows 10/11">
  <img src="https://img.shields.io/badge/Electron-33-8a7cf7?style=flat-square&logo=electron&logoColor=white&labelColor=0b0c0f" alt="Electron 33">
  <img src="https://img.shields.io/badge/Local--first-no%20upload-9aa4b2?style=flat-square&labelColor=0b0c0f" alt="Local first">
</p>

<p align="center">
  <strong>ComicMr - Local Comic Library</strong><br>
  一个安静、纯本地的漫画库阅读器。<br>
  扫描本机目录，用封面书架浏览，按单页或双页阅读。没有账号，不上传书库，不内置任何漫画内容。
</p>

---

## 功能

| 能力 | 说明 |
|---|---|
| <img src="docs/assets/icon-local.svg" width="26" align="top"> **本地优先** | 只读取你指定的本机文件夹；封面、进度和设置都留在本机，不需要登录，也不会上传书库。 |
| <img src="docs/assets/icon-shelf.svg" width="26" align="top"> **层级书架** | 从库根目录逐级进入子文件夹，直到单行本或散图册；封面网格、面包屑和返回都保持在同一条路径上。 |
| <img src="docs/assets/icon-reader.svg" width="26" align="top"> **阅读器** | 单页 / 双页、日漫从右向左、适应宽度 / 高度 / 整页、全屏、控件显隐，以及按书保存的阅读进度。 |
| <img src="docs/assets/icon-bin.svg" width="26" align="top"> **整理与回收** | 搜索当前层级及子文件夹、排序、筛选、多选、批量移动；删除进入软件自建回收站，保留 7 天，可多选恢复。 |

支持的阅读内容：常见图片格式（JPG / PNG / WebP / GIF / BMP 等）和 EPUB。  
书架还提供封面右键菜单：重载封面、设为背景、标记已读 / 未读、删除等操作。

## 开始使用

1. 打开 [Releases](https://github.com/Tunikon/ComicMr-Local-Comic-Library/releases/tag/v1.0.0)，下载 `ComicMr-v1.0.0-win64.zip`。
2. 解压到一个你常用的目录，运行 `ComicMr.exe`。这是免安装版本，不需要安装器。
3. 首次打开后，点左侧的「资源库」，添加你的漫画根目录。ComicMr 会扫描目录并生成封面书架。
4. 点文件夹进入下一层；点封面进入阅读器。阅读进度会自动保存。

> 当前发布包没有代码签名。Windows SmartScreen 可能提示「未知发布者」，需要点「更多信息 → 仍要运行」。如果介意，可以自行从源码构建。

### 快捷键

| 操作 | 默认键 |
|---|---|
| 上一页 / 下一页（随阅读方向） | `↑` / `↓` |
| 向左 / 向右翻页 | `←` / `→` |
| 第一页 / 最后一页 | `Home` / `End` |
| 单页 / 双页切换 | `D` |
| 日漫方向切换 | `M` |
| 全屏 | `F` |
| 显示 / 隐藏控件 | `H` |
| 返回上一级 | `Esc` / `Backspace` |

快捷键可以在设置页里按自己的习惯修改。

## 数据与隐私

- 可写数据保存在 `%APPDATA%\ComicMr`，包括书库配置、阅读进度、封面缓存和回收站。
- 漫画原文件始终留在你指定的目录里；ComicMr 只读取，不会上传。
- 删除操作会先把内容移进软件自己的回收站，保留 7 天后才彻底清理；不会使用系统回收站。
- 如果你想重新开始，退出程序后备份或删除 `%APPDATA%\ComicMr` 即可。

## 源码运行

源码运行需要 Windows、Node.js，以及项目内可用的 Python 运行时与 Pillow：

```powershell
npm install
npm start
```

发布用的免安装包由 `npm run pack:dir` 生成 `dist/win-unpacked`，再压缩成 ZIP；包内已内置 Python 运行时，普通用户直接使用 Release 里的 ZIP 即可。

## 说明

- 本项目不提供、不内置、不分发任何漫画内容；请只导入自己有权阅读的本地文件。
- README 中的视觉素材均为项目原创图形与图标，不含真实书库截图、漫画封面或个人数据。
- 当前仓库未附开源许可证，代码版权归作者所有；如需引用或分发，请先联系作者。

<p align="center">
  <sub>ComicMr · local comic library · Windows 10/11 x64</sub>
</p>

