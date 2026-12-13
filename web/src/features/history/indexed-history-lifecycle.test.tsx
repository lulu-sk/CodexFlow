// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { HistoryBodyWindow, IndexedHistoryBodyProvider, IndexedHistoryRow } from "./indexed-history-body";
import { useIndexedHistoryQuery, useIndexedHistorySource } from "./use-indexed-history-detail";
import { useHistoryImageResource } from "./use-history-image-resource";
import InteractiveImagePreview from "@/components/ui/interactive-image-preview";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let root: Root | undefined;
const view: any = { originalIndex: 0, messageKey: "thread-r1m0", message: { role: "assistant", textLength: 10, content: [{ type: "output_text", text: "…" }] } };

/** 创建受控异步响应，验证取消和迟到结果。 */
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

/** 执行 React 提交和异步回复，不依赖真实定时器等待。 */
async function update(action: () => void) { await act(async () => { action(); await Promise.resolve(); }); }

/** 挂载最小容器。 */
function mount() { const host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); return host; }

afterEach(async () => { await update(() => root?.unmount()); root = undefined; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("同一会话刷新保留已展示的正文和读取权限，切换来源立即清空", async () => {
  const host = mount();
  const next = deferred<any>();
  const close = vi.fn();
  const history = {
    detailOpen: vi.fn().mockResolvedValueOnce({ ok: true, value: { token: "first", id: "thread" } })
      .mockResolvedValueOnce({ ok: true, value: { token: "second", id: "thread" } }).mockReturnValue(new Promise(() => {})),
    detailQuery: vi.fn().mockResolvedValueOnce({ ok: true, value: { queryId: "one" } }).mockReturnValue(next.promise),
    detailClose: close, detailCancel: vi.fn(),
  };
  vi.stubGlobal("host", { history });
  /** 模拟在新查询完成后才交接正文读取权限。 */
  function Display({ path, version }: { path: string; version: string }) {
    const source = useIndexedHistorySource(true, path, version);
    const query = useIndexedHistoryQuery(source.snapshot, { filter: {}, search: "", mode: "message" });
    React.useLayoutEffect(() => { if (query.snapshot) source.commit(query.snapshot.token); }, [query.snapshot]);
    return <span>{query.result?.queryId}</span>;
  }
  await update(() => root!.render(<Display path="a" version="1" />));
  await update(() => root!.render(<Display path="a" version="2" />));
  expect(host.textContent).toBe("one");
  expect(close).not.toHaveBeenCalled();
  await update(() => next.resolve({ ok: true, value: { queryId: "two" } }));
  expect(host.textContent).toBe("two");
  expect(close).toHaveBeenCalledWith({ token: "first" });
  await update(() => root!.render(<Display path="b" version="1" />));
  expect(host.textContent).toBe("");
});

it("正文最后一个消费者离开即取消，迟到正文不复活且后续请求仍能完成", async () => {
  const first = deferred<any>(); const second = deferred<any>();
  const page = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const cancel = vi.fn(); (window as any).host = { history: { detailPage: page, detailCancel: cancel } };
  const body = new HistoryBodyWindow("token", "query");
  const resolve = vi.fn(); const reject = vi.fn();
  const releaseA = body.acquire(view, { resolve, reject });
  const releaseB = body.acquire(view, { resolve, reject });
  expect(page).toHaveBeenCalledTimes(1);
  releaseA(); expect(cancel).not.toHaveBeenCalled();
  releaseB(); expect(cancel).toHaveBeenCalledTimes(1);
  first.resolve({ ok: true, value: [view] }); await Promise.resolve(); await Promise.resolve();
  expect(resolve).not.toHaveBeenCalled();
  const releaseC = body.acquire(view, { resolve, reject });
  second.resolve({ ok: true, value: [view] }); await Promise.resolve(); await Promise.resolve();
  expect(resolve).toHaveBeenCalledTimes(1);
  releaseC(); body.dispose();
});

it("严格模式重复安装后仍能显示完整正文", async () => {
  (window as any).host = { history: { detailPage: vi.fn(async () => ({ ok: true, value: [{ ...view, message: { ...view.message, content: [{ type: "output_text", text: "完整正文" }] } }] })), detailCancel: vi.fn() } };
  const host = mount();
  await update(() => root!.render(<StrictMode><IndexedHistoryBodyProvider token="token" queryId="query"><IndexedHistoryRow view={view} onReady={() => {}} render={(full) => <div>{full.message.content[0].text}</div>} /></IndexedHistoryBodyProvider></StrictMode>));
  expect(host.textContent).toContain("完整正文");
});

it("同源频繁更新合并成串行刷新，切换来源才取消，迟到能力及时关闭", async () => {
  const first = deferred<any>(); const second = deferred<any>(); const third = deferred<any>();
  const open = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
  const cancel = vi.fn(); const close = vi.fn();
  (window as any).host = { history: { detailOpen: open, detailPreview: vi.fn(async () => ({ ok: true, value: [view] })), detailCancel: cancel, detailClose: close } };
  /** 只显示当前来源能力，便于断言旧来源回复不会串入界面。 */
  function Harness({ file, fingerprint }: { file: string; fingerprint: string }) { const source = useIndexedHistorySource(true, file, fingerprint); return <div>{source.snapshot?.token || "pending"}</div>; }
  const host = mount();
  await update(() => root!.render(<Harness file="first.jsonl" fingerprint="1" />));
  await update(() => root!.render(<Harness file="first.jsonl" fingerprint="2" />));
  expect(open).toHaveBeenCalledTimes(1); expect(cancel).not.toHaveBeenCalled();
  await update(() => first.resolve({ ok: true, value: { token: "first-version" } }));
  expect(open).toHaveBeenCalledTimes(2); expect(host.textContent).toBe("first-version");
  await update(() => root!.render(<Harness file="second.jsonl" fingerprint="3" />));
  expect(cancel).toHaveBeenCalledTimes(1); expect(host.textContent).toBe("pending");
  await update(() => second.resolve({ ok: true, value: { token: "obsolete" } }));
  expect(close).toHaveBeenCalledWith({ token: "obsolete" }); expect(host.textContent).toBe("pending");
  await update(() => third.resolve({ ok: true, value: { token: "second-version" } }));
  expect(host.textContent).toBe("second-version");
});

it("每张缩略图进入视口才读取，离开后中止并释放二进制地址", async () => {
  let visibility!: (entries: any[]) => void;
  vi.stubGlobal("IntersectionObserver", class { constructor(callback: any) { visibility = callback; } observe() {} disconnect() {} });
  const request = deferred<any>(); const fetch = vi.fn().mockReturnValue(request.promise); vi.stubGlobal("fetch", fetch);
  const revoke = vi.fn(); const create = vi.fn(() => "blob:test-resource");
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  /** 使用真实图片订阅，验证浏览器视口事件到取消链路。 */
  function Harness() { const resource = useHistoryImageResource("codexflow-history://capability/asset", "thumb", true, true); return <img ref={resource.ref} src={resource.src} />; }
  mount(); await update(() => root!.render(<Harness />));
  expect(fetch).not.toHaveBeenCalled();
  await update(() => visibility([{ isIntersecting: true }]));
  expect(fetch.mock.calls[0][0]).toContain("size=thumb");
  const signal = fetch.mock.calls[0][1].signal;
  await update(() => request.resolve(new Response("image", { headers: { "Content-Type": "image/webp" } })));
  expect(create).toHaveBeenCalledTimes(1);
  await update(() => visibility([{ isIntersecting: false }]));
  expect(signal.aborted).toBe(true); expect(revoke).toHaveBeenCalledWith("blob:test-resource");
});

it("慢打开只等待正式索引，不请求会切换样式的近期预览", async () => {
  vi.useFakeTimers();
  const cold = deferred<any>();
  const preview = vi.fn(async () => ({ ok: true, value: [view] }));
  const open = vi.fn().mockResolvedValueOnce({ ok: true, value: { token: "hot" } }).mockReturnValueOnce(cold.promise).mockReturnValue(deferred<any>().promise);
  (window as any).host = { history: { detailOpen: open, detailPreview: preview, detailCancel: vi.fn(), detailClose: vi.fn() } };
  /** 只有正式来源准备完成后才显示会话。 */
  function Harness({ file }: { file: string }) { const source = useIndexedHistorySource(true, file, "1"); return <div>{source.snapshot?.token || "pending"}</div>; }
  const host = mount();
  await update(() => root!.render(<Harness file="hot.jsonl" />));
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(host.textContent).toBe("hot"); expect(preview).not.toHaveBeenCalled();
  await update(() => root!.render(<Harness file="cold.jsonl" />));
  expect(host.textContent).toBe("pending");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(host.textContent).toBe("pending"); expect(preview).not.toHaveBeenCalled();
  await update(() => cold.resolve({ ok: true, value: { token: "cold" } }));
  expect(host.textContent).toBe("cold");
  await update(() => root!.render(<Harness file="other.jsonl" />));
  expect(host.textContent).toBe("pending");
});

it("低空间时显示当前 Claude 会话的近期预览，重试成功后使用完整索引", async () => {
  const open = vi.fn().mockResolvedValueOnce({ ok: false, error: "缓存空间不足" }).mockResolvedValueOnce({ ok: true, value: { token: "complete" } });
  const preview = vi.fn(async () => ({ ok: true, value: [view] }));
  (window as any).host = { history: { detailOpen: open, detailPreview: preview, detailCancel: vi.fn(), detailClose: vi.fn() } };
  /** 通过真实重试回调检查预览是否及时移除。 */
  function Harness() {
    const source = useIndexedHistorySource(true, "recent.jsonl", "1", "claude");
    return <button onClick={source.retry}>{source.snapshot?.token || `${source.error}:${source.preview.length}`}</button>;
  }
  const host = mount();
  await update(() => root!.render(<Harness />));
  expect(preview).toHaveBeenCalledWith({ filePath: "recent.jsonl", providerId: "claude" });
  expect(host.textContent).toBe("缓存空间不足:1");
  await update(() => host.querySelector("button")!.click());
  expect(host.textContent).toBe("complete");
});

it("正文页完成前不渲染截断内容，查询变化后也不展示上次正文", async () => {
  const first = deferred<any>(); const second = deferred<any>();
  (window as any).host = { history: { detailPage: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise), detailCancel: vi.fn() } };
  const render = vi.fn((full: typeof view) => <article>{full.message.content[0].text}</article>);
  /** 切换查询时复用同一行，验证旧正文不会短暂回显。 */
  function Harness({ query }: { query: string }) {
    return <IndexedHistoryBodyProvider token="token" queryId={query}><IndexedHistoryRow view={view} onReady={() => {}} render={render} /></IndexedHistoryBodyProvider>;
  }
  const host = mount();
  await update(() => root!.render(<Harness query="first" />));
  expect(render).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-busy="true"][data-history-message-key]')).not.toBeNull();
  const full = { ...view, message: { ...view.message, content: [{ type: "output_text", text: "完整消息" }] } };
  await update(() => first.resolve({ ok: true, value: [full] }));
  expect(host.textContent).toBe("完整消息");
  await update(() => root!.render(<Harness query="second" />));
  expect(host.textContent).not.toContain("完整消息");
  await update(() => second.resolve({ ok: true, value: [full] }));
  expect(host.textContent).toBe("完整消息");
});

