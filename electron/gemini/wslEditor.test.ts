import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const getDistroHomeSubPathUNCAsyncMock = vi.hoisted(() => vi.fn());
const uncToWslMock = vi.hoisted(() => vi.fn());

vi.mock("../wsl", () => ({
  getDistroHomeSubPathUNCAsync: getDistroHomeSubPathUNCAsyncMock,
  uncToWsl: uncToWslMock,
}));

import {
  GEMINI_WSL_EDITOR_ENV_KEYS,
  prepareGeminiWslEditorEnv,
  readGeminiWslEditorStatus,
  writeGeminiWslEditorSource,
} from "./wslEditor";

/**
 * 中文说明：创建临时测试目录，并确保用例结束后清理。
 * @param prefix 目录前缀
 * @returns 临时目录
 */
function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Gemini WSL 外部编辑器桥接", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    try { vi.restoreAllMocks(); } catch {}
    getDistroHomeSubPathUNCAsyncMock.mockReset();
    uncToWslMock.mockReset();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (!dir) continue;
      try { await fsp.rm(dir, { recursive: true, force: true }); } catch {}
    }
  });

  it("会为指定 distro 生成专用 env 与会话文件", async () => {
    const rootDir = createTempDir("gemini-wsl-editor-");
    const winRoot = path.join(rootDir, "gemini-wsl-editor");
    tempDirs.push(rootDir);
    getDistroHomeSubPathUNCAsyncMock.mockResolvedValue(winRoot);
    uncToWslMock.mockReturnValue({
      distro: "Ubuntu-24.04-test-a",
      wslPath: "/home/example-user/.codexflow/gemini-wsl-editor",
    });

    const res = await prepareGeminiWslEditorEnv({
      tabId: "tab:gemini/wsl",
      distro: "Ubuntu-24.04-test-a",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.env.EDITOR).toBe("sh /home/example-user/.codexflow/gemini-wsl-editor/gemini-editor-wrapper.sh");
    expect(res.env.VISUAL).toBe(res.env.EDITOR);
    expect(res.env[GEMINI_WSL_EDITOR_ENV_KEYS.helperScript]).toBe("/home/example-user/.codexflow/gemini-wsl-editor/gemini-editor-helper.sh");
    expect(res.env[GEMINI_WSL_EDITOR_ENV_KEYS.source]).toContain("/home/example-user/.codexflow/gemini-wsl-editor/tab_gemini_wsl/source.txt");
    expect(fs.existsSync(res.sourcePath)).toBe(true);
    expect(fs.existsSync(res.statusPath)).toBe(true);

    const helperPath = path.join(winRoot, "gemini-editor-helper.sh");
    const wrapperPath = path.join(winRoot, "gemini-editor-wrapper.sh");
    expect(fs.existsSync(helperPath)).toBe(true);
    expect(fs.existsSync(wrapperPath)).toBe(true);

    const helperContent = await fsp.readFile(helperPath, "utf8");
    const wrapperContent = await fsp.readFile(wrapperPath, "utf8");
    expect(helperContent.startsWith("#!/bin/sh\n")).toBe(true);
    expect(helperContent).toContain("resolve_buffer_path()");
    expect(helperContent).toContain('[ -s "$buffer_path" ]');
    expect(helperContent).toContain('[ "$age" -lt -2000 ] || [ "$age" -ge 15000 ]');
    expect(helperContent).toContain('mv "$source_path" "$claimed"');
    expect(helperContent).toContain('cmp -s "$claimed" "$buffer_path"');
    expect(helperContent).toContain('mktemp "$status_path.XXXXXX"');
    expect(helperContent).toContain('source_path="$source_path.$request_id"');
    expect(helperContent).toContain('[ "$(read_request_id "$status_path")" = "$request_id" ] &&\n    mv -f -- "$status_tmp" "$status_path"');
    expect(helperContent).not.toContain('> "$status_path"');
    expect(wrapperContent).toContain('exec sh "${CF_GEMINI_WSL_EDITOR_HELPER}" "$@"');
  });

  it.each([15_000, 3_600_000])("未领取请求过期 %i 毫秒后，只允许发布新的正文", async delay => {
    const root = createTempDir("gemini-wsl-editor-");
    tempDirs.push(root);
    const options = { tabId: "tab", distro: "test-expired-" + delay };
    getDistroHomeSubPathUNCAsyncMock.mockResolvedValue(root);
    uncToWslMock.mockReturnValue({ wslPath: "/tmp/editor" });
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const write = (content: string) => writeGeminiWslEditorSource({ ...options, content });
    const first = await write("旧文");
    if (!first.ok) throw Error(first.error);
    clock.mockReturnValue(start + 14_999);
    expect(await write("抢占")).toMatchObject({ ok: false, error: "editor-busy" });
    expect(await fsp.readFile(first.sourcePath, "utf8")).toBe("旧文");
    clock.mockReturnValue(start + delay);
    const [next, concurrent] = await Promise.all([write("新文"), write("并发")]);
    expect(concurrent).toMatchObject({ ok: false, error: "editor-busy" });
    if (!next.ok) throw Error(next.error);
    expect(next.requestId).not.toBe(first.requestId);
    expect(next.sourcePath).not.toBe(first.sourcePath);
    expect(fs.existsSync(first.sourcePath)).toBe(false);
    expect(await write("第三条")).toMatchObject({ ok: false, error: "editor-busy" });
    expect(await fsp.readFile(next.sourcePath, "utf8")).toBe("新文");
    expect(await readGeminiWslEditorStatus(options)).toMatchObject({ status: { state: "pending", requestId: next.requestId } });
  });

  it("写入 source/status 后，可读取到当前 requestId 的 pending 状态", async () => {
    const rootDir = createTempDir("gemini-wsl-editor-");
    const winRoot = path.join(rootDir, "gemini-wsl-editor");
    tempDirs.push(rootDir);
    getDistroHomeSubPathUNCAsyncMock.mockResolvedValue(winRoot);
    uncToWslMock.mockReturnValue({
      distro: "Ubuntu-24.04-test-b",
      wslPath: "/home/example-user/.codexflow/gemini-wsl-editor",
    });

    const writeRes = await writeGeminiWslEditorSource({
      tabId: "tab-gemini-wsl",
      distro: "Ubuntu-24.04-test-b",
      content: "第一行\n第二行",
    });

    expect(writeRes.ok).toBe(true);
    if (!writeRes.ok) return;

    const sourceContent = await fsp.readFile(writeRes.sourcePath, "utf8");
    expect(sourceContent).toBe("第一行\n第二行");

    const statusRes = await readGeminiWslEditorStatus({
      tabId: "tab-gemini-wsl",
      distro: "Ubuntu-24.04-test-b",
    });
    expect(statusRes.ok).toBe(true);
    if (!statusRes.ok) return;
    expect(statusRes.status?.state).toBe("pending");
    expect(statusRes.status?.requestId).toBe(writeRes.requestId);
    expect(await writeGeminiWslEditorSource({ tabId: "tab-gemini-wsl", distro: "Ubuntu-24.04-test-b", content: "后一条" }))
      .toMatchObject({ ok: false, error: "editor-busy" });
    expect(await fsp.readFile(writeRes.sourcePath, "utf8")).toBe(sourceContent);
  });
});
