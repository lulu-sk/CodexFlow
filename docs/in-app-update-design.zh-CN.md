# CodexFlow 应用内更新设计（1.0）

> 状态：首版已实现，随 1.0 发布，与实现不一致处以代码为准。配套交互原型：`docs/in-app-update-prototype.html`（用浏览器直接打开）。
> 文中所有界面文字都是草稿，落地前逐条确认。

## 0. 一页结论

| 环节 | 做法 | 为什么 |
| --- | --- | --- |
| 检测 | 沿用 `config9.json`（jsDelivr）里的 `latest.version` | 国内可达、已有缓存与回退；老客户端零影响 |
| 下载 | 直接下载 GitHub Release 上**现有的** `CodexFlow-vX.Y.Z-win-x64-portable.zip` | 下载流量直接进入该附件的 `download_count` 统计；发版不新增任何产物 |
| 下载地址 | 代码里写死 `github.com/lulu-sk/CodexFlow`，远端配置**不能**改下载地址 | ConfigStore 或 CDN 被篡改也无法把用户引到别的文件 |
| 安装 | **新版本自己装自己**：旧版只负责下载、校验、解压，退出时拉起新版 exe 的 helper 模式；helper 先备份旧文件、再复制新文件，失败就回滚 | 新版负责替换与恢复，旧版负责验证新版的来源和更新协议 |
| 替换位置 | 原目录原地替换 | 桌面/任务栏快捷方式、开始菜单 AUMID、用户放在目录里的其他文件都不受影响 |
| 体验 | 一键更新 → 后台下载 → “重启完成更新”或“稍后”（关闭时自动完成）；顶栏胶囊常驻，同一版本只主动弹一次 | 每一刻只有一个主按钮，关窗不等于取消，转化率高、打扰少 |
| 文案预览 | 发版时把 `latest` 草稿写进本地文件，用环境变量启动应用即进入预览模式，用**真实组件**展示各阶段，改文件即时刷新 | 文案点头前就能看到真实效果，不推送、不发版 |
| 依赖 | 不引入新依赖：不用 electron-updater；解压用系统自带 `tar.exe` | 已实测：bsdtar 3.8.8 能在中文路径下解压 zip，损坏的包返回非 0 |
| 范围 | 1.0 只做 Windows 绿色版；安装包架构预留，建议 1.1 发 | 先把所有存量用户都在用的绿色版路径做稳 |

## 1. 怎样才算完成

1. 1.0 及以后的绿色版，在设置/关于或启动提示里点一次“立即更新”，就能在不打开浏览器的情况下更新到新版本，原目录、快捷方式、用户数据都不变。
2. 下载、校验、解压或安装预检失败时，旧版仍可运行。替换失败要验证旧文件已恢复，再启动旧版。断电或恢复失败时，保留恢复所需文件并给出明确的恢复入口（5.9）。
3. 有终端会话在跑时，重启前明确提示会结束几个会话；用户也可以选“稍后”，关闭 CodexFlow 时自动完成，不打断当前工作。
4. 用户点更新后，客户端下载官方 Release 附件。用 GitHub 的附件下载数观察趋势；它无法区分安装成功、手动下载和重试。
5. 0.x 老版本的行为完全不变（继续弹窗、跳浏览器）。
6. 发版时，维护者不推送 ConfigStore 就能在本机应用里看到新文案在中英文、亮暗主题、各个阶段下的真实显示效果，改草稿后界面自动刷新。

## 2. 现状（只列和本方案有关的事实）

- 检测：`web/src/lib/about.ts` 的 `checkForUpdate` 读 `config9.json`，24 小时 localStorage 缓存，cdn → fastly 回退，优先走主进程 `utils.fetchJson`。
- 提示：`web/src/App.tsx`（启动检查约 8950 行，弹窗约 18730 行）。“下载”按钮只是用浏览器打开 `latest.url`（`releases/latest`）；“跳过本次”写入调试配置 `updates.skipVersion`（`electron/debugConfig.ts`）。
- 发版：绿色版打包脚本产出 `dist/win-unpacked`，再用 7-Zip 打成 `CodexFlow-vX.Y.Z-win-x64-portable.zip`（约 112 MB）和 `.7z`，zip 根目录是同名文件夹。tag 是 `vX.Y.Z`，Release 发布之后才推 ConfigStore。
- 数据：用户数据在 `%APPDATA%\CodexFlow`（多 profile 时有后缀，见 `electron/instance.ts`），不在程序目录里，所以替换程序目录不会丢数据。
- 网络：主进程用 undici `setGlobalDispatcher` 套上了应用自己的代理设置（系统/自定义/环境变量，`electron/main.ts` 的 `configureOrUpdateProxy`），主进程里的 `fetch` 天然走这套代理。
- 退出：`before-quit` 里有“活动终端确认”（`ptyManager.getActiveSessionCount()`），可多 profile 同时运行多个实例。
- 开始菜单：应用自己会在 `Programs\CodexFlow\CodexFlow.lnk` 维护一个快捷方式（`ensureWindowsUserShortcut`），AUMID 为 `com.codexflow.app`。
- `package.json` 已有 NSIS 配置（`artifactName: CodexFlow-${version}-Setup.${ext}`），但目前只发绿色版。

## 3. 关键决策

### D1 不用 electron-updater，自己实现

- electron-updater 只支持 NSIS 安装版，绿色版（存量用户全部是）用不了。
- `win.publisherName` 已配置为 `Lulu`，electron-updater 会据此校验安装包签名；包没有代码签名时会拒绝更新。
- 还要额外上传 `latest.yml`，改发版流程。
- 自己实现的核心只有“下载 + 解压 + 复制 + 回滚”，文件替换与恢复可单测，Windows 进程交接须使用打好的包验证。

### D2 下载源只用 GitHub Release 附件

- 计数：GitHub 对 `https://github.com/<owner>/<repo>/releases/download/<tag>/<asset>`（即 `browser_download_url`）提供附件下载总数，未承诺单次请求或安装对应的增量。走 jsDelivr 或第三方镜像不计数。
- 网络：CodexFlow 用户基本都在用 Codex/Claude CLI，普遍配了代理；主进程 `fetch` 已经走应用的代理设置。下载失败时给“用浏览器下载”兜底（浏览器下载同样计数）。
- 不做镜像：第三方镜像既不计数，又多一个信任点。

