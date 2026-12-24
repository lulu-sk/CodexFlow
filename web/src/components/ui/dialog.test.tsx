// @vitest-environment jsdom

import React, { act } from "react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { Dialog, DialogContent } from "./dialog";
import { Button } from "./button";
import { installQuietFocus } from "@/lib/quiet-focus";

/**
 * 启用 React 18 的 act 环境标记，避免测试输出告警。
 */
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 在单测中将 requestAnimationFrame 改为同步执行，避免动画导致的异步 setState 产生 act 警告。
 */
function installSyncRequestAnimationFrame(): () => void {
  const originalRaf = (window as any).requestAnimationFrame as ((cb: FrameRequestCallback) => number) | undefined;
  const originalCancel = (window as any).cancelAnimationFrame as ((id: number) => void) | undefined;
  let seq = 0;
  (window as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
    seq += 1;
    try { cb(0); } catch {}
    return seq;
  };
  (window as any).cancelAnimationFrame = () => {};
  return () => {
    (window as any).requestAnimationFrame = originalRaf;
    (window as any).cancelAnimationFrame = originalCancel;
  };
}

/**
 * 卸载并清理 React Root（用 act 包裹，避免 React 测试告警）。
 */
function safeUnmountRoot(root: Root, host: HTMLElement): void {
  try {
    act(() => {
      try { root.unmount(); } catch {}
    });
  } catch {
    try { root.unmount(); } catch {}
  }
  try { host.remove(); } catch {}
}

/**
 * 创建并挂载一个 React Root 容器，便于在 jsdom 中渲染组件。
 */
function createMountedRoot(): { host: HTMLDivElement; root: Root; unmount: () => void } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  return {
    host,
    root,
    unmount: () => {
      safeUnmountRoot(root, host);
    },
  };
}

/**
 * 最小化 Dialog 场景组件。
 * - 背景包含 button/textarea（用于模拟“焦点仍在背景元素”）
 * - 弹窗包含 textarea/取消/确认按钮（用于验证 Enter 自动确认策略）
 */
