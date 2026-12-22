// SPDX-License-Identifier: Apache-2.0
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import i18n from "i18next";
import ICU from "i18next-icu";
import terminal from "@/locales/zh/terminal.json";
import PathChipsInput from "@/components/ui/path-chips-input";
import { setActiveFileIndexRoot } from "@/lib/atSearch";

const state = { submissions: [] };
/** 命令仅记录到测试端，不投递给实际终端。 */
function Editor({ root }) {
  const [draft, setDraft] = useState("");
  const [chips, setChips] = useState([]);
  const [provider, setProvider] = useState("codex");
  Object.assign(state, { draft, chips, setDraft, setChips, provider, setProvider });
  return <PathChipsInput draft={draft} onDraftChange={setDraft} chips={chips} onChipsChange={setChips}
    multiline stableLayout winRoot={root} providerId={provider} readPlan={() => "normal"}
    submitShortcut="enter" onSubmitShortcut={() => state.submissions.push(draft)}
    onSessionCommand={async command => { state.command = command; return true; }} />;
}

/** 走浏览器原生输入事件和选区，触发受控组件的编辑流程。 */
function type(editor, value) {
  editor.focus();
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "value").set.call(editor, value);
  editor.setSelectionRange(value.length, value.length);
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
}

/** 等待下一次渲染，限制单次等待时间。 */
async function wait(check, timeout = 1200) {
  const start = performance.now();
  while (!check() && performance.now() - start < timeout) await new Promise(resolve => setTimeout(resolve, 5));
  return check();
}

