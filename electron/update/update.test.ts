import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadAsset, inspectZip, resolveAsset } from "./download";
import { disk, fileDigest, statPath, verifyPackageIdentity, writeJson } from "./files";
import { parsePreview, watchPreview } from "./preview";
import { preflightSwap, restoreInstallDir, swapInstallDir } from "./swap";
import { OFFICIAL_RELEASES, UPDATE_EXE, UPDATE_MANIFEST, portableName, type ApplyJobV1, type UpdatePreview } from "./types";
import { ensureWorkspace, readJob, withUpdateLock, workspace } from "./workspace";

let folder: string;
beforeEach(() => { folder = disk.mkdtempSync(path.join(os.tmpdir(), "codexflow-update-test-")); });
afterEach(() => { disk.rmSync(folder, { recursive: true, force: true }); });

/** 生成测试字节对应的官方摘要格式。 */
const sha = (value: Buffer) => createHash("sha256").update(value).digest("hex");

/** 起本地 HTTP 服务验证真实流、断线和 Range 请求。 */
async function serve(handler: RequestListener, run: (url: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try { await run(`http://127.0.0.1:${address.port}/asset`); } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("官方附件元数据", () => {
  const version = "1.2.3";
  const name = portableName(version) + ".zip";
  const url = `${OFFICIAL_RELEASES}/download/v${version}/${name}`;
  const asset = { name, state: "uploaded", browser_download_url: url, size: 42, digest: `sha256:${"f".repeat(64)}` };
  const release = { url: "https://api.github.com/repos/lulu-sk/CodexFlow/releases/42", html_url: `${OFFICIAL_RELEASES}/tag/v${version}`, draft: false, tag_name: `v${version}`, assets: [asset] };
  /** 返回不依赖真实 GitHub 的元数据应答。 */
  const fixture = (value: unknown, status = 200) => (async () => Response.json(value, { status })) as typeof fetch;
  it("只接受名称、地址、仓库、标签和摘要均精确匹配的附件", async () => {
    await expect(resolveAsset(version, fixture(release))).resolves.toEqual({ url, size: 42, digest: "f".repeat(64) });
    for (const change of [{ tag_name: "v9.9.9" }, { url: "https://api.github.com/repos/example/other/releases/42" },
      { html_url: "https://github.com/example/other/releases/tag/v1.2.3" }, { draft: true },
      { assets: [{ ...asset, digest: null }] }, { assets: [{ ...asset, browser_download_url: "https://example.com/asset" }] }]) {
      await expect(resolveAsset(version, fixture({ ...release, ...change }))).rejects.toMatchObject({ code: "incompatible_package" });
    }
    await expect(resolveAsset(version, fixture({}, 403))).rejects.toMatchObject({ code: "network" });
    await expect(resolveAsset(version, fixture({}, 404))).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("下载续传", () => {
  const content = Buffer.from("0123456789");
  it.each([206, 200, 416, 999])("正确处理有残片时的 %i 响应", async (mode) => {
    const requests: (string | undefined)[] = [];
    await serve((req, res) => {
      requests.push(req.headers.range);
      if (req.headers.range && mode === 206) {
        res.writeHead(206, { "Content-Range": "bytes 3-9/10" }).end(content.subarray(3));
      } else if (req.headers.range && mode === 416) {
        res.writeHead(416).end();
      } else if (req.headers.range && mode === 999) {
        res.writeHead(206, { "Content-Range": "bytes 2-9/10" }).end(content.subarray(2));
      } else {
        res.writeHead(200).end(content);
      }
    }, async (url) => {
      const zip = path.join(folder, "sample.zip");
      const asset = { url, digest: sha(content), size: content.length };
      disk.writeFileSync(zip + ".part", content.subarray(0, 3));
      writeJson(zip + ".part.json", asset);
      await downloadAsset({ asset, zip, signal: AbortSignal.timeout(4000), fetcher: fetch });
      expect(disk.readFileSync(zip)).toEqual(content);
      expect(requests).toEqual(mode === 416 || mode === 999 ? ["bytes=3-", undefined] : ["bytes=3-"]);
    });
  });
  it.each(["size", "digest"])("拒绝 %s 不符的附件并删除残片", async (mode) => {
    await serve((_req, res) => { res.end(content); }, async (url) => {
      const zip = path.join(folder, "sample.zip");
      const asset = { url, size: mode === "size" ? 15 : 10, digest: mode === "digest" ? "f".repeat(64) : sha(content) };
      await expect(downloadAsset({ asset, zip, signal: AbortSignal.timeout(4000), fetcher: fetch })).rejects.toMatchObject({ code: "corrupt" });
      expect(disk.existsSync(zip)).toBe(false);
      expect(disk.existsSync(zip + ".part")).toBe(false);
    });
  });
  it("空闲超时保留已写字节并重试 Range", async () => {
    const requests: (string | undefined)[] = [];
    await serve((req, res) => {
      requests.push(req.headers.range);
      if (!req.headers.range) {
        res.writeHead(200, { "Content-Length": 10 });
        res.write(content.subarray(0, 3));
      } else {
        res.writeHead(206, { "Content-Range": "bytes 3-9/10" }).end(content.subarray(3));
      }
    }, async (url) => {
      const zip = path.join(folder, "sample.zip");
      await downloadAsset({ asset: { url, size: 10, digest: sha(content) }, zip, signal: AbortSignal.timeout(4000), fetcher: fetch, idleMs: 150 });
      expect(requests).toEqual([undefined, "bytes=3-"]);
      expect(fileDigest(zip)).toBe(sha(content));
    });
  });
});

/** 生成单条 ZIP 的头部，用于验证解压之前的成员识别。 */
function zipFixture(name: string, localName = name, attrs = 0): Buffer {
  const member = Buffer.from(name);
  const localMember = Buffer.from(localName);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(localMember.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(member.length, 28);
  central.writeUInt32LE(attrs, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + member.length, 12);
  end.writeUInt32LE(local.length + localMember.length, 16);
  return Buffer.concat([local, localMember, central, member, end]);
}

it("在 tar 写盘前拒绝越界、本地头改名、符号链接和重解析点", () => {
  const zip = path.join(folder, "sample.zip");
  disk.writeFileSync(zip, zipFixture("bundle/hello"));
  expect(inspectZip(zip)).toBe(0);
  for (const data of [zipFixture("../evil"), zipFixture("C:/x"), zipFixture("bundle/hello", "bundle/weird"),
    zipFixture("bundle/nul"), zipFixture("bundle/link", undefined, 0xa0000000), zipFixture("bundle/reparse", undefined, 0x400)]) {
    disk.writeFileSync(zip, data);
    expect(() => inspectZip(zip)).toThrow();
  }
});

it("从真实的 ASAR 包头核对入口协议和版本，归档可以立即改名", async () => {
  const asar = require("@electron/asar") as { createPackage: (source: string, dest: string) => Promise<void> };
  const source = path.join(folder, "bundle");
  const resources = path.join(folder, "resources");
  disk.mkdirSync(source);
  disk.mkdirSync(resources);
  const archive = path.join(resources, "app.asar");
  const pkg = { name: "codexflow", version: "1.0.0", main: "dist/electron/entry.js", codexflowUpdateProtocol: 1 };
  writeJson(path.join(source, "package.json"), pkg);
  await asar.createPackage(source, archive);
  expect(() => verifyPackageIdentity(folder, "1.0.0")).not.toThrow();
  expect(() => verifyPackageIdentity(folder, "1.0.1")).toThrow();
  disk.renameSync(archive, path.join(resources, "backup.asar"));
  writeJson(path.join(source, "package.json"), { ...pkg, codexflowUpdateProtocol: undefined });
  await asar.createPackage(source, archive);
  expect(() => verifyPackageIdentity(folder, "1.0.0")).toThrow();
});

/** 在临时目录创建有新旧独有文件和嵌套用户内容的安装样本。 */
function swapFixture() {
  const target = path.join(folder, "app");
  disk.mkdirSync(target);
  const work = workspace(target, folder);
  ensureWorkspace(work, true);
  const stage = path.join(work.root, "staging-1.1.0");
  const from = { [UPDATE_EXE]: "old exe", "resources/app.asar": "old asar", "old-only": "retired" };
  const to = { [UPDATE_EXE]: "new exe", "resources/app.asar": "new asar", "new/file": "new only" };
  /** 按真实包格式写出清单，测试不伪造安装时的摘要。 */
  function packageFiles(root: string, files: Record<string, string>) {
    for (const [name, value] of Object.entries(files)) {
      const file = path.join(root, name);
      disk.mkdirSync(path.dirname(file), { recursive: true });
      disk.writeFileSync(file, value);
    }
    writeJson(path.join(root, UPDATE_MANIFEST), { v: 1, files: Object.fromEntries(Object.keys(files).map((name) => [name, fileDigest(path.join(root, name))])) });
  }
  packageFiles(target, from);
  packageFiles(stage, to);
  disk.mkdirSync(path.join(target, "resources", "extra"));
  disk.writeFileSync(path.join(target, "resources", "extra", "user.txt"), "user");
  const job: ApplyJobV1 = {
    v: 1, target, taskId: "1".repeat(32), pid: 42, startedAt: "1234567890123456", from: "1.0.0", to: "1.1.0",
    relaunch: false, locale: "en", args: ["--profile", "default", "--user-data-dir", folder],
  };
  return { target, work, stage, job };
}

describe("受管文件替换和恢复", () => {
  it("移除旧版独有文件，保留用户文件并最后放置 exe", async () => {
    const { target, work, stage, job } = swapFixture();
    const placed: string[] = [];
    await swapInstallDir(work, job, stage, { rename: (from, to) => {
      if (from.includes("incoming")) placed.push(path.relative(target, to));
      disk.renameSync(from, to);
    } });
    expect(placed.at(-1)).toBe(UPDATE_EXE);
    expect(disk.readFileSync(path.join(target, UPDATE_EXE), "utf8")).toBe("new exe");
    expect(disk.existsSync(path.join(target, "old-only"))).toBe(false);
    expect(disk.readFileSync(path.join(target, "resources/extra/user.txt"), "utf8")).toBe("user");
  });
  it.each(["backup", "copy"])("中断 %s 后，恢复失败能保留材料并再次成功", async (mode) => {
    const { target, work, stage, job } = swapFixture();
    await expect(swapInstallDir(work, job, stage, { retryMs: 0, rename: (from, to) => {
      if (mode === "backup" ? path.basename(from) === UPDATE_EXE : path.basename(to) === UPDATE_EXE) throw new Error("interrupted");
      disk.renameSync(from, to);
    } })).rejects.toThrow("interrupted");
    await expect(restoreInstallDir(work, job, { retryMs: 0, rename: () => { throw new Error("blocked"); } })).rejects.toThrow("blocked");
    expect(disk.existsSync(path.join(work.root, "backup", job.taskId, "journal.json"))).toBe(true);
    await restoreInstallDir(work, job);
    await restoreInstallDir(work, job);
    expect(disk.readFileSync(path.join(target, UPDATE_EXE), "utf8")).toBe("old exe");
    expect(disk.readFileSync(path.join(target, "old-only"), "utf8")).toBe("retired");
    expect(disk.readFileSync(path.join(target, "resources/extra/user.txt"), "utf8")).toBe("user");
    expect(disk.existsSync(path.join(target, "new"))).toBe(false);
  });
  it("在修改前检测用户同名文件、链接和任务越界参数", () => {
    const { target, work, stage, job } = swapFixture();
    disk.mkdirSync(path.join(target, "new"));
    disk.writeFileSync(path.join(target, "new/file"), "user");
    expect(() => preflightSwap(work, job, stage)).toThrow("new/file");
    expect(disk.readFileSync(path.join(target, "new/file"), "utf8")).toBe("user");
    const linked = path.join(folder, "linked");
    disk.symlinkSync(target, linked, "junction");
    expect(() => statPath(linked)).toThrow();
    writeJson(path.join(work.root, "job.json"), { ...job, target: folder });
    expect(() => readJob(work)).toThrow("job.json");
    writeJson(path.join(work.root, "job.json"), { ...job, args: ["--inspect", "example"] });
    expect(() => readJob(work)).toThrow("job.json");
  });
  it("同一目录短锁串行执行", async () => {
    const { work } = swapFixture();
    const events: string[] = [];
    const one = withUpdateLock(work, async () => {
      events.push("enter 1");
      await new Promise((resolve) => setTimeout(resolve, 100));
      events.push("leave 1");
    });
    const two = withUpdateLock(work, () => { events.push("enter 2"); });
    await Promise.all([one, two]);
    expect(events).toEqual(["enter 1", "leave 1", "enter 2"]);
  });
});

it("预览支持 BOM 和改名保存，错误翻译保留上一版", async () => {
  const file = path.join(folder, "draft.json");
  const good = { version: "1.0.0", notes: "notes", notesLocales: { zh: "说明" } };
  const text = "\uFEFF" + JSON.stringify(good);
  expect(parsePreview(text)).toEqual(good);
  disk.writeFileSync(file, text);
  const updates: UpdatePreview[] = [];
  const dispose = watchPreview(file, (value) => updates.push(value));
  try {
    writeJson(file, { ...good, notesLocales: { zh: 9 } });
    await expect.poll(() => updates.at(-1)?.error, { timeout: 2500 }).toContain("notesLocales");
    expect(updates.at(-1)?.latest).toEqual(good);
    writeJson(file, { ...good, notes: "edited" });
    await expect.poll(() => updates.at(-1)?.latest?.notes, { timeout: 2500 }).toBe("edited");
    expect(updates.at(-1)?.error).toBeUndefined();
  } finally {
    dispose();
  }
});
