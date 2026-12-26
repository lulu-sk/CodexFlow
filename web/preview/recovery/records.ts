// SPDX-License-Identifier: Apache-2.0
import { createSavedInput, loadSavedInputs } from "@/lib/renderer-draft-recovery";
import { expire, records, save, storeCopy } from "@/features/send-recovery/records";

const samples = [
  "帮我检查发送按钮和快捷键是否走同一条逻辑。",
  "请对照设计文档检查应用图标，确认在深色模式下也能看清。",
  "输入框里有新内容时，找回的原文追加在末尾，分行显示。",
  "梳理搜索为空时的提示，写得简单一点。",
  "帮我把项目侧栏改成可以记住上次的宽度。",
  "列出这次改动需要验证的键盘操作。",
  "查看历史面板在小窗口下的表现，先给出建议。",
];
let source: { projectId: string; projectPath: string };

/** 提供与真实输入框相同的草稿结构，附件只用预览项目的引用。 */
export function example(draft: string, attachment = false) {
  return createSavedInput({ ...source, draft, tabName: "示例项目", chips: attachment ? [
    { winPath: "docs\\layout.md", fileName: "layout.md", chipKind: "file" },
    { winPath: "docs\\icon-64.png", fileName: "icon-64.png", chipKind: "image" },
  ] : [] });
}

/** 仅补充示例，不覆盖草稿、不挤掉用户创建的记录。 */
export function seed() {
  const own = records.items.filter(item => !item.id.startsWith("sample-"));
  const { limits } = records;
  const rows = samples.map((draft, index) => ({ ...example(draft, index === 1), id: "sample-" + index,
    savedAt: Date.now() - [0.1, 1, 3, 12, 26, 43, 65][index] * 3600000 }));
  const manual = "暂存一份设计笔记，等确认后再发。\n保留原有输入框和终端布局，提示尽量简短。";
  if (!loadSavedInputs().some(item => item.draft === manual)) storeCopy(example(manual));
  save([...own, ...rows.slice(0, limits.count - own.length)], limits);
}

/** 首次打开才放入示例，刷新页面保留已改的设置及操作结果。 */
export function prepare(project: { id: string; winPath: string }) {
  source = { projectId: project.id, projectPath: project.winPath };
  expire();
  if (!localStorage.getItem("codexflow.preview.recent.v1")) seed();
}
