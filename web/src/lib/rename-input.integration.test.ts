// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";

/** 读取两个改名框实际绑定的键盘处理，省去启动整个应用。 */
function readRenameHandlers() {
  const file = ts.createSourceFile("App.tsx", readFileSync("web/src/App.tsx", "utf8"), ts.ScriptTarget.Latest, true);
  const handlers = new Map<string, string>();
  /** 按提交动作识别对应的改名框。 */
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "onKeyDown" && node.initializer && ts.isJsxExpression(node.initializer)) {
      const code = node.initializer.expression?.getText(file) || "";
      for (const name of ["finishTabRename", "submitDirLabelDialog"])
        if (code.includes(name)) handlers.set(name, ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return handlers;
}

const handlers = readRenameHandlers();

it.each([
  ["标签", "Enter"], ["标签", "Escape"], ["项目备注", "Enter"], ["项目备注", "Escape"],
])("%s改名时选词不结束编辑，选完后再处理 %s", (field, key) => {
  const submit = vi.fn(), cancel = vi.fn(), blur = vi.fn(), preventDefault = vi.fn();
  const deps = {
    tab: { id: "tab", name: "原名" }, tabRenameKeyboardHandledRef: { current: null },
    // 标签取消时不传原名，项目备注有单独的取消回调。
    finishTabRename: (_id: string, fallback?: string) => fallback === undefined ? cancel() : submit(),
    submitDirLabelDialog: submit, closeDirLabelDialog: cancel,
  };
  const code = handlers.get(field === "标签" ? "finishTabRename" : "submitDirLabelDialog");
  const handle = new Function(...Object.keys(deps), "return " + code)(...Object.values(deps));
  const event = { key, preventDefault, stopPropagation: vi.fn(), currentTarget: { blur }, target: { value: "新名" } };
  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    handle({ ...event, nativeEvent });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(blur).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  }
  handle({ ...event, nativeEvent: {} });
  expect(submit).toHaveBeenCalledTimes(key === "Enter" ? 1 : 0);
  expect(cancel).toHaveBeenCalledTimes(key === "Escape" ? 1 : 0);
});