### D3 “新版本自己装自己”

旧版不可能在运行时覆盖自己的 exe、DLL 和 `app.asar`，必须有一个“旧进程退出后才干活”的执行者。候选方案：

| 方案 | 问题 |
| --- | --- |
| PowerShell / bat 脚本 | `-ExecutionPolicy Bypass -WindowStyle Hidden` 正是 360、火绒等重点拦截的模式；脚本里处理中文路径容易出编码问题；难以单测 |
| 额外编译一个 C# 小程序 | 多一个随包产物；第一版写死后，换文件逻辑就再也改不了 |
| **新版 exe 的 helper 模式（选用）** | 只多一个入口分支；换文件代码属于新版本，以后能随版本修复；纯 Node，中文路径安全 |

代价：`package.json` 的 `main` 要指向一个很小的入口文件，在加载庞大的 `main.ts` 之前分流。

### D4 原地替换：先备份、再复制、失败回滚

- 从 1.0 起，绿色包自带打包时生成的文件清单（相对路径和 SHA-256，清单自身单独管理）。先核对旧清单里待动文件的内容，再按新旧清单逐文件替换或移除。目录内用户新增的文件原样保留；新增路径与现有用户文件重名、类型冲突或待替换文件被手改时，在写入前停下并告知路径。
- 旧条目改名移进 `<安装目录>\.cf-update\backup\`（同一分区，改名瞬间完成），再把新文件复制进来，`CodexFlow.exe` 最后复制。
- 任一步失败，就删掉已复制的新文件，把备份移回原处。

### D5 用户点“更新”才下载，不在后台偷偷下

后台静默预下载能让计数更高，但每位用户每次发版都要白耗 112 MB 流量，属于刷量，不建议。真正提升计数的是把“打开浏览器 → 也许会下载”变成“一键直接下载附件”，见第 9 节。

### D6 远端配置不能指定下载地址

`config9.json` 只提供版本号和说明；下载地址由代码按约定拼出，并用 GitHub 官方附件元数据校验内容。这样 ConfigStore 或 CDN 出问题，最多是提示错版本，不会让用户下载别的文件。

## 4. 架构总览

```text
渲染进程                                   主进程（旧版）                              新版 exe（helper 模式）
──────────                                 ─────────────                                ──────────────────────
checkForUpdate() ─ config9.json
   │ 有新版
   ▼
UpdateDialog / UpdatePill
   │ host.update.download(v) ─────────▶  updater.startDownload(v)
   │                                       ├ 资格检查（版本形态/可写/磁盘空间）
   │                                       ├ resolveAsset：GitHub API 取 url/size/digest
   │                                       │   （无法取得可信摘要时转浏览器）
   │ ◀──── update:state（进度广播）──────  ├ 下载 .part，支持续传、空闲超时、重试 3 次
   │                                       ├ 校验 size / sha256
   │                                       ├ tar.exe 解压到 .cf-update\staging-<v>
   │                                       ├ 校验 CodexFlow.exe 存在、app.asar 内版本号 = v
   │                                       └ 写入已验证版本的 ready.json → phase=ready
   │ host.update.restart() ───────────▶  有活动会话 → 返回数量，界面内二次确认
   │                                       否则通过安装目录预检后 relaunch=true，再 app.quit()
   │                                    will-quit：写 job.json，拉起
   │                                       staging\CodexFlow.exe --cf-apply-update=<job> ──▶ entry.ts 分流到 apply.ts
   │                                                                                          ├ 显示“正在更新”小窗
   │                                                                                          ├ 等旧进程退出
   │                                                                                          ├ 旧条目 → backup（改名）
   │                                                                                          ├ 复制新条目（exe 最后）
   │                                                                                          ├ 失败 → 回滚
   │                                                                                          ├ 写 result.json
   │                                                                                          └ 按需启动 <安装目录>\CodexFlow.exe
新版首次启动：主窗口加载成功 → 确认本次更新 → 仅清理已结束的任务
```

目录布局（更新工作区与安装目录同分区，使用已确认归本应用所有的 `.cf-update`；同名目录无所有权标记时停下）：

```text
<安装目录>\
  CodexFlow.exe, *.dll, resources\ …        ← 只替换清单管理的文件
  （用户自己放的文件）                        ← 不动
  .cf-update\
    download\CodexFlow-vX.Y.Z-win-x64-portable.zip(.part)
    staging-X.Y.Z\CodexFlow-vX.Y.Z-win-x64-portable\…   ← helper 从这里运行
    ready.json   job.json   result.json
    backup\                                  ← 此次任务已移走的旧文件，连同持久化操作记录保留至确认完成
    helper-profile\                          ← helper 的 userData，隔离真实数据
