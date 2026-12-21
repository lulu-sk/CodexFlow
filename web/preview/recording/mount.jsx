// SPDX-License-Identifier: Apache-2.0
import React from "react";
import { createRoot } from "react-dom/client";
import { RecordingDemo } from "./recorder";
import "./style.css";

// 使用预览页的终端渲染器，所有输出均为示例文本。
export const terminal = [
  "", "  \x1b[1mCodex\x1b[0m  \x1b[90m/  sample-app    ·    main\x1b[0m", "",
  "  \x1b[1m›  给项目列表加个搜索框，支持按名称和路径筛选。\x1b[0m", "",
  "  \x1b[36m•\x1b[0m  已找到项目列表和现有的搜索组件。会保留当前选中项，清空搜索时恢复完整列表。", "",
  "  \x1b[90m   查看  src/components/ProjectList.tsx\x1b[0m",
  "  \x1b[90m   查看  src/components/SearchInput.tsx\x1b[0m", "",
  "  \x1b[32m✓\x1b[0m  已修改 \x1b[1msrc/components/ProjectList.tsx\x1b[0m   \x1b[32m+12\x1b[0m \x1b[31m-2\x1b[0m", "",
  "     \x1b[90m38 │\x1b[0m  \x1b[35mconst\x1b[0m query = search.trim().toLowerCase();",
  "     \x1b[90m39 │\x1b[0m  \x1b[35mconst\x1b[0m visible = projects.filter(project =>",
  "     \x1b[90m40 │\x1b[0m    [project.name, project.path].some(text => text.toLowerCase().includes(query))",
  "     \x1b[90m41 │\x1b[0m  );", "",
  "  \x1b[32m✓\x1b[0m  已运行 \x1b[36mnpm test -- ProjectList\x1b[0m", "",
  "     \x1b[32mPASS\x1b[0m   src/components/ProjectList.test.tsx  \x1b[90m(6 tests)\x1b[0m",
  "     \x1b[90mTests\x1b[0m  \x1b[32m6 passed\x1b[0m   \x1b[90m·  184 ms\x1b[0m", "",
  "  \x1b[36m•\x1b[0m  搜索框已加到项目列表上方。输入关键词即可筛选，按 Esc 清空。", "",
  "  ›  \x1b[90m继续输入消息\x1b[0m"
].join("\r\n");

/** 从主界面的截图按钮进入同一份选区。 */
export function selectArea() {
  window.dispatchEvent(new Event("preview-select-area"));
}

/** 等预览页选中示例项目后，打开一个模拟终端。 */
export function mount(variant) {
  document.title = "CodexFlow · 录屏交互预览";
  const app = document.getElementById("root");
  const host = document.createElement("div");
  document.body.append(host);
  let opened = false;
  /** 只在主界面初始化时观察一次，后续操作交还给用户。 */
  function ready() {
    const button = app.querySelector('[data-capture-group="tabs"] button[aria-label="新建代理"]');
    if (button && !opened && !app.querySelector('[data-capture-group="terminal"]')) {
      opened = true;
      button.click();
    }
    if (!app.querySelector('[data-capture-group="terminal"]')) return;
    observer.disconnect();
    requestAnimationFrame(() => createRoot(host).render(<RecordingDemo initial={variant} />));
  }
  const observer = new MutationObserver(ready);
  observer.observe(app, { childList: true, subtree: true });
  ready();
}