function DialogHarness(props: { onConfirm: () => void }): React.ReactElement {
  return (
    <div>
      <button data-testid="bg-btn">Background Button</button>
      <textarea data-testid="bg-ta" />

      <Dialog open={true}>
        <DialogContent>
          <textarea data-testid="dlg-ta" />
          <button data-testid="dlg-cancel">Cancel</button>
          <button data-testid="dlg-confirm" data-cf-dialog-primary="true" onClick={props.onConfirm}>
            Confirm
          </button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * 从 DOM 中按 data-testid 获取元素，并在缺失时抛错，便于定位失败原因。
 */
function getByTestId<T extends HTMLElement>(id: string): T {
  const el = document.querySelector(`[data-testid="${id}"]`);
  if (!el) throw new Error(`missing element data-testid=${id}`);
  return el as T;
}

/**
 * 返回当前渲染出的顶层 DialogContent 节点，便于断言默认样式是否被正确覆盖。
 */
function getDialogContentElement(): HTMLDivElement {
  const el = document.querySelector('[data-cf-dialog-content="true"]');
  if (!el)
    throw new Error("missing dialog content");
  return el as HTMLDivElement;
}

describe("Dialog（全局 Enter 自动确认）", () => {
  let cleanup: (() => void) | null = null;
  let restoreRaf: (() => void) | null = null;

  afterEach(() => {
    try { restoreRaf?.(); } catch {}
    restoreRaf = null;
    try { cleanup?.(); } catch {}
    cleanup = null;
  });

  it("弹窗打开时：Enter 应优先触发主按钮（背景 button 聚焦）", async () => {
    let confirmed = 0;
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    await act(async () => {
      mounted.root.render(<DialogHarness onConfirm={() => { confirmed += 1; }} />);
    });

    const bg = getByTestId<HTMLButtonElement>("bg-btn");
    bg.focus();

    await act(async () => {
      bg.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    expect(confirmed).toBe(1);
  });

  it("在报错上方填写反馈或标注时，回车和退出不操作底层弹窗", async () => {
    const calls: string[] = [];
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    await act(async () => mounted.root.render(<>
      <Dialog open><DialogContent>
        <button data-cf-dialog-primary="true" onClick={() => calls.push("confirm")} />
        <button data-cf-dialog-cancel="true" onClick={() => calls.push("cancel")} />
      </DialogContent></Dialog>
      <dialog data-feedback open />
    </>));
    const layer = mounted.host.querySelector("dialog")!;
    for (const key of ["Enter", "Escape"]) layer.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    layer.open = false;
    layer.dataset.captureEditor = "";
    for (const key of ["Enter", "Escape"]) layer.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    expect(calls).toEqual([]);
    delete layer.dataset.captureEditor;
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(calls).toEqual(["confirm"]);
  });

  it("危险主按钮不会被背景回车触发", async () => {
    let confirmed = 0;
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    await act(async () => mounted.root.render(
      <Dialog open><DialogContent>
        <Button variant="danger" data-cf-dialog-primary="true" onClick={() => { confirmed += 1; }}>删除</Button>
      </DialogContent></Dialog>
    ));
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.body.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(confirmed).toBe(0);
  });

  it("Delete 发起的确认只接受一次回车，主按钮未就绪时绝不改选整棵会话树", async () => {
    const calls: string[] = [];
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    /** 模拟检查关联会话前后的两种按钮状态。 */
    const render = (checking: boolean) => act(async () => mounted.root.render(
      <Dialog open><DialogContent data-cf-dialog-enter-auto-confirm="primary">
        <Button data-cf-dialog-cancel="true" onClick={() => calls.push("cancel")}>取消</Button>
        <Button variant="danger" disabled={checking} data-cf-dialog-primary="true" onClick={() => calls.push("current")}>仅删除当前会话</Button>
        <Button onClick={() => calls.push("all")}>删除全部关联会话</Button>
      </DialogContent></Dialog>
    ));
    /** 从弹窗外的列表发送回车，模拟键盘快捷操作。 */
    const pressEnter = (repeat = false) => document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", repeat, bubbles: true, cancelable: true,
    }));
    await render(true);
    pressEnter();
    await render(false);
    pressEnter(true);
    expect(calls).toEqual([]);
    pressEnter();
    expect(calls).toEqual(["current"]);
  });

  it("自动选中的按钮先不显示焦点框，按 Tab 后恢复，重新渲染也不再隐藏", async () => {
    const uninstall = installQuietFocus();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const view = <Dialog open><DialogContent><Button autoFocus>取消</Button></DialogContent></Dialog>;
    try {
      await act(async () => root.render(view));
      const content = document.querySelector("[data-cf-dialog-content]")!;
      expect(document.activeElement?.textContent).toBe("取消");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      expect(content.hasAttribute("data-cf-focus-quiet")).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
      expect(content.hasAttribute("data-cf-focus-quiet")).toBe(false);
      await act(async () => root.render(<Dialog open><DialogContent className="w-10"><Button>取消</Button></DialogContent></Dialog>));
      expect(content.hasAttribute("data-cf-focus-quiet")).toBe(false);
    } finally {
      safeUnmountRoot(root, host);
      uninstall();
    }
  });

  it("扁平按钮只用在弹窗内，弹窗外的按钮保留投影", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<><Button>外</Button><Dialog open><DialogContent><Button>内</Button></DialogContent></Dialog></>));
      expect(host.querySelector("button")!.classList.contains("shadow-apple")).toBe(true);
      expect(document.querySelector("[data-cf-dialog-content] button")!.classList.contains("shadow-apple")).toBe(false);
    } finally {
      safeUnmountRoot(root, host);
    }
  });

  it("弹窗外的文件菜单拥有 Enter 和 Escape，不触发弹窗确认或取消", async () => {
    let confirmed = 0;
    let cancelled = 0;
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    await act(async () => {
      mounted.root.render(
        <Dialog open={true}>
          <DialogContent>
            <button data-cf-dialog-primary="true" onClick={() => { confirmed += 1; }}>确认</button>
            <button data-cf-dialog-cancel="true" onClick={() => { cancelled += 1; }}>取消</button>
            {createPortal(<div role="menu"><button role="menuitem" data-testid="file-menu-item">查看变更</button></div>, document.body)}
          </DialogContent>
        </Dialog>,
      );
    });
    const item = getByTestId<HTMLButtonElement>("file-menu-item");
    item.focus();
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      await act(async () => { item.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(confirmed).toBe(0);
    expect(cancelled).toBe(0);
  });

  it("弹窗打开时：Enter 应优先触发主按钮（背景 textarea 聚焦）", async () => {
    let confirmed = 0;
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    await act(async () => {
      mounted.root.render(<DialogHarness onConfirm={() => { confirmed += 1; }} />);
    });

    const bg = getByTestId<HTMLTextAreaElement>("bg-ta");
    bg.focus();

    await act(async () => {
      bg.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    expect(confirmed).toBe(1);
  });

  it("弹窗打开时：Enter 在弹窗 textarea 内不应触发主按钮（用于换行）", async () => {
    let confirmed = 0;
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    await act(async () => {
      mounted.root.render(<DialogHarness onConfirm={() => { confirmed += 1; }} />);
    });

    const dlg = getByTestId<HTMLTextAreaElement>("dlg-ta");
    dlg.focus();

    await act(async () => {
      dlg.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    expect(confirmed).toBe(0);
  });

  it("调用方提供自定义宽度与内边距时，不应再保留默认 w/p utility", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    await act(async () => {
      mounted.root.render(
        <Dialog open={true}>
          <DialogContent className="w-[720px] max-w-[calc(100vw-4rem)] overflow-hidden p-0">
            custom
          </DialogContent>
        </Dialog>,
      );
    });

    const dialog = getDialogContentElement();
    expect(dialog.className).toContain("w-[720px]");
    expect(dialog.className).toContain("p-0");
    expect(dialog.className).not.toContain("w-[520px]");
    expect(dialog.className).not.toContain("p-6");
  });

  it("未提供自定义宽度与内边距时，应保留 DialogContent 默认样式", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    await act(async () => {
      mounted.root.render(
        <Dialog open={true}>
          <DialogContent>default</DialogContent>
        </Dialog>,
      );
    });

    const dialog = getDialogContentElement();
    expect(dialog.className).toContain("w-[520px]");
    expect(dialog.className).toContain("p-6");
    expect(dialog.className).toContain("max-h-[calc(100vh-2rem)]");
    expect(dialog.className).toContain("overflow-y-auto");
  });
});