```

## 5. 主进程设计

### 5.1 文件与职责

| 文件 | 职责 |
| --- | --- |
| `electron/entry.ts`（新） | 唯一入口：带 `--cf-apply-update=` 就进 helper，正常入口先检查是否有待恢复任务，再加载 `main` |
| `electron/update/edition.ts`（新） | 判断版本形态和安装目录 |
| `electron/update/updater.ts`（新） | 状态机、下载、校验、解压、退出时拉起 helper、新版启动收尾、IPC 注册 |
| `electron/update/apply.ts`（新） | helper 模式：等待、备份、复制、回滚、结果、拉起 |
| `electron/main.ts`（改） | 调 `registerUpdateIPC`；`will-quit` 交接当前安装目录已就绪的任务；主窗口 `session-end` 时禁止退出时更新；安装版跳过自建开始菜单快捷方式（第 10 节） |
| `electron/preload.ts`、`web/src/types/host.d.ts`（改） | 暴露 `host.update` |
| `package.json`（改） | `"main": "dist/electron/entry.js"`；同步更新 `scripts/assert-release-assets.cjs` 打包前后检查，核对入口、正常主进程和 helper 都在包里 |

### 5.2 入口分流（永久契约）

```ts
// electron/entry.ts
/** 应用入口：更新 helper 模式必须在加载 main 之前分流，避免触发单实例锁和各类初始化。 */
const applyArg = process.argv.find((a) => a.startsWith("--cf-apply-update="));
if (applyArg) require("./update/apply").runApplyUpdate(applyArg.slice("--cf-apply-update=".length));
else require("./update/startup").startNormalApp(); // 检查安装目录任务并登记实例，通过后才加载 main
```

**契约**：旧版会用 `CodexFlow.exe --cf-apply-update=<job.json 绝对路径>` 启动新版。1.0 起每个版本都必须继续接受这个参数和 job v1 结构，并在包内 package.json 声明 `codexflowUpdateProtocol: 1`。接收方必须验证该标记；旧的 0.x 包没有 helper 入口，即使版本号符合也不能执行。

```ts
/** 旧版写给新版 helper 的任务描述（v1，只增不改）。 */
type ApplyJobV1 = {
  v: 1;
  target: string;      // 安装目录
  taskId: string;      // 本次更新的唯一标识
  pid: number;         // 旧主进程 PID
  startedAt: string;   // 核对该进程的创建时间，防止 PID 被复用
  relaunch: boolean;   // 完成后是否启动新版
  args: string[];      // 仅从已生效配置重建 profile 和 user-data-dir 参数
  from: string;        // 旧版本号
  to: string;          // 新版本号
  locale: string;      // helper 小窗文案语言
};
```

### 5.3 版本形态判定

```ts
export type UpdateEdition = "portable" | "installer" | "dev" | "unsupported";

/** 判断当前运行形态；只有绿色版（1.1 起含安装版）支持应用内更新。 */
export function detectEdition(): UpdateEdition {
  if (!app.isPackaged) return "dev";
  if (process.platform !== "win32" || process.arch !== "x64") return "unsupported";
  const dir = path.dirname(process.execPath);
  if (fs.existsSync(path.join(dir, `Uninstall ${app.getName()}.exe`))) return "installer";
  return hasPortableManifest(dir) ? "portable" : "unsupported";
}
```

只有绿色版打包步骤写入受管文件清单，安装版不带它。缺少绿色版标记的目录只能去发布页手动下载。

安装目录不可写（例如被手动放进 `Program Files`）不算一种形态，而是在开始下载时探测：建 `.cf-update` 失败就报 `not_writable`，界面退回“用浏览器下载”。

### 5.4 状态与 IPC

```ts
export type UpdatePhase = "idle" | "downloading" | "verifying" | "ready" | "error";
export type UpdateErrorCode =
  | "network" | "not_found" | "corrupt" | "extract_failed"
  | "not_writable" | "disk_full" | "busy" | "file_conflict" | "incompatible_package";

export type UpdateSnapshot = {
  edition: UpdateEdition;
  phase: UpdatePhase;
  version?: string;
  received?: number; total?: number; bytesPerSec?: number;
  error?: { code: UpdateErrorCode; message?: string };
  lastResult?: { taskId: string; status: "success" | "rolledBack"; from: string; to: string; error?: string }; // 主窗口确认后清除
};
```

| 通道 | 参数 | 返回 |
| --- | --- | --- |
| `update.getState` | – | `UpdateSnapshot` |
| `update.ackResult` | `{ taskId }` | 仅主窗口可确认已展示的对应结果；重复确认无副作用 |
| `update.download` | `{ version }` | `{ ok, error? }`。校验 `^\d+\.\d+\.\d+$` 且大于当前版本、形态为 portable、取得该安装目录的写入权，且没有待替换或待恢复的任务 |
| `update.cancel` | – | `{ ok }`，保留 `.part` 以便续传 |
| `update.restart` | `{ confirmedSessions?: number }` | 仅就绪时可用；其他实例仍在运行返回 `busy`，当前会话数超过确认数（默认 0）时返回 `{ ok: false, activeSessions }`。全部通过才退出 |
| `update:state`（事件） | `UpdateSnapshot` | 广播给所有窗口，下载进度最多每 200 ms 一次 |

“检测有没有新版”仍留在渲染进程（`about.ts`），主进程只管拿到版本号之后的事，改动最小。

### 5.5 定位附件

- 从经过严格校验的目标版本构造唯一允许的官方附件地址 `https://github.com/lulu-sk/CodexFlow/releases/download/v<版本>/CodexFlow-v<版本>-win-x64-portable.zip`。浏览器兜底和发布说明也用该仓库的固定 tag 页面。
- 请求官方 GitHub Releases API（10 秒超时），按仓库、tag、精确文件名及完整下载地址匹配附件，取得正整数大小和有效的 `sha256:<64 位十六进制>`。缺少摘要、限流或元数据不匹配时，提示重试或去官方页面手动下载。ZIP 自带的 CRC 和包内自报的版本号无法验证即将执行的程序。
- 直接下载官方附件，允许 GitHub 的 HTTPS 附件重定向。下载完成后对整个文件计算 SHA-256；只把与元数据完全匹配的文件交给解压步骤。

### 5.6 下载（续传、空闲超时、重试）