it("缩略图失败后可点击重试，并能打开大体积原图", async () => {
  let visibility!: (entries: any[]) => void;
  vi.stubGlobal("IntersectionObserver", class { constructor(callback: any) { visibility = callback; } observe() {} disconnect() {} });
  let serial = 0;
  const create = vi.fn((_blob: Blob) => `blob:ready-${++serial}`);
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = vi.fn(); });
  const first = deferred<any>();
  const originalSize = 6 * 1024 * 1024;
  const fetch = vi.fn((source: string) => {
    if (source.includes("metadata=1")) return Promise.resolve({ ok: true, json: async () => ({ width: 1024, height: 768 }) });
    if (source.includes("size=thumb") && fetch.mock.calls.filter(([url]) => url.includes("size=thumb") && !url.includes("metadata=1")).length === 1) return first.promise;
    if (source.includes("size=original")) {
      const response = new Response(new Uint8Array(originalSize), { headers: { "Content-Type": "image/gif" } });
      vi.spyOn(response, "blob").mockRejectedValue(new TypeError("Failed to fetch"));
      return Promise.resolve(response);
    }
    return Promise.resolve(new Response("image", { headers: { "Content-Type": "image/webp" } }));
  });
  vi.stubGlobal("fetch", fetch);
  const host = mount();
  await update(() => root!.render(<InteractiveImagePreview src="codexflow-history://capability/image" alt="图片" dialogTitle="图片">
    {({ openDialog, imageProps, thumbnailStatus }) => <button onClick={openDialog}><img {...imageProps} />{thumbnailStatus}</button>}
  </InteractiveImagePreview>));
  const image = host.querySelector("img")!;
  expect(image.style.visibility).toBe("hidden"); expect(host.querySelector('[role="status"]')).not.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  await update(() => visibility([{ isIntersecting: true }]));
  await update(() => first.resolve({ ok: false, text: async () => "temporary read failure" }));
  expect(image.style.visibility).toBe("hidden"); expect(host.querySelector('[role="status"]')?.getAttribute("aria-label")).toContain("temporary read failure");
  await update(() => host.querySelector("button")!.click());
  expect(image.getAttribute("src")).toMatch(/^blob:ready-/); expect(image.style.visibility).toBe("");
  expect(image.getAttribute("loading")).toBe("eager"); expect(host.querySelector('[role="status"]')).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.includes("size=original"))).toBe(true);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: "image/gif", size: originalSize }));
});

