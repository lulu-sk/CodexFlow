// SPDX-License-Identifier: Apache-2.0
const ts = require("typescript");

// 仅允许无法使用应用界面的应急提示，新增例外必须单独审查。
const emergencyCalls = new Set([
  "electron/entry.ts:showErrorBox:",
  "electron/update/apply.ts:showMessageBox:runApplyUpdate",
  "electron/main.ts:showMessageBox:confirmQuitWithActiveTerminals",
]);

/** 只检查调用表达式，避免把注释、翻译、同名对象方法识别成弹窗。 */
function checkFile(file) {
  const text = ts.sys.readFile(file);
  if (!/\b(alert|confirm|prompt|showMessageBoxSync|showMessageBox|showErrorBox)\b/.test(text)) return;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);

  /** 跟踪调用所属的主进程函数，限制系统应急提示的使用位置。 */
  function visit(node, owner) {
    if (ts.isFunctionDeclaration(node)) owner = node.name?.text;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const member = ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee);
      const name = member ? (callee.name ?? callee.argumentExpression).text : callee.text;
      const browser = /^(alert|confirm|prompt)$/.test(name) && (!member || /^(window|self|globalThis)$/.test(callee.expression.getText(source)));
      const native = /^(showMessageBoxSync|showMessageBox|showErrorBox)$/.test(name);
      if (browser || (native && !emergencyCalls.has([file, name, owner].join(":")))) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        console.error(file + ":" + (line + 1) + " 请改用应用内 showNotice、confirmAction 或 Dialog。");
        process.exitCode = 1;
      }
    }
    ts.forEachChild(node, (child) => visit(child, owner));
  }
  visit(source, "");
}

for (const dir of ["web/src", "web/preview", "electron"]) {
  for (const file of ts.sys.readDirectory(dir, [".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs"], ["**/*.test.*", "**/*.d.ts"])) {
    checkFile(file);
  }
}
if (!process.exitCode) console.log("[dialogs] 未发现违规弹窗");
