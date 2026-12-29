// SPDX-License-Identifier: Apache-2.0
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { preparePromptEditor, type DraftRequest } from "./promptEditor";

const compiler = path.join(process.env.SystemRoot || "", "Microsoft.NET/Framework/v4.0.30319/csc.exe");
describe.runIf(process.platform === "win32" && fs.existsSync(compiler))("Windows 真实编辑器助手", () => {
  let root: string, helper: string, codex: string, agy: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "draft long name "));
    helper = path.join(root, "cf-prompt-editor.exe");
    execFileSync(compiler, ["/nologo", "/optimize+", "/out:" + helper, path.resolve("scripts/prompt-editor.cs")], { windowsHide: true, timeout: 30000 });
    // 只模拟引擎的启动动作和父进程名，服务端、客户端、管道及文件校验全部使用本次编译的助手。
    codex = path.join(root, "codex.exe");
    fs.copyFileSync(process.execPath, codex);
    agy = path.join(root, "agy.exe");
    fs.copyFileSync(process.execPath, agy);
  }, 35000);
  afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });

  /** 隔离用户和 Git 配置，命令只在本轮临时目录记录参数。 */
  function manualEnv(dir: string): NodeJS.ProcessEnv {
    return {
      SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: dir + ";" + process.env.PATH,
      PATHEXT: ".COM;.EXE;.BAT;.CMD", TEMP: dir, TMP: dir, HOME: dir, USERPROFILE: dir, CODEX_HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", TERM: "xterm", TEST_NODE: process.execPath,
    };
  }

  it.each(["EDITOR", "VISUAL", "自定义"])("手动编辑从 %s 找到脚本，保留参数、文件名和退出码", source => {
    const dir = fs.mkdtempSync(path.join(root, "manual "));
    const bin = fs.mkdtempSync(path.join(root, "editor bin "));
    const env = manualEnv(bin);
    const name = "sample-editor";
    const command = (source === "VISUAL" ? '"' + path.join(bin, name) + '"' : name) + ' --wait "two words"';
    if (source !== "自定义") env[source] = command;
    // 仓库里的同名脚本不能替换 PATH 内的编辑器。
    fs.writeFileSync(path.join(dir, name + ".cmd"), "@exit /b 11\r\n");
    fs.writeFileSync(path.join(bin, name + (source === "VISUAL" ? ".bat" : ".cmd")),
      '@echo off\r\n"%TEST_NODE%" record.cjs %*\r\nexit /b 23\r\n');
    fs.writeFileSync(path.join(dir, "record.cjs"), 'require("fs").appendFileSync("args",JSON.stringify(process.argv.slice(2)))');
    const file = path.join(dir, "a & b %TEMP% !", "gemini-edit-test", "buffer.txt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "原文");
    expect(preparePromptEditor("gemini", env, source === "自定义" ? command : "unused", helper)).toBeDefined();
    const result = spawnSync(helper, [file], { env, cwd: dir, windowsHide: true, timeout: 6000 });
    expect(result.status).toBe(23);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "args"), "utf8"))).toEqual(["--wait", "two words", file]);
    expect(fs.readFileSync(file, "utf8")).toBe("原文");
  });

  it("批处理参数引号不完整时不执行脚本", () => {
    const dir = fs.mkdtempSync(path.join(root, "invalid "));
    const env = manualEnv(dir);
    env.EDITOR = 'sample-editor --wait "unfinished';
    fs.writeFileSync(path.join(dir, "sample-editor.cmd"), "@echo ran > calls\r\n");
    expect(preparePromptEditor("gemini", env, "unused", helper)).toBeDefined();
    const result = spawnSync(helper, [path.join(dir, "a & b.txt")], { env, cwd: dir, windowsHide: true, timeout: 6000 });
    expect(result.status).toBe(1);
    expect(fs.existsSync(path.join(dir, "calls"))).toBe(false);
  });

  it.each([false, true])("真实 Git 经助手按 shell 参数调用脚本，编辑器拒绝为 %s", refuse => {
    const dir = fs.mkdtempSync(path.join(root, "git & sample "));
    const env = manualEnv(dir);
    env.EDITOR = "sample-editor --wait 'two words'";
    fs.writeFileSync(path.join(dir, "sample-editor"), ["#!/bin/sh", 'test "$#" = 3 && test "$1" = --wait && test "$2" = "two words" || exit 8',
      'echo ran >> calls', refuse ? "exit 23" : 'echo from-editor > "$3"', ""].join("\n"));
    const options = { env, cwd: dir, windowsHide: true, timeout: 10000, encoding: "utf8" as const };
    execFileSync("git", ["init", "-q"], options);
    expect(preparePromptEditor("claude", env, "unused", helper)).toBeDefined();
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-q"], options);
    expect(result.status, result.stderr).toBe(refuse ? 1 : 0);
    expect(fs.readFileSync(path.join(dir, "calls"), "utf8").trim()).toBe("ran");
    if (refuse) expect(spawnSync("git", ["rev-parse", "--verify", "HEAD"], options).status).not.toBe(0);
    else expect(execFileSync("git", ["log", "-1", "--format=%s"], options).trim()).toBe("from-editor");
  }, 15000);

  /** 经真实客户端领取，再检查每次写入及重新导出的结果。 */
  async function edit(provider: "gemini" | "codex" | "antigravity", env: NodeJS.ProcessEnv, file: string, text: string, read = false) {
    const editor = preparePromptEditor(provider, env, "unused", helper)!;
    const request = (req: DraftRequest) => editor.request(req, process.pid, 1, () => true);
    const { token } = await request({ op: read ? "read" : "write", text });
    expect(token).toBeTruthy();
    const program = provider === "gemini" ? helper : provider === "antigravity" ? agy : codex;
    const args = provider === "gemini" ? [file] : ["-e", "require('node:child_process').execFileSync(process.argv[1],[process.argv[2]],{windowsHide:true})", helper, file];
    const exit = new Promise(resolve => execFile(program, args, { windowsHide: true, timeout: 10000, env: {
      SystemRoot: process.env.SystemRoot, CF_DRAFT_PIPE: env.CF_DRAFT_PIPE,
    } }, error => {
      if (error) editor.close();
      resolve(error?.code ?? 0);
    }));
    const result = await request({ op: "result", token: token! });
    await request({ op: result.ok ? "release" : "cancel", token: token! });
    return { ...result, exit: await exit };
  }

  it.each(["jetski", "antigravity"])("Antigravity 的 %s 草稿只在临时目录下写入和回读", async prefix => {
    const temp = fs.mkdtempSync(path.join(root, "agy-"));
    const name = prefix + "-prompt-12345.txt";
    const file = path.join(temp, name);
    const text = "第一行\n第二行🌸";
    fs.writeFileSync(file, "");
    for (const read of [false, true]) {
      expect(await edit("antigravity", manualEnv(temp), file, text, read)).toMatchObject({ ok: true, match: "exact", exit: 0 });
      expect(fs.readFileSync(file, "utf8")).toBe(text);
    }
    const outside = path.join(root, name);
    fs.writeFileSync(outside, "");
    expect((await edit("antigravity", manualEnv(temp), outside, text)).ok).toBe(false);
    expect(fs.readFileSync(outside, "utf8")).toBe("");
  }, 15000);

  it.each([true, false])("取消时快捷键已发出为 %s，已发出则拒绝迟到的引擎，不打开用户的编辑器", async keyed => {
    const dir = fs.mkdtempSync(path.join(root, "cancel "));
    const env = { ...manualEnv(dir), EDITOR: "sample-editor" };
    fs.writeFileSync(path.join(dir, "sample-editor.cmd"), "@echo ran > calls\r\n");
    const file = path.join(dir, "gemini-edit-test", "buffer.txt");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, "");
    const editor = preparePromptEditor("gemini", env, "unused", helper)!;
    const request = (req: DraftRequest) => editor.request(req, process.pid, 1, () => true);
    const { token } = await request({ op: "write", text: "不能写" });
    await request({ op: "cancel", token: token!, keyed });
    if (!keyed) await expect.poll(async () => (await request({ op: "capability" })).ok, { timeout: 5000 }).toBe(true);
    const code = await new Promise(resolve => execFile(helper, [file], { cwd: dir, env, windowsHide: true, timeout: 10000 }, error => resolve(error?.code ?? 0)));
    expect(code).toBe(keyed ? 1 : 0);
    expect(fs.existsSync(path.join(dir, "calls"))).toBe(!keyed);
    // 引擎来领取过并被拒绝，就不会再有迟到的快捷键，下一条仍可以用助手。
    await expect.poll(async () => await request({ op: "capability" }), { timeout: 5000 }).toMatchObject({ ok: true, pasteOnly: !keyed });
    expect(fs.readFileSync(file, "utf8")).toBe("");
  }, 15000);

  it.for(["TEMP 短路径", "TEMP 联接", "CODEX_HOME 联接", ".codex 联接"])("%s 正确写入和回读", { timeout: 30000 }, async (kind, context) => {
    const base = fs.mkdtempSync(path.join(root, "sample "));
    const gemini = kind.startsWith("TEMP");
    let alias = path.join(base, ".codex");
    if (kind === "TEMP 短路径") {
      const short = spawnSync("cmd.exe", ["/d", "/u", "/c", 'for %I in ("%TEST_DIR%") do @echo %~sI'], {
        windowsHide: true, windowsVerbatimArguments: true, encoding: "utf16le", timeout: 3000, env: { ...process.env, TEST_DIR: base },
      });
      expect(short.status).toBe(0);
      alias = short.stdout.trim();
      if (!/~\d/.test(path.basename(alias))) return context.skip(); // 卷禁用了短名称。
    } else fs.symlinkSync(fs.mkdtempSync(path.join(root, "real-")), alias, "junction");
    const env = { TEMP: gemini ? alias : root, USERPROFILE: base, CODEX_HOME: kind.startsWith("CODEX_HOME") ? alias : undefined };
    const file = path.join(alias, gemini ? "gemini-edit-sample/buffer.txt" : "editor/" + randomUUID() + ".md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
    const text = "多行\n" + randomUUID();
    for (const read of [false, true]) {
      const exported = read ? fs.realpathSync.native(file) : file;
      expect(await edit(gemini ? "gemini" : "codex", { ...env }, exported, text, read)).toMatchObject({ ok: true, match: "exact", exit: 0 });
      expect(fs.readFileSync(file, "utf8")).toBe(text);
    }
  });

  it.for(["非空", "硬链接", "文件符号链接", "子目录联接", "穿越", "备用数据流"])("拒绝%s，保留原文件", { timeout: 30000 }, async (kind, context) => {
    const temp = fs.mkdtempSync(path.join(root, "temp-"));
    const nested = kind === "子目录联接";
    const dir = path.join(temp, "gemini-edit-test");
    if (nested) fs.symlinkSync(fs.mkdtempSync(path.join(root, "outside-")), dir, "junction");
    else fs.mkdirSync(dir);
    const file = path.join(dir, "buffer.txt");
    const target = kind === "文件符号链接" ? path.join(temp, "original") : file;
    const original = kind === "非空" ? "原有草稿" : "";
    fs.writeFileSync(target, original);
    if (kind === "硬链接") fs.linkSync(file, path.join(temp, "other"));
    if (file !== target) {
      try { fs.symlinkSync(target, file, "file"); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "EPERM") return context.skip(); throw e; }
    }
    const arg = kind === "穿越" ? dir + "\\..\\gemini-edit-test\\buffer.txt" : kind === "备用数据流" ? file + ":extra" : file;
    const result = await edit("gemini", { TEMP: temp, USERPROFILE: root }, arg, "不能写");
    expect(result.ok).toBe(false);
    if (original) expect(result.error).toBe("occupied");
    expect(fs.readFileSync(target, "utf8")).toBe(original);
  });
});