it.each(["thumb", "preview", "original"])("本地图片在 %s 加载时失效，预览及原图仍会使用内嵌回退图", async (failedSize) => {
  let visibility!: (entries: any[]) => void;
  vi.stubGlobal("IntersectionObserver", class { constructor(callback: any) { visibility = callback; } observe() {} disconnect() {} });
  let serial = 0;
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => `blob:image-${++serial}`; static revokeObjectURL = vi.fn(); });
  const fetch = vi.fn(async (source: string): Promise<Response> => {
    if (source.includes("primary") && source.includes(`size=${failedSize}`)) return new Response("本地图已删除", { status: 404 });
    if (source.includes("metadata=1")) return Response.json({ width: 1024, height: 768 });
    return new Response("image", { headers: { "Content-Type": "image/webp" } });
  });
  vi.stubGlobal("fetch", fetch);
  const host = mount();
  await update(() => root!.render(<InteractiveImagePreview src="codexflow-history://capability/primary" fallbackSrc="codexflow-history://capability/embedded" alt="图片" dialogTitle="图片">
    {({ openDialog, imageProps, isUsingFallback, hoverTriggerProps }) => <button data-fallback={isUsingFallback} onClick={openDialog} {...hoverTriggerProps}><img {...imageProps} /></button>}
  </InteractiveImagePreview>));
  await update(() => visibility([{ isIntersecting: true }]));
  expect(host.querySelector("button")!.dataset.fallback).toBe(String(failedSize === "thumb"));
  if (failedSize === "preview") await update(() => host.querySelector("button")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  await update(() => host.querySelector("button")!.click());
  expect(host.querySelector("button")!.dataset.fallback).toBe("true");
  expect(fetch.mock.calls.some(([source]) => source.includes("embedded") && source.includes("size=original"))).toBe(true);
});

