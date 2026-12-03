; ComicMr 安装器自定义卸载清理。
; 标准 NSIS 卸载会删掉文件，但因为卸载器当时的工作目录还在安装目录里，
; 最后会留下一个空文件夹。先切到临时目录，再把安装目录本身删掉。
!macro customUnInstall
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR"

  ; NSIS 安装器会把自身复制到 %LOCALAPPDATA%\comicmr-updater\installer.exe，
  ; 标准卸载不会清这份缓存（约 95 MB）。升级安装时保留，正常卸载时清掉。
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\comicmr-updater"
  ${endif}
!macroend
