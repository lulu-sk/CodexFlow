# Windows 录屏验收

在 Windows x64 上安装 Visual Studio 2022 的桌面 C++ 工具和 Windows SDK 10.0.26100。构建脚本通过 vswhere 查找工具。开发机缺少 C++ 编译器时可以继续开发截图，发行校验要求有可运行的录屏助手。

## 运行

使用双屏测试桌面，关闭通知和其他音视频程序。用例会实际截取测试窗口所在的屏幕区域、短时全屏录制、播放测试音并录制应用声或系统声。测试期间请勿操作鼠标、切换窗口或显示敏感内容。脚本使用独立临时配置，不调用发送功能。

在仓库根目录运行以下命令。

验收前可在当前 PowerShell 会话将 `TEMP` 和 `TMP` 环境变量设为有足够空间的本地固定盘目录。总脚本在该目录内创建独立子目录，结束后清理测试媒体和浏览器缓存。跨盘打包时将 `CF_RECORDER_PACK` 设为包含 `win-unpacked` 的目录。

~~~powershell
npm run build:electron
npm run build:web
npm run i18n:check
npm run test -- electron/recording/recording.test.ts web/src/features/capture/capture.test.ts web/src/features/capture/entry.test.tsx electron/feedback/captureShortcuts.test.ts
npm run native:electron
node scripts/recorder/acceptance.cjs
~~~

单项复现用 `npm run test:recorder -- --full`。检查便携包时，先把 Windows 目录版生成到 `.tmp/recorder-pack/win-unpacked`，再运行 `node scripts/recorder/acceptance.cjs --packaged`。包内测试使用本仓库的 Electron 加载发行归档、预加载脚本和解包助手，不改动已安装应用。

## 覆盖范围

| 参数 | 断言 |
| --- | --- |
| `--conflict`、`--discard` | 排除失败且停止键被占用时拒录，清理空登记，释放后隐藏录制，拒绝第二个助手并验证重复停止。取消重录后确认放弃并清理 |
| `--fps15`、`--fps30` | 切换帧率后实录并逐包核对裁剪结果 |
| `--fixture --bad-mix`、`--fixture --bad-stem` | 合成片音轨时长减半，分别核对主片拒绝发布且分片保留、分轨隔离且主片可用 |
| `--restart-failure` | 模拟重录时助手异常退出，核对中断提示和已保留的旧视频 |
| 默认、`--restart`、`--close` | 框选、鼠标点击录屏图标、点击返回、按 G 重进、遮挡取色、暂停、继续、重录、关闭选择、停止、拖动播放和导出。检查准备和结果窗口允许捕获，录制中浮条受保护或隐藏 |
| `--full`、`--full --remote`、`--secondary` | 全屏和副屏物理位置、画面变化和遮挡范围。对比全屏成片中默认排除浮条和远程模式保留浮条 |
| `--cross`（单独执行） | 主屏右侧需有同缩放、顶部对齐的屏幕。跨屏框选后往返截图，核对四边、左屏动态画面、遮挡与右屏绿色区域 |
| `--loss`、`--dual`、`--app-tone --mute` | 真实进程退出保护、重选、包含与排除回环、静音和恢复。双声源测试由总脚本单独启动干扰进程 |
| `--app-tone --trim` | 拒绝过短范围。核对保留画面和声音每包内容及音画相对偏移 |
| `--direct`、`--fixture` | 使用合成画面和提示，核对直接绘入且无事件文件、可编辑提示删除和重开、调音、单轨导出、取消、原件保护、移动关联和资料删除 |
| `--ui-crash`、`--crash`、`--recover` | 分别终止界面、原生助手、独立测试主进程，检查保存、可播放时长及原始分片保留 |
| `--display`、`--lock`、`--low-space`、`--remux` | 注入显示器移除、锁屏通知、低余量和未知扩展块，检查保护收尾和兼容副本 |

停止计时到结果页出现为止，包含索引生成和系统解码校验。低空间用例还包括等待下一轮磁盘检查。稀疏大文件和中断写入由定向测试覆盖。

仅在允许覆盖系统剪贴板时单独执行 `node scripts/recorder/acceptance.cjs --copy-timing`。连续录制 20 次，每行两个数字依次为停止到保存、停止到原生文件复制回读的毫秒数。随后用系统文件列表再次比对，匹配后清空剪贴板，无法恢复原内容。

## 另需实机验收

直接启动解压后的 CodexFlow.exe，框选后点击录屏图标，用另一款录屏软件核对准备菜单可见，再开始和停止录制。录制期间，基于桌面捕获的远程软件可能看不到浮条，可在系统托盘停止录制。

需单独测试麦克风讲解、蓝牙切换、输入法与真实键鼠、锁屏休眠和热插拔、慢盘与断电、文件剪贴板、系统播放器与外部客户端。用相同工作负载做三轮未录制、CodexFlow 和 OBS 对比，记录十分钟连续编号、资源开销与可读性。30 分钟、2 小时、8 小时的实机同步和资源曲线要分开记录，合成时间轴只验证封装与索引。