- 用主进程全局 `fetch`，自动走应用代理设置。
- 已有 `.part` 时带 `Range: bytes=<已下载>-`；服务器回 200（不支持续传）就从头写；回 206 时先核对 `Content-Range` 起点、总长和已保存的附件摘要。附件变化、区间不匹配或回 416 时，先校验已有文件是否完整，否则清除残片，从头下载一次。
- 每收到数据块重置 30 秒空闲计时，超时就中断；连续失败最多自动重试 3 次（续传）。
- 下载前用 `fs.statfs` 做初步空间检查。取得归档展开大小后，按暂存、目标新文件及剩余下载字节复核可用空间，写入中仍要处理 `ENOSPC`。
- 完成后比对大小和 SHA-256，不符报 `corrupt` 并删除该残片，下次从头下载。
- 开始新版本下载前，清掉 `download\` 里其他版本的文件。

### 5.7 解压与就绪

1. 持有写入锁并确认无待恢复任务后，新建空暂存目录。在解压写盘之前核对归档条目，拒绝绝对路径、越界路径、链接和 Windows 重解析点。无法安全识别的条目按解压失败处理。
2. `spawn(%SystemRoot%\System32\tar.exe, ["-xf", "..\\download\\<zip名>"], { cwd: staging })`，超时 5 分钟。写死系统路径，避免 PATH 上的 Git 自带 GNU tar（它不认 zip）。用 `cwd` 加相对路径，避免中文路径作为参数传给 tar。返回码非 0 报 `extract_failed`。
3. 找到包根目录（`staging` 本身或其唯一子目录中含 `CodexFlow.exe` 的那个）。
4. 校验包内应用身份、版本号、更新协议和文件清单。安装前再核对暂存树的实际路径和清单，拒绝多余文件或重解析点。在主进程里用 Electron 的 fs 读 `resources/app.asar/package.json`。
5. 以临时文件改名方式写 `ready.json`，只记录版本、附件摘要和任务标识。恢复或交接时从固定工作区推导路径，用下载时保存于用户数据目录的官方附件摘要复核保留的 ZIP（缺少可信记录时重新向官方查询），从已验包重建或逐文件比对暂存内容，覆盖清单自身；失败就保留旧版。

### 5.8 退出时拉起 helper

所有 profile（实例配置）共用安装目录。以规范化的安装目录为单位，下载、恢复、交接、替换、清理只有一个写入者。正常实例启动也须在这个目录的短时互斥锁下登记存活身份，退出时注销。按 PID 和进程创建时间核对失效登记。遇到正在替换或待恢复的任务，启动入口先处理它，禁止加载正常主进程。

就绪后，重启操作先在锁内检查是否还有其他实例，有则返回 `busy` 并保留当前会话。正常退出时也复查，只由最后一个实例应用。交接时在锁内原子写入带唯一任务号的 job 和“待接管”状态，其他实例不得重新初始化、清理或启动第二个 helper。helper 独占接管同一任务后等待旧进程退出，再进入替换。启动 helper 失败、等待超时且尚未改文件时，保留就绪包并报告原因；不得进入替换。

- “重启完成更新”：`update.restart` 先看活动会话数，界面内确认后带该次展示的会话数再调；随后设 `restartRequested = true`，在主进程中确认状态仍是该就绪任务且活动会话未增加，再通过注入的 `forceQuit()` 把 `quitConfirmed` 置真并 `app.quit()`，避免再弹一次原生确认框。
- “稍后”：什么都不用做，正常退出（包括原有的活动终端确认）走到 `will-quit` 时，若为最后一个实例就应用，`relaunch=false`。
- 系统注销/关机：主窗口 `session-end` 事件里置 `sessionEnding = true`，这次退出不应用，避免替换到一半被系统杀掉。下次正常退出再应用。

### 5.9 helper 模式（`apply.ts`）

1. helper 在加载正常主进程前，以自身 exe 的真实路径确定暂存区和安装目录。验证 job 是该目录下本次已交接的任务，核对协议、目标、来源与目标版本、父进程身份和配置参数。拒绝工作区外的路径、重解析点、非白名单重启参数，以及与本次任务不符的备份。验证通过才建立隔离的 helper 用户数据目录并显示进度窗。
2. 在原生文件系统上处理 `app.asar`（Electron 的 `original-fs`）。按 D4 做完冲突预检，先落盘此次任务的操作清单。每次改动前持久化意图，用同卷改名保存旧文件，写入的新文件先落临时文件再改名，最后放置新 exe。任务日志和备份支持按实际路径、摘要判定一次操作是否已完成。
3. 遇到文件占用先有限重试。失败后按操作清单逆序恢复，只删除此次任务写入的内容。核对旧文件及清单均已恢复、原来不存在的新增文件均已撤销，才写 `rolledBack` 并按需启动旧版。中途退出后重复恢复必须得到同一结果。
4. 回滚失败时记录 `recoveryRequired`、失败文件与备份位置，保留日志、暂存程序和备份，停止自动重启与清理。首次移动文件前就在工作区写好恢复说明和可直接运行的恢复入口（同一份经校验的暂存 helper，按任务日志恢复）。即使断电时安装目录的 exe 已被移走，用户也能从这里重试恢复。恢复完成前阻止下一次更新。
5. 清理使用 `original-fs` 的目录删除 API。检查实际绝对路径、所有权和任务号后，只清理本任务拥有的目录，拒绝链接和重解析点；含空格或命令特殊字符的目录仍作为普通路径处理。

### 5.10 新版本首次启动

1. 主进程区分已就绪、替换中、需恢复和已结束的任务。成功或完整回滚后消费该任务的就绪标记，避免旧版退出时重复应用失败包。结果按任务号交给主窗口，界面确认收到后再标记已读。
2. 新版本主窗口首次成功加载并核对运行版本后，或旧版已验证恢复并启动后，才在安装目录锁内清理对应任务的文件。helper 尚未退出就延后重试；保留后来任务、进行中的下载和所有待恢复备份。


### 5.11 日志

主进程统一用 `perfLogger` 打 `[update]` 前缀，和渲染进程现有的 `[update] checkForUpdate.*` 对齐：附件元数据校验结果、下载开始/续传/重试/完成（字节数、耗时）、校验、解压、job 写入、helper 结果。helper 自己追加写 `.cf-update\apply.log`。

## 6. 界面与交互

原型里可以逐个状态点着看，也能粘贴文案草稿实时预览。

### 6.1 交互原则（按用户直觉）

1. **每一刻只有一个主按钮**，永远是“下一步最自然的动作”：`立即更新` → 下载中没有主按钮 → `重启完成更新` → 出错时 `重试`。
2. **关窗不等于取消**：下载中关掉对话框，下载在后台继续；已就绪时关掉，等于“稍后”，关闭 CodexFlow 时自动完成。真正的“取消下载”只是一个不显眼的文字链接。
3. **不重复打扰**：同一版本只主动弹一次，之后只在顶栏显示胶囊；“跳过此版本”降级为文字链接，避免用户顺手点掉。
4. **说人话，给预期**：显示大小、速度和剩余时间；就绪时明确告诉用户“关闭 CodexFlow 时会自动完成更新”；失败只给一句原因和一个动作。
5. **处处一致**：胶囊、对话框、关于面板读同一份主进程状态，开多个窗口也一致。
6. **不丢工作**：有终端会话时，在对话框里直接说明会结束几个会话，不另弹系统确认框。

### 6.2 节奏

| 时机 | 表现 |
| --- | --- |
| 启动检查发现新版，**第一次**见到这个版本 | 弹更新对话框（沿用现有的启动弹窗排队逻辑，不和其他启动提示抢） |
| 同一版本之后的启动 / 点了“稍后” | 不再弹窗，只在顶栏显示胶囊 |
| 应用长时间开着 | 每 6 小时调一次 `checkForUpdate(currentVersion, { force: false })`（受 24 小时缓存约束，实际约每天一次），只更新胶囊，不弹窗 |
| 点“跳过此版本” | 沿用 `updates.skipVersion`，这个版本不再自动提示；关于面板的手动检查仍可找回被跳过的版本 |
| 关于面板 | 版本号旁显示形态（绿色版/开发环境）；“检查更新”的结果走同一个对话框 |

“第一次见到”用 localStorage 记 `CF_UPDATE_PROMPTED_VERSION`。

### 6.3 顶栏胶囊（放在“设置”按钮左侧）

| 状态 | 样式 | 文案草稿 |
| --- | --- | --- |
| 有新版 | 浅蓝底 + 呼吸的蓝色小圆点 | `v1.0.1 可更新` |
| 下载中 | 14px 环形进度 | `下载中 42%` |
| 校验/解压 | 小转圈 | `正在准备…` |
| 已就绪 | 浅绿底 + 向上箭头 | `重启以更新` |
| 失败 | 浅红底 + 感叹号 | `更新失败` |

高度与“设置”“关于”按钮一致（28px），圆角胶囊，数字用等宽数字（`tabular-nums`），宽度变化加 160ms 过渡，避免进度跳动时顶栏抖动。点胶囊打开对话框，对话框显示当前阶段。

### 6.4 对话框视觉规格

- 尺寸与外观：宽 440px，圆角 18px（`rounded-apple-xl`），阴影 `shadow-apple-xl`，背景 `--cf-surface-solid`，遮罩沿用现有 `DialogContent` 的毛玻璃。颜色全部用 `--cf-*` 变量，亮暗主题自动适配。
- 头部：40px 应用图标 + 标题 `CodexFlow 1.0.1`（17px 半粗）+ 副标题 `当前 0.9.0 · 约 112 MB`；右上角状态徽标（新版本=蓝，已就绪=绿，失败=红）。
- 更新内容：编号用 20px 浅蓝圆形数字，行高 1.6，最多 220px 高，超出滚动，底部 24px 渐隐提示还有内容。
- 底部：左侧放文字链接（`跳过此版本`、`发布说明 ↗`），右侧是次按钮 + 主按钮。
- 进度：不另开窗口，在内容区下方原位展开；6px 圆角进度条，强调色，带一道很淡的流光；下方一行 `36.2 / 112.4 MB · 4.1 MB/s · 约 18 秒`。
- 就绪：内容区顶部出现绿色勾和“新版本已下载并校验完成”，徽标变绿。
- 动效：阶段切换 160ms 淡入并平滑改变高度；按钮按下缩放 0.97，与现有 apple 风格一致。系统开启“减少动态效果”时关闭流光和呼吸动画。

### 6.5 对话框各阶段

| 阶段 | 内容 | 按钮 |
| --- | --- | --- |
| 有新版（支持应用内更新） | 版本号、当前版本、包大小、更新内容 | 主：`立即更新`；次：`稍后`；左侧链接：`跳过此版本`、`发布说明 ↗` |
| 有新版（开发环境/安装版/不支持的平台或目录） | 同上，内容下方灰字说明原因 | 主：`前往下载`（即现有行为）；次：`稍后` |
| 下载中 | 进度条与速度、剩余时间；提示“可以关闭此窗口，下载会在后台继续” | 次：`后台下载`；左侧链接：`取消下载` |
| 校验/解压 | 不定进度条：`正在校验并准备新版本…` | 次：`后台进行` |
| 已就绪 | `新版本已就绪`；“关闭 CodexFlow 时会自动完成更新” | 主：`重启完成更新`；次：`稍后` |
| 已就绪 + 有活动会话，点了重启 | 黄色提示条：`有 3 个终端会话正在运行，重启会结束它们。` | 主：`仍然重启`；次：`稍后` |
| 失败 | 按错误码给一句人话 | 主：`重试`（续传）；次：`用浏览器下载` |

### 6.6 重启过程

1. 点“重启完成更新”后，主窗口关闭。
2. 屏幕中间出现 helper 小窗：应用图标 + `正在更新 CodexFlow 至 v1.0.1…` + 不定进度条，通常几秒。
3. 新版打开，右下角浮出提示卡：绿色勾 + `已更新到 v1.0.1` + `看看更新了什么 ↗`，8 秒后自动收起，鼠标悬停时不收起。链接打开该 tag 的 Release 页面。
4. 只有旧文件已验证恢复时，小窗才显示 `更新未完成，已恢复旧版本`。旧版按用户选择重新打开后，提示卡显示失败原因。
5. 恢复失败时，小窗保持打开，显示失败文件、备份位置和恢复入口。用户可关闭占用文件的程序后重试，或关闭小窗后按工作区内的说明继续恢复。

### 6.7 更新内容的格式与渲染

- `config9.json` 的 `notes` 保持**纯文本**，0.x 客户端原样显示，不会冒出 Markdown 符号。
- 新版只认两条规则：以 `数字. ` 开头的行渲染为编号列表项；其他非空行渲染为段落。不支持其他 Markdown 语法。
- 写法沿用现有更新说明的约定：`1. …\n2. …`，每条一句。

### 6.8 渲染进程代码组织

| 文件 | 职责 |
| --- | --- |
| `web/src/features/update/use-app-update.ts`（新） | 订阅 `host.update`，合并 `checkForUpdate` 结果，提供 `phase/latest/actions` |
| `web/src/features/update/update-dialog.tsx`（新） | 替换 `App.tsx` 里现有的“新版本提示”对话框；接受 `preview` 属性，预览时按钮只切换阶段 |
| `web/src/features/update/update-pill.tsx`（新） | 顶栏胶囊 |
| `web/src/features/update/update-done-toast.tsx`（新） | 更新完成/回滚提示卡 |
| `web/src/features/update/update-preview-bar.tsx`（新） | 文案预览工具条（第 7 节） |
| `web/src/features/update/release-notes.tsx`（新） | 按 6.7 的两条规则渲染更新内容，对话框和预览共用 |
| `web/src/App.tsx`（改） | 启动检查改为“首见弹窗，否则只亮胶囊”；`TopBar` 放胶囊；删掉旧对话框 JSX |
| `web/src/components/about-support.tsx`（小改） | 显示形态 |
| `web/src/locales/{en,zh}/about.json`（改） | 新增文案键，`npm run i18n:check` 通过 |

现有的“已是最新版本”“检查更新失败”两个对话框保留不动。

### 6.9 界面文案草稿（待确认）

| 键（`about:update.*`） | 中文 | English |
| --- | --- | --- |
| `subtitle` | 当前 {current} · 约 {size} | Current {current} · about {size} |
| `installNow` | 立即更新 | Update now |
| `later` | 稍后 | Later |
| `skip` | 跳过此版本 | Skip this version |
| `viewRelease` | 发布说明 | Release notes |
| `downloadingTitle` | 正在下载 v{version} | Downloading v{version} |
| `downloadDetail` | {received} / {total} · {speed}/s · 约 {eta} | {received} / {total} · {speed}/s · about {eta} |
| `downloadHint` | 可以关闭此窗口，下载会在后台继续。 | You can close this window. The download continues in the background. |
| `background` | 后台下载 | Download in background |
| `cancelDownload` | 取消下载 | Cancel download |
| `verifying` | 正在校验并准备新版本… | Verifying and preparing the new version… |
| `readyTitle` | 新版本已就绪 | Update ready |
| `readyHint` | 已下载并校验完成。关闭 CodexFlow 时会自动完成更新。 | Downloaded and verified. It will be applied when you close CodexFlow. |
| `restartNow` | 重启完成更新 | Restart to update |
| `sessionsWarning` | 有 {count} 个终端会话正在运行，重启会结束它们。 | {count} terminal sessions are running and will be closed. |
| `restartAnyway` | 仍然重启 | Restart anyway |
| `retry` | 重试 | Retry |
| `browserDownload` | 用浏览器下载 | Download in browser |
| `error.network` | 下载中断了，请检查网络或代理设置后重试。 | The download was interrupted. Check your network or proxy and retry. |
| `error.not_found` | 没有找到这个版本的安装包，可能还在发布中。 | The package for this version was not found. It may still be publishing. |
| `error.corrupt` | 下载的文件不完整，请重试。 | The downloaded file is incomplete. Please retry. |
| `error.extract_failed` | 解压失败，请重试或用浏览器下载。 | Extraction failed. Retry or download in your browser. |
| `error.not_writable` | 程序所在文件夹没有写入权限，无法自动更新。 | The app folder is not writable, so it cannot update itself. |
| `error.disk_full` | 磁盘空间不足，请释放空间后重试。 | Free up disk space and retry. |
| `error.busy` | 有文件被占用。请关闭其他 CodexFlow 窗口后重试。 | Some files are in use. Close other CodexFlow windows and retry. |
| `unsupported.dev` | 开发环境不支持应用内更新。 | In-app update is not available in development. |
| `pill.available` | v{version} 可更新 | v{version} available |
| `pill.downloading` | 下载中 {percent}% | Downloading {percent}% |
| `pill.preparing` | 正在准备… | Preparing… |
| `pill.ready` | 重启以更新 | Restart to update |
| `pill.error` | 更新失败 | Update failed |
| `done` | 已更新到 v{version} | Updated to v{version} |
| `doneLink` | 看看更新了什么 | See what's new |
| `rolledBack` | 更新未完成，已恢复到 v{version}：{reason} | Update not completed. Restored v{version}: {reason} |
| `helper.applying` | 正在更新 CodexFlow 至 v{version}… | Updating CodexFlow to v{version}… |
| `helper.rolledBack` | 更新未完成，已恢复旧版本 | Update not completed. Previous version restored |

现有的 `download`（前往下载）沿用；`later`、`skip` 的措辞按上表调整。helper 小窗的两句放在 `apply.ts` 内置的中英两份里，不依赖 i18n 系统。

## 7. 更新文案本地预览（发版时看效果）

目标：发版流程写好 ConfigStore 的 `latest` 草稿后，**不推送、不发版**，就能在本机用真实组件看到用户将看到的样子；改一个字，界面立刻刷新。

### 7.1 用法

1. 草稿文件：`dist/release-vX.Y.Z/config9-latest.json`，内容就是将要写进 `config9.json` 的 `latest` 对象。`dist/` 已被忽略，不会误提交。

   ```json
   {
     "version": "1.0.0",
     "notes": "1. 支持应用内更新：一键下载，关闭时自动完成\n2. …",
     "notesLocales": { "zh": "1. 支持应用内更新：一键下载，关闭时自动完成\n2. …", "en": "1. In-app updates: one click to download, applied when you quit\n2. …" },
     "url": "https://github.com/lulu-sk/CodexFlow/releases/latest"
   }
   ```

2. 启动预览（开发环境和打好的试用包都支持，只认这一个环境变量）：

   ```bash
   # 开发环境（Git Bash）
   CODEXFLOW_UPDATE_PREVIEW=dist/release-v1.0.0/config9-latest.json npm run dev
   # 试用包（PowerShell）
   $env:CODEXFLOW_UPDATE_PREVIEW="dist\release-v1.0.0\config9-latest.json"; .\dist\win-unpacked\CodexFlow.exe
   ```

3. 应用启动后直接打开更新对话框，顶部浮着预览工具条。改草稿文件并保存，对话框、胶囊、提示卡在 0.3 秒内刷新。

### 7.2 预览工具条

```text
┌ 文案预览 · config9-latest.json ─────────────────────────────────────────────────┐
│ 语言 [中文|English]  主题 [亮|暗]  样式 [1.0 新版|0.x 旧版]                      │
│ 阶段 [发现新版][下载中][已就绪][会话警告][更新完成][失败]          5 条 · 最长 38 字  ✕ │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- 语言、主题只作用于预览，不改应用设置。
- “0.x 旧版”样式用于 1.0 这一次发版：届时所有用户都还在 0.x，看到的是旧对话框（纯文本、420px 宽）。预览里保留一份旧对话框的只读渲染，1.x 普及后可删。
- 右侧显示条目数和最长一条的字数，方便控制篇幅。
- 草稿 JSON 写错时，工具条变红并显示解析错误和行号，对话框保留上一次的正确内容。
- 预览模式下对话框里的按钮只切换阶段：不下载、不重启、不写“跳过此版本”，也不触发真实的更新检查。