/** 重复执行五个入口的检索、选择、提交与清理。 */
window.verify = async root => {
  await i18n.use(ICU).use(initReactI18next).init({ lng: "zh", resources: { zh: { terminal } } });
  await setActiveFileIndexRoot(root);
  createRoot(document.querySelector("#root")).render(<Editor root={root} />);
  const editor = await wait(() => document.querySelector("textarea"));
  const failures = new Set(), timings = {};
  const cases = [
    ["$SU", "超级工作", () => state.draft === "$super-work "],
    ["$SW", "超级工作", () => state.draft === "$super-work "],
    ["/stat", "/status", () => state.command === "/status"],
    ["/查状", "/status", () => state.command === "/status"],
    ["@SearchOptions", "SearchOptions.ts", () => state.chips[0]?.fileName === "SearchOptions.ts"],
    ["@src/Entry", "AppEntry.ts", () => state.chips[0]?.fileName === "AppEntry.ts"],
    ["@src/Main.ts", "Main.ts", () => state.chips[0]?.fileName === "Main.ts"],
    ["@Release Report", "Release Result Report.md", () => state.chips[0]?.fileName === "Release Result Report.md"],
    ["@SO", "SearchOptions.ts", () => state.chips[0]?.fileName === "SearchOptions.ts"],
    ["@Build Report", "Build Report.md", () => state.chips[0]?.fileName === "Build Report.md"],
    ["@Quartz", "Quartz Garden", () => state.chips[0]?.reference?.title === "Quartz Garden"],
    ["@QG", "Quartz Garden", () => state.chips[0]?.reference?.title === "Quartz Garden"],
    ["@src/QP", "QuickPanel.tsx", () => state.chips[0]?.winPath.endsWith("src\\QuickPanel.tsx")],
    ["@/QP", "Quick Panels", () => state.chips[0]?.isDir && state.chips[0]?.fileName === "Quick Panels"],
    ["Quick", "Quick Dashboard", () => state.draft.includes("SmartViewer")],
    ["QD", "Quick Dashboard", () => state.draft.includes("SmartViewer")],
    ["SV", "Quick Dashboard", () => state.draft.includes("SmartViewer")],
  ];
  for (let round = 0; round < 6; round++) for (const [query, expected, committed] of cases) {
    if (failures.has(query)) continue;
    state.command = "";
    let target = editor;
    if (!"$/@".includes(query[0])) {
      document.querySelector('[aria-label="添加内容"]').click();
      (await wait(() => document.querySelector('[title="附加一个应用"]'))).click();
      target = await wait(() => document.querySelector('[role="dialog"] input'));
    }
    const start = performance.now();
    type(target, query);
    const ok = await wait(() => document.querySelector('[role="option"]')?.textContent.includes(expected));
    if (ok) {
      (timings[query] ||= []).push(Math.round(performance.now() - start));
      await new Promise(resolve => setTimeout(resolve, 20));
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      if (!await wait(committed)) {
        console.warn(query, state.draft, state.command, state.chips[0]?.fileName);
        failures.add(query + " 插入失败");
      }
    } else {
      console.warn(query, editor.value, document.querySelector('[role="dialog"]')?.textContent.slice(0, 80));
      failures.add(query);
    }
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    type(editor, "");
    state.setChips([]);
    if (!await wait(() => !state.draft && !state.chips.length && !document.querySelector('[role="dialog"]')))
      throw Error("清理失败 " + query + state.draft);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  // 旧请求在主进程等到最终项目已经选中，再把过期的文件结果交还给界面。
  const selected = () => document.querySelector('[role="option"][aria-selected="true"]')?.textContent.includes("Quartz Garden");
  window.projectSelected = () => wait(() => state.draft === "@QG" && selected());
  for (let round = 0; round < 20; round++) {
    type(editor, "@helper");
    await new Promise(resolve => setTimeout(resolve, 145));
    for (let i = 0; i < 50; i++) {
      type(editor, ["@sh", "@src/QP", "@SO", "@Build Report", "@QG"][i % 5]);
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    if (!await wait(selected)) failures.add("连续输入未选中项目");
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!selected() || state.draft !== "@QG" || state.command || state.chips.length) failures.add("旧结果覆盖或误提交");
  }
  // 第一次回车只补全，第二次回车才提交整份草稿。Gemini 不允许覆盖已有命令。
  const skills = [];
  for (const [provider, input, expected] of [
    ["claude", "123 /sup", "123 /super-work "],
    ["codex", "123 $ski", "123 $skill-demo "],
    ["codex", "1223 $", "1223 $skill-demo "],
    ["codex", "$sample-review $sup", "$sample-review $super-work "],
    ["claude", "/sample-review /sup", "/sample-review /super-work "],
    ["antigravity", "/sample-review /sup", "/sample-review /super-work "],
    ["grok", "/sample-review /sup", "/sample-review /super-work "],
    ["gemini", "123 /sup", "/super-work 123 "],
    ["gemini", "/sample-review /sup", null],
  ]) {
    state.setProvider(provider);
    state.command = "";
    state.submissions = [];
    await wait(() => state.provider === provider);
    type(editor, input);
    if (input === "1223 $") {
      if (!await wait(() => document.querySelector('[role="option"][title^="$skill-demo"]'))) failures.add("Codex 空查询");
      type(editor, input + "ski");
    }
    const target = expected?.includes("skill-demo") ? "$skill-demo" : provider === "codex" ? "$super-work" : "/super-work";
    const ready = await wait(() => document.querySelector('[role="option"][aria-selected="true"]')?.title.startsWith(target));
    /** 让输入框自行判断是确认候选还是发送。 */
    const enter = () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    if (ready) enter();
    const ok = ready && await wait(() => state.draft === (expected ?? input) && (!expected
      ? document.querySelector('[role="status"]')?.textContent.includes("Gemini")
      : !document.querySelector('[role="dialog"]') && editor.selectionStart === expected.length));
    if (!ok || state.command || state.submissions.length) failures.add(provider + " 技能补全 " + input);
    if (ok && expected) {
      enter();
      if (state.submissions.length !== 1 || state.submissions[0] !== expected) failures.add(provider + " 提交");
    }
    skills.push({ provider, input, draft: state.draft, notice: document.querySelector('[role="status"]')?.textContent, submits: state.submissions.length });
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    type(editor, "");
    await wait(() => !state.draft && !document.querySelector('[role="dialog"]'));
  }
  return { failures: [...failures], timings, skills };
};
