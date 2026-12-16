# Git 操作安全与上游对照（2026-11-16）

下次对照 `JetBrains/intellij-community` 时，从 `36dd5f72226c464335d7c4e7427efe2ec074af18` 开始。下表按操作列出需要保留的安全检查。

## 避免覆盖未保存的工作

| 检查项 | 应保留的行为 | 代码和测试 | 上游依据 |
| --- | --- | --- | --- |
| 推送 | 只接受当前预览。确认后换地址、本地新增提交或远端推进，不能把旧确认用于新目标。保护分支拒绝强推，租约过期后重新获取并确认 | [推送服务](../electron/git/featureService.ts) · [改地址](../electron/git/featureService.push.test.ts#L276) · [旧租约](../electron/git/featureService.push.test.ts#L817) | [9ae196806526](https://github.com/JetBrains/intellij-community/commit/9ae196806526) |
| 变基 | 启动时复核分支、提交和原生指令。即使同一提交，换分支也要拒绝旧计划。更新关联分支或保留合并历史时交由 Git 原生编辑器处理，定点编辑关闭自动压缩 | [执行计划](../electron/git/featureService.ts#L9735) · [旧计划测试](../electron/git/featureService.interactive-rebase.test.ts#L260) | [关联分支](https://github.com/JetBrains/intellij-community/blob/7ec36ef88397e8b4f8a0f3c3c87f4623675360ea/plugins/git4idea/backend/src/rebase/log/GitInteractiveRebaseEntriesProvider.kt) · [728f0e439619](https://github.com/JetBrains/intellij-community/commit/728f0e439619) · [原生清单](https://github.com/JetBrains/intellij-community/blob/36dd5f72226c464335d7c4e7427efe2ec074af18/plugins/git4idea/backend/src/rebase/interactive/GitInteractiveRebaseUsingLog.kt#L167) · [上游变基计划](https://github.com/JetBrains/intellij-community/blob/36dd5f72226c464335d7c4e7427efe2ec074af18/plugins/git4idea/backend/src/rebase/log/GitInteractiveRebaseEntriesProvider.kt) |
| 冲突 | 丢弃未保存编辑前确认。手工保存和整侧选择都要核对两侧、暂存区、当前操作和工作文件。路径有歧义时拒写，选删除侧时记录删除。写入成功但暂存失败时允许重试 | [冲突编辑器](../web/src/features/git/commit-panel/conflict-merge-dialog.tsx) · [批量选边](../electron/git/commitPanel/conflictMerge.ts) · [外部改动与重试](../electron/git/commitPanel.test.ts#L1399-L1481) | [6d671555f48c](https://github.com/JetBrains/intellij-community/commit/6d671555f48c) · [36f365c052f9](https://github.com/JetBrains/intellij-community/commit/36f365c052f9) |
| 更新和重置 | 普通合并与变基使用完整的远端跟踪引用。本地领先也能显式重置，执行前核对仓库、分支、提交和上游，保护同名的忽略文件。比较失败要报错 | [更新编排](../electron/git/update/orchestrator.ts) · [重置执行](../electron/git/update/updaters/reset.ts) · [更新测试](../electron/git/update/update-flow.test.ts) | [1825a5b32e72](https://github.com/JetBrains/intellij-community/commit/1825a5b32e72) · [重置条件](https://github.com/JetBrains/intellij-community/blob/36dd5f72226c464335d7c4e7427efe2ec074af18/plugins/git4idea/backend/src/update/GitResetUpdater.kt#L36) |
| 工作树 | 优先选有效工作树。从发起仓库抓取到专用引用，在目标目录只快进到本次抓到的提交。普通和强制移除都要防重复、复核工作树身份 | [工作树列表](../electron/git/worktreeList.ts) · [目标工作树快进](../electron/git/featureService.ts) · [删除校验](../electron/git/worktreeOps.ts) · [测试](../electron/git/worktreeRemove.test.ts) | [c2b6a57ddd3d](https://github.com/JetBrains/intellij-community/commit/c2b6a57ddd3d) · [20fc2b5a0c26](https://github.com/JetBrains/intellij-community/commit/20fc2b5a0c26) · [9b3c93d45702](https://github.com/JetBrains/intellij-community/commit/9b3c93d45702) · [分支操作](https://github.com/JetBrains/intellij-community/blob/36dd5f72226c464335d7c4e7427efe2ec074af18/plugins/git4idea/backend/src/ui/branch/GitBranchActionsUtil.kt#L163) |
| 提交与草稿 | 按实际暂存区防止重复提交。切换前按变更列表保存草稿，失败时保留并重试。提交成功后，只有仓库、列表和原输入都没变才清空。只显示确实可跳过的验证钩子 | [提交防重](../electron/git/featureService.ts) · [草稿保存](../web/src/features/git/git-workbench.tsx) · [钩子检测](../electron/git/commitPanel/preferences.ts) · [切换和重试](../web/src/features/git/git-workbench.loading.test.tsx) | [7ea363442d69](https://github.com/JetBrains/intellij-community/commit/7ea363442d69) · [0f00071a1b8f](https://github.com/JetBrains/intellij-community/commit/0f00071a1b8f) · [e287c8611fda](https://github.com/JetBrains/intellij-community/commit/e287c8611fda) · [3ae132886ad8](https://github.com/JetBrains/intellij-community/commit/3ae132886ad8) |
| 文件名与删除 | 保留文件名空格，方括号按字面处理，批量操作不影响未选文件。删除前检查整批目标的父目录，不能穿过目录链接。直接选中链接时只移除链接 | [状态和路径](../electron/git/featureService.ts) · [提交选区](../web/src/features/git/commit-panel/selection-model.ts) · [删除测试](../electron/git/featureService.stage-actions.test.ts#L212) | [批量字面路径](https://github.com/JetBrains/intellij-community/commit/ba5c1d26d79d) · [Git 2.29 获取参数](https://github.com/git/git/blob/v2.29.0/Documentation/RelNotes/2.29.0.txt#L47) · [Git 2.30 修订参数](https://github.com/git/git/blob/v2.30.0/Documentation/RelNotes/2.30.0.txt#L74) |
| 提交号与批量路径 | 按仓库格式判断提交号长度。SHA-256 仓库固定提交推送要求完整 64 位，拒绝 40 位前缀。大批路径要验证分批传参 | [日志与批量动作](../electron/git/featureService.ts) · [搁置预览](../electron/git/shelf/diffPreview.ts) · [部分提交](../electron/git/commitPanel/partialCommit.ts) · [推送测试](../electron/git/featureService.push.test.ts#L128) | [be868014cf87](https://github.com/JetBrains/intellij-community/commit/be868014cf87) |
| 认证与版本兼容 | 静默认证时保留支持的自定义 SSH 连接参数。版本探测可重试。旧版 Git 使用兼容的修订校验，按版本提示定向获取的限制 | [Git 执行器](../electron/git/exec.ts) · [能力检测和错误提示](../electron/git/featureService.ts) | [2b1177425ed2](https://github.com/JetBrains/intellij-community/commit/2b1177425ed2) · [354edab2e774](https://github.com/JetBrains/intellij-community/commit/354edab2e774) · [45b15fcf89c1](https://github.com/JetBrains/intellij-community/commit/45b15fcf89c1) · [认证管理](https://github.com/JetBrains/intellij-community/blob/36dd5f72226c464335d7c4e7427efe2ec074af18/plugins/git4idea/backend/src/commands/GitHandlerAuthenticationManager.java#L181) |

## 复查时容易漏掉的情况

- **推送目标变了**　用两个含相同提交的远端仓库，预览后再改推送地址。检查 `getPushPreviewAsync` 和 `executePushAsync` 是否固定已确认的地址，同时保留钩子收到的远端名。旧版 Git 无法固定地址时只能在启动前复核，之后其他进程仍可能改写配置。 固定提交已分叉时不提供无效的合并或变基，定向获取不能改写原有获取记录。
- **冲突窗口过期了**　打开冲突窗口后，在外部编辑或暂存文件。旧窗口不能覆盖新结果。批量操作可沿用此前验证过的 204 个带方括号的长路径，再加入两个仅空格不同的文件。
- **提交期间输入了新草稿**　在等待提交结果时切换列表或继续输入。核对 `clearSubmittedCommitDraftAsync` 和 `flushPendingChangeListDraftAsync`，旧回调不能清空新草稿，清空操作和新输入要按顺序写入。

## 哪些上游改动可以跳过

- [688728416ae8](https://github.com/JetBrains/intellij-community/commit/688728416ae8) 处理仓库缓存刷新顺序。这里[直接读取 Git 引用](../electron/git/featureService.stage-actions.test.ts#L312)，可用外部切换分支验证。
- [97ff019e3d80](https://github.com/JetBrains/intellij-community/commit/97ff019e3d80) 涉及的文件复制和后置脚本已有[工作树初始化配置](../electron/git/worktreePostSetup.ts)。保留项目树的删除流程和 Git 面板的自删保护。
- [3e1b6c548e1d](https://github.com/JetBrains/intellij-community/commit/3e1b6c548e1d) 处理多个分支指向同一提交时的名称歧义。本地[冲突选边](../electron/git/commitPanel/conflictMerge.ts)直接按暂存区阶段识别两侧。

## 对照范围

首轮对照范围为 `e6e08b809fb802285f81bbadeb073be89564ccfd..7ec36ef88397e8b4f8a0f3c3c87f4623675360ea`。后续复查的起点见页首。

- 插件目录包括 `plugins/git4idea`、`plugins/git-modal-commit`。
- `platform/` 下包括 `vcs-api`、`vcs-impl`、`vcs-tests`、`dvcs-api`、`dvcs-impl`、`vcs-log`、`diff-api`、`diff-impl`。
- 范围不含 GitHub/GitLab 评审插件、其他版本控制系统、Local History（本地历史）和终端插件。