### 7.3 实现

| 位置 | 内容 | 规模 |
| --- | --- | --- |
| 主进程 `updater.ts` | 启动时读 `CODEXFLOW_UPDATE_PREVIEW`，按工作目录解析路径；监听父目录里的目标文件名，200ms 去抖后按路径重读 UTF-8（兼容 BOM），支持编辑器用改名替换文件；校验 `version` 形态和 `notes` 类型和每个 `notesLocales` 值的字符串类型，整份验证通过后才替换上次有效草稿；通过 `update:preview` 事件推送 `{ latest }` 或 `{ error }`；`update.getState` 带上 `preview` 字段，渲染进程晚于事件加载时也能拿到 | 约 40 行 |
| 渲染进程 | 收到 `preview` 时打开 `UpdateDialog preview`，挂 `UpdatePreviewBar`；“0.x 旧版”样式是把现有旧对话框 JSX 挪成只读组件 | 约 120 行 |
| 安全 | 只读一个本地文件，内容按纯文本渲染，不执行任何更新动作；在获取现有单实例锁前分配独立临时用户数据目录，避免命中已运行实例；主进程同时禁用更新 IPC 写操作和退出交接，预览不接触真实就绪任务 | – |

### 7.4 和发版流程的配合

1. 按选中的条目生成 `dist/release-vX.Y.Z/config9-latest.json`。
2. 用 7.1 的命令启动预览（草稿在打附件后生成，此时可再次打开试用包），在应用里查看效果。
3. 维护者调整草稿 → 界面自动刷新，直到定稿。
4. 定稿后把这个 `latest` 对象原样写进 ConfigStore 的 `config9.json`，后续校验、推送、刷新 jsDelivr 不变。