it("本地图和对应内嵌图均缺失时，缩略图和大图说明原因，悬停不显示空白浮层", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const fetch = vi.fn(async (_source: string) => new Response("ENOENT", { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  const host = mount();
  await update(() => root!.render(<InteractiveImagePreview src="codexflow-history://capability/local" alt="图片" dialogTitle="图片">
    {({ openDialog, imageProps, thumbnailStatus, hoverTriggerProps }) => <button onClick={openDialog} {...hoverTriggerProps}><img {...imageProps} />{thumbnailStatus}</button>}
  </InteractiveImagePreview>));
  const button = host.querySelector("button")!;
  expect(host.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("detailImageMissing");
  expect(host.querySelector("img")?.style.visibility).toBe("hidden");
  await update(() => button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(fetch.mock.calls.some(([source]) => String(source).includes("size=preview"))).toBe(true);
  expect(document.querySelectorAll("img")).toHaveLength(1);
  await update(() => button.click());
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("detailImageMissing");
});

it("历史窗口重新聚焦后重读本地图，删除时撤掉已显示的缩略图", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:local"; static revokeObjectURL = vi.fn(); });
  let removed = false;
  const fetch = vi.fn(async (source: string) => source.includes("metadata=1")
    ? Response.json({ width: 16, height: 16 })
    : removed ? new Response("ENOENT", { status: 404 }) : new Response("image", { headers: { "Content-Type": "image/webp" } }));
  vi.stubGlobal("fetch", fetch);
  const host = mount();
  await update(() => root!.render(<InteractiveImagePreview src="codexflow-history://capability/local" localPath="/home/example/local.png" alt="图片" dialogTitle="图片">
    {({ imageProps, thumbnailStatus }) => <div><img {...imageProps} />{thumbnailStatus}</div>}
  </InteractiveImagePreview>));
  expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:local");
  removed = true;
  await update(() => window.dispatchEvent(new Event("focus")));
  expect(host.querySelector("img")?.style.visibility).toBe("hidden");
  expect(host.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("detailImageMissing");
});