Release 正文是 Markdown，显示在 GitHub 页面上，不在应用里；它继续用草稿 Release 页面预览（现有流程已经是先建草稿、检查后再发布）。

## 8. 发版流程的影响

绿色版继续发布现有附件。将清单生成与入口检查接入现有打包步骤，并在发版文档写明以下约束：

1. 附件名必须保持 `CodexFlow-vX.Y.Z-win-x64-portable.zip`，tag 必须是 `vX.Y.Z`，否则应用内更新会报 `not_found`。
2. 打包时在绿色版目录生成受管文件清单，随现有 zip 发布。打包检查从实际 `package.json.main` 定位入口，并验证正常主进程、helper 模块、协议标记、清单及包内文件匹配；现有 7-Zip 列表检查仅确认 exe 和 asar 存在。
3. Release 必须先正式发布（草稿的下载地址不公开），再推 ConfigStore（现有顺序已满足）。
4. 1.0 的 Release 文案和 ConfigStore 说明里提一句“从 1.0 起支持应用内更新，0.x 需要手动下载这一次”。具体措辞发版时再定。

## 9. 提升 Release 下载量的设计点

| 手段 | 说明 |
| --- | --- |
| 一键直接下载附件 | 用户点击后直接请求官方附件；用附件下载量看趋势，安装成功与否须单独验证 |
| 下载不阻塞工作 | 后台下载 + 关闭时自动完成，把“现在不方便”的用户也留住 |
| 胶囊常驻 | 点了“稍后”仍然看得见，随时一点就更新 |
| 运行中定期检查 | 长期不关应用的用户也能看到新版 |
| 发布说明链接指向具体 tag | 对话框和更新完成提示都链到该版本的 Release 页面，带来页面访问和 Star |
| 失败兜底也走 Release | “用浏览器下载”打开的是该 tag 的 Release 页面，浏览器下载同样计数 |
| README 徽章（可选） | 例如 `img.shields.io/github/downloads/lulu-sk/CodexFlow/total`，属于文案改动，另行确认 |

查看各附件计数：

```bash
gh api repos/lulu-sk/CodexFlow/releases --jq '.[] | {tag: .tag_name, assets: [.assets[] | {name, download_count}]}'
```

## 10. 安装包（NSIS）评估

| 可能的副作用 | 结论 | 处理 |
| --- | --- | --- |
| 开始菜单出现两个 CodexFlow | **会**：NSIS 建 `Programs\CodexFlow.lnk`，应用自己又建 `Programs\CodexFlow\CodexFlow.lnk` | 安装版跳过 `ensureWindowsUserShortcut`（AUMID 都是 `com.codexflow.app`，通知不受影响）。并验收从已有绿色版迁移时遗留的快捷方式 |
| SmartScreen “未知发布者” | 与绿色版一样（浏览器下载的 zip 解压后同样带网络标记）；实际提示取决于签名、信誉及系统策略，需用公开附件验证 | 无 |
| 需要管理员权限 | 默认 oneClick + perUser，装到 `%LOCALAPPDATA%\Programs`，不弹 UAC | 显式写明 `oneClick: true, perMachine: false` |
| 卸载删数据 | 默认不删（`deleteAppDataOnUninstall: false`） | 显式写明 |
| 绿色版和安装版混用 | 共用 `%APPDATA%\CodexFlow` 和单实例锁：数据连续，同 profile 只能开一个 | 可接受，正好方便从绿色版迁移 |
| 发版工作量 | 多一个附件，多跑一次 `electron-builder --win nsis` | 附件名建议改为 `CodexFlow-v${version}-win-x64-setup.${ext}`，和绿色版对齐 |

安装版的应用内更新：同一套下载、校验流程，附件换成 setup.exe；安装版另行验证签名、NSIS 静默参数和重启策略；只有“重启完成更新”才应重新打开应用，“稍后”后正常退出应保持关闭。

**建议**：1.0 只发绿色版并上线应用内更新，跑通一两个版本后，在 1.1 加安装包。架构从第一天就按形态区分，不需要返工。

## 11. 兼容性

- `config9.json` 不改结构；0.x 客户端对未知字段本来就忽略。
- 0.x 用户第一次仍需手动下载 1.0，之后都走应用内更新。
- 1.0 起将 helper 参数、任务和恢复记录格式、受管文件清单和协议标记作为跨版本契约，在打包检查和两个版本间的升级验收中验证。
- 自动更新只接受高于当前版本的目标。回滚按该次更新的操作记录恢复原版本。

## 12. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 国内直连 GitHub 慢或失败 | 走应用代理设置；续传 + 自动重试；最终兜底“用浏览器下载” |
| GitHub API 限流 | 停止自动安装，提供重试和官方发布页手动下载 |
| 安装目录不可写 | 下载前探测，退回“前往下载” |
| 其他实例或杀毒软件占用文件 | 其他实例运行时保留就绪包；文件占用限时重试 15 秒，之后按 5.9 恢复并核验 |
| 复制到一半断电 | 备份可能只包含已移走的部分。由暂存恢复入口按任务日志还原，恢复完成前保留所有材料 |
| Electron asar 补丁误把 `.asar` 当目录 | 复制、摘要核对和清理用 Electron 的 `original-fs` 处理归档文件本身 |
| 新版本本身起不来 | 与手动下载同样的风险；发版流程里已有发布前试包步骤 |
| Release 还是草稿或附件改了名 | 下载 404 → `not_found`，兜底浏览器下载；发版文档写明约束 |

## 13. 测试与验收

### 13.1 单元测试（`npm run test`，用临时目录，不写任何本机路径）

1. `resolveAsset`：官方元数据完整才能下载；限流、摘要缺失、仓库或 tag 不符时只能重试或去官方发布页。
2. 下载：用 `node:http` 在 127.0.0.1 起服务（URL 由参数注入，仓库前缀校验放在 IPC 层），覆盖正确和错误的 206 区间、200 重下、416 残片恢复、大小或 SHA-256 不符、空闲超时。
3. `swapInstallDir`：成功；改名或复制中断后可重复恢复；恢复再失败保留备份；旧版独有文件被移除，`resources` 内用户文件保留，同名冲突在写入前停止；`CodexFlow.exe` 最后放置。
4. `entry.ts` 契约：有效 helper 任务只加载 `apply`；越界路径、链接、错版本和无更新协议的包均拒绝，不能执行或清理其中的文件。
5. 主窗口确认前重开仍能看到结果，确认后不再弹；忽略过期版本的就绪记录。未完成恢复的任务独立检查，不能被清理。

### 13.2 端到端验收（打包后手动跑一遍，发 1.0 之前做）

1. 打两个带 v1 更新协议的隔离试用包 A 和 B，B 版本高于 A。只在测试构建中注入本地附件服务器及其元数据，覆盖检测、下载、校验、解压、交接和 B 首次启动。正式包不接受用环境变量替换附件或摘要。
2. 用 A 下载 B，中断后恢复网络，确认续传及摘要校验。分别点“重启完成更新”和“稍后并退出”，核对原目录、配置、快捷方式及 B 是否按选择重启。用只读目录确认能转手动下载。
3. 真实 GitHub 路径单独验证：用已公开的附件核对代理、大小、摘要和下载来源。线上若只有 0.x，确认在协议检查处停止。公开出现支持 v1 的后续版本后，再验证正式包之间的完整在线升级。
4. 两个 profile 同目录同时下载、退出或重新打开，只允许一个写入者。另一个实例有会话时拒绝重启，保留现有工作；最后一个实例退出后才能应用。
5. 模拟 DLL 被占用、复制中断、恢复再次失败，以及备份中途结束 helper。在 exe 已移走的情况下从独立恢复入口重试，验证旧版、嵌套用户文件和清单完整，下一次退出不会再次应用失败包。
6. 文案预览：日常实例运行时打开预览，来回切换双语和新旧样式；用覆盖保存、改名保存和错误的翻译类型连续修改草稿。最后有效内容仍可见，修正后恢复刷新。预览中点按钮和退出都不得触发真实下载、替换或跳过版本。

## 14. 实施顺序与工作量

| 步骤 | 内容 | 估算 |
| --- | --- | --- |
| 1 | `entry.ts` + `package.json` main + `apply.ts`（`swapInstallDir` 及单测） | 0.5 天 |
| 2 | `updater.ts`：定位、下载、校验、解压、就绪及单测 | 1 天 |
| 3 | IPC、preload、`host.d.ts`；`main.ts` 接入 `will-quit` / `session-end` / `forceQuit` | 0.5 天 |
| 4 | 渲染进程：hook、对话框、胶囊、提示卡、启动节奏、关于面板、i18n | 1 天 |
| 5 | 文案预览模式：主进程读取与监听、预览工具条、旧版样式只读组件 | 0.5 天 |
| 6 | 端到端验收（13.2）+ 发版文档约束与预览步骤 | 0.5 天 |

合计原粗估为 4 天，未包含安装目录互斥、文件清单和中断恢复；完成两个试用包的替换与恢复验证后再估工期。

## 15. 明确不做

- 增量/差分更新：用户点击后下载完整官方 zip。
- 后台静默预下载、强制更新（`minSupported`）、多更新通道（beta）。
- 第三方下载镜像。
- 新版启动失败后的自动回滚（只保留备份，手动可恢复）。
- macOS / Linux 应用内更新：继续“前往下载”。
