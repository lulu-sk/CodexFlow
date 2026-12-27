// @vitest-environment jsdom

import React, { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import PathChipsInput, { buildPathChipFromPath, mergePathChips, createPathChipsHistory, recordPathChipsHistoryChange, type PathChip, type PathChipsValueState } from "./path-chips-input";
import { ScheduledMessageQueue, type ScheduledMessageResult, type ScheduledMessageRepeatEnd } from "../../../../electron/scheduledMessages";
import { createConsoleInputStore } from "@/lib/console-input-store";
import { useScreenshot } from "@/features/capture/entry";
import { DEFAULT_CAPTURE } from "../../../../electron/captureSettings";
import { ConsoleTabInput } from "@/components/console-tab-input";
import { PromptActions, resolveDraftChips } from "@/components/prompt-actions";
import { persistImages } from "@/lib/clipboardImages";
import { releasePastedImage } from "@/lib/imageResourceRegistry";

vi.mock("@/i18n/setup", () => ({ default: { getFixedT: () => (key: string) => key } }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { t: (key: string) => key },
  }),
}));

vi.mock("@/components/at-mention-new/AtCommandPalette", () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DialogContent: ({ children, className }: { children?: React.ReactNode; className?: string }) => <div className={className}>{children}</div>,
  DialogDescription: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/interactive-image-preview", () => ({
  __esModule: true,
  default: ({ src, fallbackSrc, alt, dialogTitle, dialogDescription, dialogMeta, children }: any) => {
    const primarySrc = String(src || "");
    const stableFallbackSrc = String(fallbackSrc || "");
    const [resolvedSrc, setResolvedSrc] = React.useState<string>(primarySrc || stableFallbackSrc);
    React.useEffect(() => {
      setResolvedSrc(primarySrc || stableFallbackSrc);
    }, [primarySrc, stableFallbackSrc]);
    return (
      <div
        data-testid="interactive-image-preview"
        data-dialog-title={String(dialogTitle || "")}
        data-dialog-description={String(dialogDescription || "")}
      >
        <div data-testid="interactive-image-preview-meta">{dialogMeta}</div>
        {children({
          hasPreview: !!resolvedSrc,
          resolvedSrc,
          isUsingFallback: !!stableFallbackSrc && resolvedSrc === stableFallbackSrc && resolvedSrc !== primarySrc,
          hoverTriggerProps: {
            onMouseEnter: () => {},
            onMouseLeave: () => {},
          },
          openDialog: () => {},
          imageProps: {
            src: resolvedSrc,
            alt: String(alt || ""),
            onError: () => {
              if (stableFallbackSrc && resolvedSrc !== stableFallbackSrc) setResolvedSrc(stableFallbackSrc);
            },
          },
        })}
      </div>
    );
  },
}));

/**
 * 中文说明：启用 React 18 的 act 环境标记，避免测试输出告警。
 */
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 中文说明：在单测中将 requestAnimationFrame 改为同步执行，确保撤回后的选区恢复及时生效。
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
 * 中文说明：卸载并清理 React Root，避免不同用例之间相互污染。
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
 * 中文说明：创建并挂载一个独立的 React Root。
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
 * 中文说明：渲染最小化的 `PathChipsInput` 场景，只保留复制文件名验证所需的受控属性。
 */
async function renderPathChipsInput(chips: PathChip[], props?: Partial<React.ComponentProps<typeof PathChipsInput>>): Promise<() => void> {
  const mounted = createMountedRoot();
  await act(async () => {
    mounted.root.render(
      <PathChipsInput
        chips={chips}
        onChipsChange={() => {}}
        draft=""
        onDraftChange={() => {}}
        {...props}
      />
    );
  });
  return mounted.unmount;
}

/**
 * 中文说明：构造满足 `PathChip` 类型要求的最小测试对象，避免测试样例掺入无关字段。
 */
function createPathChip(overrides: Partial<PathChip> & { isDir?: boolean }): PathChip {
  return {
    id: "test-chip",
    blob: new Blob(["test"], { type: "text/plain" }),
    previewUrl: "",
    type: "text/plain",
    size: 4,
    ...overrides,
  } as PathChip;
}

/**
 * 中文说明：测试用受控包装器，模拟真实页面里 `draft/chips` 由父组件托管的场景。
 */
function Harness(props: { initialDraft?: string; initialChips?: PathChip[] }): React.ReactElement {
  const [draft, setDraft] = useState(props.initialDraft ?? "");
  const [chips, setChips] = useState<PathChip[]>(props.initialChips ?? []);
  return (
    <div>
      <PathChipsInput
        draft={draft}
        onDraftChange={setDraft}
        chips={chips}
        onChipsChange={setChips}
        multiline
      />
      <div data-testid="chips-count">{chips.length}</div>
    </div>
  );
}

/**
 * 中文说明：固定布局需将附件和文本限制在输入区内部，避免影响外部终端尺寸。
 */
function StableLayoutHarness(props: { initialDraft?: string; initialChips?: PathChip[] }): React.ReactElement {
  const [draft, setDraft] = useState(props.initialDraft ?? "");
  const [chips, setChips] = useState<PathChip[]>(props.initialChips ?? []);
  return (
    <div className="h-[7.5rem]">
      <PathChipsInput
        draft={draft}
        onDraftChange={setDraft}
        chips={chips}
        onChipsChange={setChips}
        multiline
        stableLayout
      />
    </div>
  );
}

/**
 * 中文说明：从容器中获取实际编辑器（当前组件在测试里使用 textarea）。
 */
function getEditor(host: HTMLElement): HTMLTextAreaElement | HTMLInputElement {
  const editor = host.querySelector("textarea, input");
  if (!editor) throw new Error("missing editor");
  return editor as HTMLTextAreaElement | HTMLInputElement;
}

/**
 * 中文说明：读取当前 Chip 数量，便于断言删除/撤回结果。
 */
function getChipCount(host: HTMLElement): number {
  const el = host.querySelector("[data-testid=\"chips-count\"]");
  if (!el) throw new Error("missing chips count");
  return Number(el.textContent || "0");
}

/**
 * 中文说明：查找当前可见的 Chip 删除按钮。
 */
function getChipRemoveButton(host: HTMLElement): HTMLButtonElement {
  const buttons = Array.from(host.querySelectorAll("button")) as HTMLButtonElement[];
  const button = buttons.find((candidate) => (candidate.textContent || "").includes("×"));
  if (!button) throw new Error("missing chip remove button");
  return button;
}

/**
 * 中文说明：获取 Chip 上显示的缩略图元素。
 */
function getChipPreviewImage(host: HTMLElement): HTMLImageElement {
  const image = host.querySelector("img");
  if (!image) throw new Error("missing chip preview image");
  return image as HTMLImageElement;
}

/**
 * 中文说明：派发一次键盘事件，用于模拟 Backspace / Ctrl+Z / Ctrl+Y。
 */
async function dispatchKeyDown(
  target: HTMLElement,
  init: KeyboardEventInit,
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

/**
 * 中文说明：派发一次输入事件，并附带 inputType 供历史合并逻辑识别。
 */
async function dispatchInput(
  editor: HTMLTextAreaElement | HTMLInputElement,
  nextValue: string,
  inputType: string,
  isComposing = false,
): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "value")?.set;
    if (!setter) throw new Error("missing native value setter");
    setter.call(editor, nextValue);
    try { editor.setSelectionRange(nextValue.length, nextValue.length); } catch {}
    const event = typeof InputEvent === "function"
      ? new InputEvent("input", { bubbles: true, cancelable: true, inputType, isComposing })
      : new Event("input", { bubbles: true, cancelable: true });
    if (!("inputType" in event)) {
      Object.defineProperty(event, "inputType", { value: inputType });
    }
    editor.dispatchEvent(event);
  });
}

/**
 * 中文说明：依次派发 mousedown + click，模拟用户点击删除按钮。
 */
async function clickElement(target: HTMLElement): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/**
 * 中文说明：派发右键菜单事件，返回事件是否未被 preventDefault。
 */
async function dispatchContextMenu(target: HTMLElement): Promise<{ allowed: boolean; defaultPrevented: boolean }> {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  let allowed = false;
  await act(async () => {
    allowed = target.dispatchEvent(event);
  });
  return { allowed, defaultPrevented: event.defaultPrevented };
}

describe("输入框简洁菜单", () => {
  it("附加应用按进程号定位，拾取清除筛选但只在确认后写入草稿，取消丢弃迟到结果", async () => {
    const send = vi.fn(), cancelInputWindowPick = vi.fn();
    const item = { title: "", handle: "", className: "", pid: 234, app: "worker.exe", path: "" };
    const items = Array.from({ length: 200 }, (_, i) => ({ ...item, app: "demo.exe", pid: 1000 + i }));
    items.push(item, { ...item, pid: 42, handle: "234", app: "untitled.exe" });
    const inputWindows = vi.fn().mockResolvedValue({ ok: true, items });
    const picked = { ...item, title: "选中的窗口", handle: "55" };
    let finish!: () => void;
    const pickInputWindow = vi.fn(() => new Promise(resolve => { finish = () => resolve({ ok: true, item: picked }); }));
    vi.stubGlobal("host", { utils: { inputWindows, pickInputWindow, cancelInputWindowPick } });
    const mounted = createMountedRoot();
    /** 模拟用户原有草稿。 */
    function Editor() {
      const [draft, setDraft] = useState("原文");
      return <PathChipsInput multiline providerId="codex" onSessionCommand={send} draft={draft} onDraftChange={setDraft}
        chips={[]} onChipsChange={vi.fn()} />;
    }
    try {
      await act(async () => mounted.root.render(<Editor />));
      const editor = getEditor(mounted.host);
      editor.setSelectionRange(2, 2);
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      const apps = document.querySelector<HTMLButtonElement>('button[title="windows"]')!;
      expect(inputWindows).not.toHaveBeenCalled();
      await act(async () => { apps.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); });
      expect(inputWindows).toHaveBeenCalledTimes(1);
      await clickElement(apps);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const search = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
      const picker = document.querySelector<HTMLButtonElement>('button[aria-label="pickWindow"]')!;
      picker.setPointerCapture = vi.fn();
      /** 按下并越过阈值，多次移动也只启动一次。 */
      const drag = () => act(async () => {
        for (const x of [0, 1, 6, 20]) picker.dispatchEvent(new MouseEvent(x ? "pointermove" : "pointerdown", { bubbles: true, buttons: 1, clientX: x }));
      });
      expect(document.querySelectorAll('[role="option"]').length).toBeLessThan(30);
      expect(document.querySelector('[aria-selected="true"]')?.textContent).toContain("untitled.exe");
      await dispatchInput(search, "234", "insertText");
      expect(document.querySelector('[aria-selected="true"]')?.getAttribute("title")).toBe("processInfo");
      await drag();
      expect(pickInputWindow).toHaveBeenCalledTimes(1);
      expect(picker.getAttribute("aria-busy")).toBe("true");
      expect(document.querySelector<HTMLButtonElement>("footer button")?.disabled).toBe(true);
      await dispatchKeyDown(search, { key: "Escape" });
      await act(async () => finish());
      expect(cancelInputWindowPick).toHaveBeenCalledTimes(1);
      expect(search.value).toBe("234");
      await drag();
      await act(async () => finish());
      expect(search.value).toBe("");
      const selected = document.querySelector('[role="option"][aria-selected="true"]');
      expect(selected?.textContent).toContain(picked.title);
      expect(selected?.getAttribute("aria-setsize")).toBe(String(items.length));
      expect(document.querySelector("footer")?.textContent).toContain("pickedWindow");
      await act(async () => { selected?.nextElementSibling?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })); });
      expect(selected?.getAttribute("aria-selected")).toBe("true");
      expect(editor.value).toBe("原文");
      await dispatchKeyDown(search, { key: "Enter" });
      expect(editor.value).toBe("原文windowInfo\n");
      expect(inputWindows).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it("应用列表还在读取时可以先拾取，按钮只附加到草稿，重新打开时刷新列表", async () => {
    const send = vi.fn();
    const item = { title: "窗口", handle: "73", className: "Demo", pid: 12, app: "demo.exe", path: "" };
    let finish!: () => void;
    const inputWindows = vi.fn(() => new Promise(resolve => { finish = () => resolve({ ok: true, items: [item] }); }));
    const pickInputWindow = vi.fn().mockResolvedValue({ ok: true, item });
    vi.stubGlobal("host", { utils: { inputWindows, pickInputWindow } });
    const mounted = createMountedRoot();
    /** 保留输入框的实际草稿更新路径。 */
    function Editor() {
      const [draft, setDraft] = useState("");
      return <PathChipsInput multiline providerId="codex" onSessionCommand={send} draft={draft} onDraftChange={setDraft}
        chips={[]} onChipsChange={vi.fn()} />;
    }
    try {
      await act(async () => mounted.root.render(<Editor />));
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      await clickElement(document.querySelector('button[title="windows"]')!);
      const picker = document.querySelector<HTMLButtonElement>('button[aria-label="pickWindow"]')!;
      const attach = document.querySelector<HTMLButtonElement>("footer button")!;
      expect(document.body.textContent).toContain("loadingWindows");
      expect(attach.disabled).toBe(true);
      picker.setPointerCapture = vi.fn();
      await act(async () => {
        picker.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, buttons: 1 }));
        picker.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      });
      expect(document.body.textContent).toContain("pickHint");
      expect(pickInputWindow).not.toHaveBeenCalled();
      await act(async () => {
        picker.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, buttons: 1 }));
        picker.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, buttons: 1, clientX: 10 }));
      });
      expect(attach.disabled).toBe(false);
      expect(attach.textContent).toContain("attachWindow");
      await clickElement(attach);
      expect(getEditor(mounted.host).value).toBe("windowInfo\n");
      expect(send).not.toHaveBeenCalled();
      await act(async () => finish());
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      await clickElement(document.querySelector('button[title="windows"]')!);
      expect(inputWindows).toHaveBeenCalledTimes(2);
      await act(async () => finish());
      expect(document.querySelector("footer")?.textContent).not.toContain("pickedWindow");
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it("Claude 行内补全等候候选，不误发，支持撤销和从加号替换选区", async () => {
    vi.useFakeTimers();
    const send = vi.fn(), submit = vi.fn(), onChipsChange = vi.fn();
    const items = [{ name: "super-work" }, { name: "tools:review" }];
    vi.stubGlobal("host", { utils: { inputSkills: vi.fn().mockResolvedValue({ ok: true, items }) } });
    const mounted = createMountedRoot();
    /** 全屏输入和普通输入共用相同的草稿编辑逻辑。 */
    function Editor() {
      const [draft, setDraft] = useState("");
      return <PathChipsInput multiline providerId="claude" onSessionCommand={send}
        submitShortcut="enter" onSubmitShortcut={submit} draft={draft} onDraftChange={setDraft}
        chips={[createPathChip({ fileName: "note.md" })]} onChipsChange={onChipsChange} />;
    }
    try {
      await act(async () => mounted.root.render(<Editor />));
      const editor = getEditor(mounted.host);
      const input = "/sample-review /sup";
      await dispatchInput(editor, input, "insertText");
      await dispatchKeyDown(editor, { key: "Enter" });
      expect(submit).not.toHaveBeenCalled();
      expect(editor.value).toBe(input);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await dispatchKeyDown(editor, { key: "Enter" });
      expect(editor.value).toBe("/sample-review /super-work ");
      await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
      expect(editor.value).toBe(input);
      await dispatchInput(editor, input + " 后文", "insertText");
      await dispatchKeyDown(editor, { key: "Escape" });
      editor.setSelectionRange(input.indexOf("/sup"), input.length);
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      await clickElement(document.querySelector('button[title="skills"]')!);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await clickElement(document.querySelector('[role="option"][title^="/tools:review"]')!);
      await act(async () => { await vi.advanceTimersByTimeAsync(32); });
      expect(editor.value).toBe("/sample-review /tools:review 后文");
      expect(editor.selectionStart).toBe(editor.value.indexOf("后文"));
      expect(onChipsChange).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
    } finally { mounted.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it("Codex 带附件输入 $SU 时首选超级工作，回车仅替换查询", async () => {
    vi.useFakeTimers();
    const items = [
      { name: "visualize:visualize", displayName: "Visualize" },
      { name: "su", disabled: true },
      { name: "super-work", displayName: "超级工作" },
    ];
    vi.stubGlobal("host", { utils: { inputSkills: vi.fn().mockResolvedValue({ ok: true, items }) } });
    const mounted = createMountedRoot();
    const onChipsChange = vi.fn(), send = vi.fn();
    /** 由父组件保存草稿，模拟实际输入和回车插入。 */
    function SkillInput() {
      const [draft, setDraft] = useState("");
      return <PathChipsInput multiline stableLayout providerId="codex" onSessionCommand={send}
        chips={[createPathChip({ fileName: "example.png" })]} onChipsChange={onChipsChange}
        draft={draft} onDraftChange={setDraft} />;
    }
    try {
      await act(async () => mounted.root.render(<SkillInput />));
      const editor = getEditor(mounted.host);
      await dispatchInput(editor, "请 $SU", "insertText");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const rows = document.querySelectorAll('[role="option"]');
      expect(rows).toHaveLength(2);
      expect(rows[0].textContent).toContain("超级工作");
      expect(rows[1].textContent).toContain("Visualize");
      await dispatchKeyDown(editor, { key: "Enter" });
      expect(editor.value).toBe("请 $super-work ");
      expect(send).not.toHaveBeenCalled();
      expect(onChipsChange).not.toHaveBeenCalled();
    } finally { mounted.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it("技能菜单对齐输入框，筛选只统计技能，键盘可直接插入选中的命令", async () => {
    vi.useFakeTimers();
    const items = Array.from({ length: 38 }, (_, i) => ({
      name: i === 1 ? "tools:publish" : "tool-" + i, description: i < 2 ? "检查变更" : "整理文件", project: i === 0, disabled: i === 0,
      displayName: i === 1 ? "交付助手" : undefined, shortDescription: i === 1 ? "整理提交" : undefined,
      sourceName: i === 1 ? "Suite" : undefined, origin: i === 2 ? "bundled" : undefined,
    }));
    const inputSkills = vi.fn().mockResolvedValue({ ok: true, items });
    vi.stubGlobal("host", { utils: { inputSkills } });
    const onDraftChange = vi.fn(), send = vi.fn();
    const unmount = await renderPathChipsInput([], {
      multiline: true, stableLayout: true, providerId: "codex", onDraftChange, onSessionCommand: send,
    });
    try {
      const editor = document.querySelector<HTMLElement>("[data-path-chips-input]")!;
      vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 600, 700, 120));
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      await clickElement(document.querySelector('button[title="skills"]')!);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const menu = document.querySelector<HTMLElement>('[role="dialog"][aria-label="skills"]')!;
      expect(menu.style.width).toBe("700px");
      expect(menu.style.left).toBe("120px");
      expect(menu.style.bottom).toBe(window.innerHeight - 600 + 6 + "px");
      expect(menu.querySelectorAll('[role="option"]')).toHaveLength(39);
      const options = menu.querySelectorAll<HTMLElement>('[role="option"]');
      expect(options[0].textContent).toContain("project");
      expect(options[1].textContent).toContain("pluginSource");
      expect(options[2].textContent).toContain("builtin");
      expect(options[3].textContent).toContain("localFile");
      expect(options[3].textContent).toContain("Tool 3");
      const search = getEditor(menu);
      for (const query of ["交付助手", "整理提交", "tools:publish"]) {
        await dispatchInput(search, query, "insertText");
        expect(menu.querySelectorAll('[role="option"]')).toHaveLength(1);
        expect(menu.querySelector('[role="option"]')?.textContent).toContain("交付助手");
      }
      await dispatchInput(search, "检查", "insertText");
      expect(menu.querySelector("header")?.textContent).toContain("2 / 38");
      expect(menu.querySelectorAll('[role="option"]')).toHaveLength(2);
      expect(menu.querySelector('[role="option"]')?.getAttribute("aria-disabled")).toBe("true");
      await dispatchKeyDown(search, { key: "ArrowDown" });
      const selected = menu.querySelector<HTMLElement>('[aria-selected="true"]')!;
      expect(selected.textContent).toContain("交付助手");
      expect(selected.textContent).toContain("整理提交");
      expect(selected.textContent).not.toContain("检查变更");
      expect(selected.title).toContain("检查变更");
      expect(selected.title).toContain("$tools:publish");
      await dispatchKeyDown(search, { key: "Enter" });
      expect(onDraftChange).toHaveBeenCalledWith("$tools:publish ");
      expect(send).not.toHaveBeenCalled();
      expect(inputSkills).toHaveBeenCalledTimes(1);
    } finally { unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it("计划开关只在会话菜单中跟随终端状态，未知时不发送", async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(true);
    const readPlan = vi.fn<() => "normal" | "plan" | undefined>();
    const unmount = await renderPathChipsInput([], { multiline: true, providerId: "codex", readPlan, onSessionCommand: send });
    try {
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      expect(readPlan).not.toHaveBeenCalled();
      await clickElement(document.querySelector('button[title="actions"]')!);
      const row = document.querySelector<HTMLElement>('[role="option"]')!;
      expect(row.getAttribute("aria-disabled")).toBe("true");
      await clickElement(row);
      expect(send).not.toHaveBeenCalled();
      for (const mode of ["normal", "plan"] as const) {
        readPlan.mockReturnValue(mode);
        await act(async () => { await vi.advanceTimersByTimeAsync(400); });
        expect(row.getAttribute("aria-checked")).toBe(String(mode === "plan"));
      }
      await clickElement(row);
      expect(send).toHaveBeenCalledWith("/plan", "plan");
    } finally { unmount(); vi.useRealTimers(); }
  });

  it.each(["codex", "claude", "gemini", "antigravity", "grok"])("%s 直接管理技能，保留草稿和附件", async providerId => {
    const send = vi.fn().mockResolvedValue(true);
    const onDraftChange = vi.fn(), onChipsChange = vi.fn();
    const unmount = await renderPathChipsInput([createPathChip({ fileName: "readme.md" })], {
      multiline: true, draft: "保留草稿", onDraftChange, onChipsChange, providerId, onSessionCommand: send,
    });
    try {
      await clickElement(document.querySelector('button[aria-label="add"]')!);
      await clickElement(document.querySelector('button[title="actions"]')!);
      await clickElement(document.querySelector('button[title="manage"]')!);
      expect(send).toHaveBeenCalledWith("/skills");
      expect(send).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      expect(onDraftChange).not.toHaveBeenCalled();
      expect(onChipsChange).not.toHaveBeenCalled();
    } finally { unmount(); }
  });
});

describe("PathChipsInput 路径 Chip 构造", () => {
  it("可将历史会话文件路径构造成目标终端可发送的文件 Chip", () => {
    const chip = buildPathChipFromPath({
      rawPath: "C:\\Example\\History\\session.jsonl",
      probe: { kind: "file", exists: true, isDirectory: false, isFile: true },
      runEnv: "pwsh",
      winRoot: "C:\\Example\\Repo",
      projectPathStyle: "relative",
      fileNameFallback: "fallback",
    });

    expect(chip).not.toBeNull();
    expect(chip?.chipKind).toBe("file");
    expect((chip as any)?.isDir).toBe(false);
    expect(chip?.fileName).toBe("session.jsonl");
    expect(chip?.winPath).toBe("C:\\Example\\History\\session.jsonl");
    expect(chip?.wslPath).toBe("/mnt/c/Example/History/session.jsonl");
  });

  it("合并路径 Chip 时应按稳定路径键去重", () => {
    const first = buildPathChipFromPath({
      rawPath: "C:\\Example\\History\\session.jsonl",
      runEnv: "pwsh",
    });
    const duplicated = first ? { ...first, id: "duplicated-id" } : null;

    expect(first).not.toBeNull();
    expect(duplicated).not.toBeNull();
    const merged = mergePathChips([first as PathChip], [duplicated as PathChip]);

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(first?.id);
  });
});

describe("PathChipsInput 固定布局", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    try { cleanup?.(); } catch {}
    cleanup = null;
  });

  it("多附件时应把滚动限制在附件托盘内", async () => {
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const chips = Array.from({ length: 12 }, (_, index) => createPathChip({
      id: `stable-chip-${index}`,
      fileName: `attachment-${index}.txt`,
      winPath: `C:\\Example\\attachment-${index}.txt`,
    }));

    await act(async () => {
      mounted.root.render(<StableLayoutHarness initialChips={chips} />);
    });

    const root = mounted.host.querySelector('[data-path-chips-input="true"]');
    const tray = mounted.host.querySelector('[data-attachment-tray="true"]');
    const editor = getEditor(mounted.host);

    expect(root?.getAttribute("data-stable-layout")).toBe("true");
    expect(root?.className).toContain("h-full");
    expect(root?.className).toContain("overflow-hidden");
    expect(tray?.className).toContain("max-h-12");
    expect(tray?.className).toContain("overflow-y-auto");
    expect(editor.className).toContain("min-h-0");
    expect(editor.className).toContain("overflow-y-auto");
  });

  it("中文前缀与长本地链接应按字符连续换行", async () => {
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const longFileUrl = `页面:file:///C:/Example/${"%E6%B5%8B%E8%AF%95".repeat(16)}/index.html`;

    await act(async () => {
      mounted.root.render(<StableLayoutHarness initialDraft={longFileUrl} />);
    });

    const editor = getEditor(mounted.host);

    expect(editor.value).toBe(longFileUrl);
    expect(editor.className).toContain("break-all");
    expect(editor.className).not.toContain("break-words");
  });
});

describe("PathChipsInput（发送快捷键）", () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])("输入法处理按键时不删除附件或触发编辑器快捷键：%j", async (composition) => {
    const mounted = createMountedRoot();
    try {
      await act(async () => mounted.root.render(<Harness initialChips={[createPathChip({ fileName: "example.txt" })]} />));
      const editor = getEditor(mounted.host);
      await dispatchKeyDown(editor, { key: "Backspace", ...composition });
      expect(getChipCount(mounted.host)).toBe(1);
    } finally {
      mounted.unmount();
    }
  });

  it.each([
    { shortcut: "enter", send: {}, newline: { shiftKey: true }, other: { ctrlKey: true } },
    { shortcut: "ctrl_enter", send: { ctrlKey: true }, newline: {}, other: { altKey: true } },
  ] as const)("$shortcut 模式只用选中的按键发送，输入法确认和长按不会发送", async ({ shortcut, send, newline, other }) => {
    const mounted = createMountedRoot();
    const onSubmitShortcut = vi.fn();
    try {
      await act(async () => mounted.root.render(<PathChipsInput multiline draft="草稿" chips={[]} onDraftChange={() => {}} onChipsChange={() => {}} submitShortcut={shortcut} onSubmitShortcut={onSubmitShortcut} />));
      const editor = getEditor(mounted.host);
      const key = { key: "Enter", bubbles: true, cancelable: true };
      expect(editor.dispatchEvent(new KeyboardEvent("keydown", { ...key, ...newline }))).toBe(true);
      expect(editor.dispatchEvent(new KeyboardEvent("keydown", { ...key, ...other }))).toBe(true);
      expect(editor.dispatchEvent(new KeyboardEvent("keydown", { ...key, ...send, isComposing: true }))).toBe(true);
      expect(editor.dispatchEvent(new KeyboardEvent("keydown", { ...key, ...send, repeat: true }))).toBe(false);
      expect(onSubmitShortcut).not.toHaveBeenCalled();
      expect(editor.dispatchEvent(new KeyboardEvent("keydown", { ...key, ...send }))).toBe(false);
      expect(onSubmitShortcut).toHaveBeenCalledOnce();
    } finally {
      mounted.unmount();
    }
  });

  it("K81 禁用和恢复截图快捷键时 Enter 都只发送一次", async () => {
    const mounted = createMountedRoot(), send = vi.fn();
    vi.stubGlobal("host", { capture: { bind: vi.fn(), onShortcut: vi.fn(), onShortcutConflict: vi.fn() } });
    /** 将前台按键监听与真实输入框挂在同一窗口。 */
    function Input({ disabled }: { disabled: boolean }) {
      useScreenshot(DEFAULT_CAPTURE, () => undefined, () => {}, disabled);
      return <PathChipsInput multiline draft="发送测试" chips={[]} onDraftChange={() => {}} onChipsChange={() => {}} submitShortcut="enter" onSubmitShortcut={send}/>;
    }
    try {
      for (const disabled of [true, false]) {
        await act(async () => mounted.root.render(<Input disabled={disabled}/>));
        await dispatchKeyDown(getEditor(mounted.host), { key: "Enter", code: "Enter" });
        expect(send).toHaveBeenCalledOnce(); send.mockClear();
      }
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it("打开 @ 文件选择时，Enter 不发送草稿", async () => {
    const mounted = createMountedRoot();
    const restoreRaf = installSyncRequestAnimationFrame();
    const onSubmitShortcut = vi.fn();
    try {
      await act(async () => mounted.root.render(<PathChipsInput multiline draft="@" chips={[]} onDraftChange={() => {}} onChipsChange={() => {}} submitShortcut="enter" onSubmitShortcut={onSubmitShortcut} />));
      const editor = getEditor(mounted.host);
      editor.setSelectionRange(1, 1);
      await dispatchKeyDown(editor, { key: "@" });
      await dispatchKeyDown(editor, { key: "Enter" });
      expect(onSubmitShortcut).not.toHaveBeenCalled();
    } finally {
      mounted.unmount();
      restoreRaf();
    }
  });
});

describe("PathChipsInput（复制名称按钮）", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    try { cleanup?.(); } catch {}
    cleanup = null;
  });

  it("同一路径追加历史引用后只显示一份引擎图标和标题，悬停保留文件路径", async () => {
    const file = createPathChip({ fileName: "item.jsonl", wslPath: "/history/item.jsonl", chipKind: "file" });
    const chips = mergePathChips([file], [{ ...file, reference: { kind: "history", id: "item", providerId: "claude", title: "默认标题" } }]);
    expect(chips).toHaveLength(1);
    expect(chips[0].fileName).toBe("item.jsonl");
    expect(file.reference).toBeUndefined();
    cleanup = await renderPathChipsInput(chips, { runEnv: "wsl", getReferenceDisplay: () => ({ label: "手动命名", iconSrc: "engine.svg" }) });
    const icon = document.querySelector('img[alt="claude"]');
    expect(icon?.getAttribute("src")).toBe("engine.svg");
    expect(icon?.nextElementSibling?.textContent).toBe("手动命名");
    expect(icon?.parentElement?.title).toBe("手动命名\n/history/item.jsonl");
  });

  it("同一目录重复拖入仍保留引用，动态显示工作树名称，未加载的项目回退到保存名", async () => {
    const path = createPathChip({ fileName: "branch", wslPath: "/examples/branch" });
    const project = buildPathChipFromPath({ rawPath: "/examples/demo.png", runEnv: "wsl",
      reference: { kind: "project", id: "root", title: "示例工程" } })!;
    const chips = mergePathChips([path], [project, { ...path, reference: { kind: "project", id: "branch", title: "初始名称" } }, path]);
    expect(chips).toHaveLength(2);
    expect(chips[0]).toMatchObject({ id: path.id, fileName: "branch", isDir: true });
    expect(project.chipKind).toBe("file");
    cleanup = await renderPathChipsInput(chips, { runEnv: "wsl", getReferenceDisplay: ref =>
      ref.id === "branch" ? { kind: "worktree", label: "界面调优" } : { label: "" } });
    expect(document.querySelector(".lucide-folder-open-dot")?.parentElement?.title).toBe("界面调优\n/examples/branch");
    expect(document.querySelector(".lucide-folder-git2")?.parentElement?.title).toBe("示例工程\n/examples/demo.png");
    expect(document.querySelectorAll('button[aria-label="common:files.copyFolderName"]')).toHaveLength(2);
  });

  it("文件 Chip 显示带 aria-label 的复制文件名按钮", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "file-chip",
        chipKind: "file",
        fileName: "README.md",
        winPath: "C:\\repo\\README.md",
        wslPath: "/mnt/c/repo/README.md",
      }),
    ]);

    const copyButton = document.querySelector('button[aria-label="common:files.copyFileNameWithExt"]');
    expect(copyButton).not.toBeNull();
  });

  it("目录 Chip 显示带 aria-label 的复制文件夹名称按钮", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "dir-chip",
        chipKind: "file",
        fileName: "docs",
        winPath: "C:\\repo\\docs\\",
        wslPath: "/mnt/c/repo/docs/",
        isDir: true,
      }),
    ]);

    const copyButton = document.querySelector('button[aria-label="common:files.copyFolderName"]');
    expect(copyButton).not.toBeNull();
  });

  it("普通文件 Chip 即便带有预览字段也不应渲染图片缩略图", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "plain-file-chip",
        chipKind: "file",
        fileName: "notes.md",
        winPath: "C:\\repo\\notes.md",
        wslPath: "/mnt/c/repo/notes.md",
        previewUrl: "blob:unexpected-file-preview",
        type: "text/markdown",
      }),
    ]);

    expect(document.querySelector("img")).toBeNull();
  });

  it("WSL 模式下图片 Chip 弹窗元信息显示 WSL 路径", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "image-chip",
        chipKind: "image",
        fileName: "image.png",
        previewUrl: "blob:test-image",
        type: "image/png",
        winPath: "C:\\repo\\image.png",
        wslPath: "/mnt/c/repo/image.png",
      }),
    ], {
      runEnv: "wsl",
    });

    const previewHost = document.querySelector('[data-testid="interactive-image-preview"]') as HTMLElement | null;
    const previewMeta = document.querySelector('[data-testid="interactive-image-preview-meta"]') as HTMLElement | null;
    expect(previewHost?.dataset.dialogDescription || "").toBe("");
    expect(previewMeta?.textContent || "").toContain("/mnt/c/repo/image.png");
    expect(previewMeta?.textContent || "").not.toContain("C:\\repo\\image.png");
  });

  it("PowerShell 模式下图片 Chip 弹窗元信息显示 Windows 路径", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "image-chip-pwsh",
        chipKind: "image",
        fileName: "image.png",
        previewUrl: "blob:test-image-pwsh",
        type: "image/png",
        winPath: "C:\\repo\\image.png",
        wslPath: "/mnt/c/repo/image.png",
      }),
    ], {
      runEnv: "pwsh",
    });

    const previewMeta = document.querySelector('[data-testid="interactive-image-preview-meta"]') as HTMLElement | null;
    expect(previewMeta?.textContent || "").toContain("C:\\repo\\image.png");
    expect(previewMeta?.textContent || "").not.toContain("/mnt/c/repo/image.png");
  });

  it("PowerShell 相对路径图片在无 blob 时仍回退到绝对 Windows 预览地址", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "image-chip-pwsh-relative",
        chipKind: "image",
        fileName: "image.png",
        previewUrl: "",
        type: "image/png",
        winPath: "assets\\image.png",
        wslPath: "assets/image.png",
      }),
    ], {
      runEnv: "pwsh",
      winRoot: "C:\\repo",
      projectWslRoot: "/mnt/c/repo",
      projectPathStyle: "relative",
    });

    const previewImage = getChipPreviewImage(document.body);
    expect(previewImage.getAttribute("src") || "").toBe("file:///C:/repo/assets/image.png");
  });
});

describe("输入框暂存", () => {
  it("跨项目取回时按来源目录补全附件路径，原项目保留相对路径", () => {
    const item = { id: "one", savedAt: 1, draft: "", projectPath: "C:\\Source", chips: [{ wslPath: "docs/note.txt" }] };
    const target = { winPath: "C:\\Target" };
    expect(resolveDraftChips(item, { winPath: item.projectPath })).toBe(item.chips);
    expect(resolveDraftChips(item, target)).toEqual([{ winPath: "C:\\Source\\docs\\note.txt", wslPath: "/mnt/c/Source/docs/note.txt" }]);
    expect(resolveDraftChips({ ...item, projectPath: "/mnt/c/source" }, target)[0].winPath).toBe("C:\\source\\docs\\note.txt");
    expect(resolveDraftChips({ ...item, projectPath: "/example" }, target)[0].wslPath).toBe("/example/docs/note.txt");
  });

  it("存入和暂存始终分开，默认显示手动暂存，支持点击和方向键预览后取回", async () => {
    const mounted = createMountedRoot();
    const onDraft = vi.fn(() => true);
    const item = { id: "one", savedAt: 1, draft: "待取回", projectPath: "C:\\Source", chips: [{ fileName: "notes.png", winPath: "notes.png" }] };
    try {
      await act(async () => mounted.root.render(<PromptActions chips={[]} draft="" saved={[]} onDraft={onDraft} />));
      const trigger = mounted.host.querySelector<HTMLButtonElement>("button[popovertarget]")!;
      const [copy, store, list] = mounted.host.querySelectorAll("button");
      expect(copy.disabled).toBe(true);
      expect(store.disabled).toBe(true);
      expect(list.disabled).toBe(false);
      expect(trigger.childElementCount).toBe(1);
      expect(trigger.textContent).toBe("savedDrafts");
      expect(trigger.querySelector("svg.lucide-inbox")).toBeTruthy();
      const panel = mounted.host.querySelector<HTMLElement>('[role="dialog"]')!;
      panel.showPopover = vi.fn();
      panel.hidePopover = vi.fn();
      await act(async () => trigger.click());
      expect(panel.textContent).toContain("emptyDraftsHint");
      panel.matches = () => false;
      await act(async () => { panel.dispatchEvent(new Event("toggle")); });
      const legacy = { ...item, id: "legacy", projectPath: undefined };
      await act(async () => mounted.root.render(<PromptActions project={{ winPath: "C:\\Target" }} chips={[]} draft="正在写" saved={[item, legacy]} onDraft={onDraft} />));
      expect(trigger.querySelector("svg.lucide-inbox-full")).toBeTruthy();
      expect(trigger.textContent).toBe("savedDrafts");
      expect(copy.disabled).toBe(false);
      expect(store.disabled).toBe(false);
      expect(copy.textContent).toBe("terminal:copyPrompt");
      expect(store.textContent).toBe("");
      expect(store.getAttribute("aria-label")).toBe("storeDraft");
      expect(store.closest('[role="group"]')?.contains(trigger)).toBe(true);
      expect(list).toBe(trigger);
      await act(async () => store.click());
      expect(onDraft).toHaveBeenCalledWith({ type: "store" });
      expect(panel.showPopover).toHaveBeenCalledOnce();
      await act(async () => { trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
      expect(panel.textContent).toContain("recovery.append");
      expect(panel.querySelector('[aria-pressed=true]')?.textContent).toContain("recovery.manual");
      expect(panel.textContent).toContain("待取回");
      expect(panel.textContent).toContain("notes.png");
      expect(panel.querySelectorAll("img")).toHaveLength(1);
      expect(panel.querySelector("img")?.getAttribute("src")).toBe("file:///C:/Source/notes.png");
      const rows = panel.querySelectorAll<HTMLButtonElement>("button[aria-current]");
      await act(async () => { rows[1].click(); });
      expect(onDraft).toHaveBeenCalledOnce();
      expect(panel.querySelector("img")).toBeNull();
      await act(async () => { rows[1].focus(); });
      await act(async () => { rows[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
      expect(rows[0].getAttribute("aria-current")).toBe("true");
      expect(panel.querySelector("img")).toBeTruthy();
      await act(async () => Array.from(panel.querySelectorAll("button")).find(button => button.textContent === "takeDraft")!.click());
      expect(onDraft).toHaveBeenLastCalledWith({ type: "take", item });
      expect(panel.hidePopover).toHaveBeenCalledOnce();
      await act(async () => mounted.root.render(<PromptActions chips={[]} draft="待取回" saved={[]} onDraft={onDraft} />));
      expect(trigger.querySelector("svg.lucide-inbox")).toBeTruthy();
    } finally {
      mounted.unmount();
    }
  });
});

describe("PathChipsInput 文件粘贴", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("复制整份图文输入，跨项目使用源目录绝对路径，粘贴替换选区且可一起撤销", async () => {
    const mounted = createMountedRoot();
    const originalCopy = document.execCommand;
    const data = new Map<string, string>();
    const clipboardData = {
      setData: (key: string, value: string) => data.set(key, value),
      getData: (key: string) => data.get(key) || "",
    };
    document.execCommand = () => {
      const copy = new Event("copy", { cancelable: true });
      Object.defineProperty(copy, "clipboardData", { value: clipboardData });
      document.dispatchEvent(copy);
      return copy.defaultPrevented;
    };
    const pathExists = vi.fn(async () => ({ ok: true, exists: true, isFile: true, isDirectory: false }));
    vi.stubGlobal("host", { utils: { pathExists } });
    try {
      const chips = [createPathChip({ winPath: "docs\\example file.txt" }),
        createPathChip({ winPath: "C:\\example\\image.png", fromPaste: true, type: "image/png" })];
      await act(async () => mounted.root.render(<PromptActions chips={[]} draft="文字" />));
      expect(mounted.host.querySelector("button")!.textContent).toBe("terminal:copyPrompt");
      await act(async () => mounted.root.render(<PromptActions chips={chips} draft="" />));
      expect(mounted.host.querySelector("button")!.textContent).toBe("terminal:copyPrompt");
      await act(async () => mounted.root.render(<PromptActions project={{ winPath: "C:\\source" }} chips={chips} draft={"首行\n次行"} />));
      expect(mounted.host.querySelector("button")!.textContent).toBe("terminal:copyPrompt");
      await act(async () => mounted.host.querySelector("button")!.click());
      expect(data.get("text/plain")).toBe("C:\\source\\docs\\example file.txt\nC:\\example\\image.png\n首行\n次行");
      expect(data.get("text/html")).toContain('data-codexflow-paths="2"');
      await act(async () => mounted.root.render(<Harness initialDraft="前选中后" />));
      const editor = getEditor(mounted.host);
      editor.setSelectionRange(1, 3);
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: clipboardData });
      await act(async () => { editor.dispatchEvent(paste); });
      expect(paste.defaultPrevented).toBe(true);
      expect(editor.value).toBe("前首行\n次行后");
      expect(getChipCount(mounted.host)).toBe(2);
      expect(getChipPreviewImage(mounted.host).getAttribute("src")).toContain("example/image.png");
      await dispatchKeyDown(editor, { ctrlKey: true, key: "z" });
      expect(getChipCount(mounted.host)).toBe(0);
      expect(editor.value).toBe("前选中后");
    } finally {
      document.execCommand = originalCopy;
      mounted.unmount();
    }
  });

  it.each(["事件路径", "系统文件列表"] as const)("从%s添加多文件，保留草稿并支持撤销", async (source) => {
    const mounted = createMountedRoot();
    const paths = ["C:\\example\\录屏 01.mp4", "C:\\example\\documents", "C:\\example\\missing.pdf"];
    const readClipboardFiles = vi.fn(async () => ({ ok: true, paths }));
    const pathExists = vi.fn(async (entry: string) => {
      const exists = !entry.endsWith("missing.pdf");
      const isDirectory = entry.endsWith("documents");
      return { ok: true, exists, isDirectory, isFile: exists && !isDirectory };
    });
    const files = paths.map((path) => new File([], path.split("\\").pop()!));
    const getPathForFile = vi.fn((file: File) => paths[files.indexOf(file)] || "");
    vi.stubGlobal("host", { utils: { readClipboardFiles, pathExists, getPathForFile } });
    try {
      await act(async () => mounted.root.render(<Harness initialDraft="已有草稿" />));
      const editor = getEditor(mounted.host);
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: {
        types: ["Files", "text/plain"],
        files: source === "事件路径" ? files : [],
        getData: (type: string) => type === "text/plain" ? "录屏 01.mp4" : "",
      } });
      await act(async () => {
        editor.dispatchEvent(paste);
        expect(paste.defaultPrevented).toBe(true);
      });
      expect(readClipboardFiles).toHaveBeenCalledTimes(source === "事件路径" ? 0 : 1);
      expect(getChipCount(mounted.host)).toBe(2);
      expect(mounted.host.textContent).toContain("录屏 01.mp4");
      expect(mounted.host.textContent).toContain("documents");
      expect(mounted.host.querySelector("[role=status]")?.textContent).toBe("common:files.clipboardPathUnavailable");
      expect(editor.value).toBe("已有草稿");
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", { value: {
        files: [files[0]],
        getData: () => "",
      } });
      await act(async () => { editor.dispatchEvent(drop); });
      expect(getPathForFile).toHaveBeenCalledWith(files[0]);
      expect(getChipCount(mounted.host)).toBe(2);
      await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
      expect(getChipCount(mounted.host)).toBe(0);
    } finally {
      mounted.unmount();
    }
  });

  it("纯文本即使长得像文件路径也走默认粘贴", async () => {
    const cleanup = await renderPathChipsInput([]);
    const readClipboardFiles = vi.fn();
    vi.stubGlobal("host", { utils: { readClipboardFiles } });
    try {
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: {
        types: ["text/plain"],
        getData: (type: string) => type === "text/plain" ? "C:\\example\\video.mp4" : "",
      } });
      await act(async () => { getEditor(document.body).dispatchEvent(paste); });
      expect(paste.defaultPrevented).toBe(false);
      expect(readClipboardFiles).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it("截图继续保存为图片，且同步阻止同一事件附带的文本", async () => {
    const mounted = createMountedRoot();
    const saveDataURL = vi.fn(async () => ({ ok: true, fileName: "screenshot.png", winPath: "C:\\example\\screenshot.png" }));
    const readClipboardFiles = vi.fn();
    vi.stubGlobal("host", { images: { saveDataURL }, utils: { readClipboardFiles } });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = vi.fn(() => "blob:screenshot");
      static revokeObjectURL = vi.fn();
    });
    vi.stubGlobal("Image", class {
      onload?: () => void;
      naturalWidth = 320;
      naturalHeight = 200;
      /** 模拟图片尺寸异步探测。 */
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    });
    try {
      await act(async () => mounted.root.render(<Harness initialDraft="已有草稿" />));
      const file = new File(["pixels"], "image.png", { type: "image/png" });
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: {
        types: ["Files", "text/plain"],
        files: [file],
        items: [{ kind: "file", type: file.type, getAsFile: () => file }],
        getData: (type: string) => type === "text/plain" ? "截图文字" : "",
      } });
      const editor = getEditor(mounted.host);
      await act(async () => {
        editor.dispatchEvent(paste);
        expect(paste.defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(saveDataURL).toHaveBeenCalledOnce());
      });
      expect(readClipboardFiles).not.toHaveBeenCalled();
      expect(getChipCount(mounted.host)).toBe(1);
      expect(editor.value).toBe("已有草稿");
    } finally {
      mounted.unmount();
    }
  });

  it("同一张图改在 WSL 中粘贴时取得可发送的路径，并保留原附件", async () => {
    const winPath = "C:\\example\\windows.png";
    const wslWinPath = "C:\\example\\wsl.png";
    const wslPath = "/custom-mount/wsl.png";
    const saveDataURL = vi.fn()
      .mockResolvedValueOnce({ ok: true, winPath, wslPath: "" })
      .mockResolvedValueOnce({ ok: true, winPath: wslWinPath, wslPath });
    vi.stubGlobal("host", { images: { saveDataURL } });
    const image = { id: "screenshot", blob: new Blob(["pixels"], { type: "image/png" }), previewUrl: "", fingerprint: "cross-runtime-paste", type: "image/png", size: 6 };

    const [native] = await persistImages([image], { runtimeEnv: "pwsh" });
    expect(await persistImages([image], { runtimeEnv: "wsl" })).toEqual([expect.objectContaining({ winPath: wslWinPath, wslPath })]);
    expect(releasePastedImage(native).winPath).toBe(winPath);
    expect(await persistImages([image], { runtimeEnv: "wsl" })).toEqual([expect.objectContaining({ winPath: wslWinPath, wslPath })]);
    expect(saveDataURL).toHaveBeenCalledTimes(2);
  });
});

describe("PathChipsInput 撤回历史", () => {
  let cleanup: (() => void) | null = null;
  let restoreRaf: (() => void) | null = null;

  afterEach(() => {
    try { restoreRaf?.(); } catch {}
    restoreRaf = null;
    try { cleanup?.(); } catch {}
    cleanup = null;
  });

  it.each([false, true])("原生输入（合成态=%s）不重设光标，也不在下一帧抢回焦点", async (isComposing) => {
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    try {
      await act(async () => mounted.root.render(<Harness />));
      const editor = getEditor(mounted.host);
      editor.focus();
      const focus = vi.spyOn(editor, "focus");
      const select = vi.spyOn(editor, "setSelectionRange");
      if (isComposing) editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      await dispatchInput(editor, "zhong", isComposing ? "insertCompositionText" : "insertText", isComposing);
      const other = document.createElement("input");
      mounted.host.append(other);
      other.focus();
      await act(async () => { for (const frame of frames.splice(0)) frame(0); });
      expect(editor.value).toBe("zhong");
      expect(select).toHaveBeenCalledTimes(1); // 仅测试模拟的原生输入设置光标。
      expect(focus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(other);
    } finally {
      raf.mockRestore();
    }
  });

  it("隔离父组件后，真实输入框仍可连续输入、撤销、重做和接收外部清空", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const store = createConsoleInputStore({ draftByTab: {}, chipsByTab: {} });
    const history = createPathChipsHistory();
    let parentRenders = 0;
    /** 使用应用相同的输入边界，验证真实输入组件不依赖父组件重渲染。 */
    function IsolatedInput() {
      parentRenders++;
      return <ConsoleTabInput store={store} tabId="example">{({ draftByTab, chipsByTab }) => <PathChipsInput
        history={history}
        draft={draftByTab.example || ""}
        chips={chipsByTab.example || []}
        onDraftChange={(value) => store.setDraftByTab((current) => ({ ...current, example: value }))}
        onChipsChange={(value) => store.setChipsByTab((current) => ({ ...current, example: value }))}
      />}</ConsoleTabInput>;
    }
    await act(async () => mounted.root.render(<IsolatedInput />));
    const editor = getEditor(mounted.host);
    editor.focus();
    await dispatchInput(editor, "新", "insertText");
    await dispatchInput(editor, "新输入", "insertText");
    expect(editor.value).toBe("新输入");
    expect(store.current.draftByTab.example).toBe("新输入");
    await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
    expect(editor.value).toBe("");
    await dispatchKeyDown(editor, { key: "y", ctrlKey: true });
    expect(editor.value).toBe("新输入");
    // 与发送成功后的清空顺序一致，撤销只恢复原文，不触发提交。
    await act(async () => {
      recordPathChipsHistoryChange(history, { draft: editor.value, chips: [] }, { draft: "", chips: [] });
      store.setChipsByTab({ example: [] });
      store.setDraftByTab({ example: "" });
    });
    expect(editor.value).toBe("");
    await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
    expect(editor.value).toBe("新输入");
    await act(async () => store.setDraftByTab({ example: "" }));
    expect(editor.value).toBe("");
    expect(parentRenders).toBe(1);
  });

  it("Backspace 删除的 chip 可以通过 Ctrl+Z 撤回", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    const initialChip: PathChip = {
      id: "file-1",
      blob: new Blob(),
      previewUrl: "",
      type: "text/path",
      size: 0,
      saved: true,
      fromPaste: false,
      wslPath: "/repo/README.md",
      fileName: "README.md",
      chipKind: "file",
    } as PathChip;

    await act(async () => {
      mounted.root.render(<Harness initialChips={[initialChip]} />);
    });

    const editor = getEditor(mounted.host);
    editor.focus();

    await dispatchKeyDown(editor, { key: "Backspace" });
    expect(getChipCount(mounted.host)).toBe(0);
    expect(mounted.host.textContent || "").not.toContain("README.md");

    await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
    expect(getChipCount(mounted.host)).toBe(1);
    expect(mounted.host.textContent || "").toContain("README.md");
  });

  it("鼠标删除的图片 chip 可以撤回，且焦点保持在输入框", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    const imageChip: PathChip = {
      id: "image-1",
      blob: new Blob(),
      previewUrl: "blob:test-image",
      type: "image/png",
      size: 12,
      saved: true,
      fromPaste: true,
      wslPath: "/repo/image.png",
      winPath: "C:\\repo\\image.png",
      fileName: "image.png",
      chipKind: "image",
    } as PathChip;

    await act(async () => {
      mounted.root.render(<Harness initialChips={[imageChip]} />);
    });

    const editor = getEditor(mounted.host);
    editor.focus();
    const removeButton = getChipRemoveButton(mounted.host);

    await clickElement(removeButton);
    expect(getChipCount(mounted.host)).toBe(0);
    expect(document.activeElement).toBe(editor);

    await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
    expect(getChipCount(mounted.host)).toBe(1);
    expect(mounted.host.textContent || "").toContain("image.png");
  });

  it("文字输入支持连续撤回与 Ctrl+Y 重做", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    await act(async () => {
      mounted.root.render(<Harness />);
    });

    const editor = getEditor(mounted.host);
    editor.focus();

    await dispatchInput(editor, "a", "insertText");
    await dispatchInput(editor, "ab", "insertText");
    await dispatchInput(editor, "abc", "insertText");
    expect(editor.value).toBe("abc");

    await dispatchKeyDown(editor, { key: "z", ctrlKey: true });
    expect(editor.value).toBe("");

    await dispatchKeyDown(editor, { key: "y", ctrlKey: true });
    expect(editor.value).toBe("abc");
  });

  it.each(["count", "at"] as const)("输入框撤销重做同步恢复任务、原时间、%s 结束条件和附件，重新挂载后仍按顺序回退", async (endMode) => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const history = createPathChipsHistory();
    let now = new Date("2030-01-01T08:00:00Z").getTime();
    const target = now + 10 * 60_000;
    const repeatEnd: ScheduledMessageRepeatEnd = endMode === "count" ? { mode: "count", count: 5 } : { mode: "at", at: target + 2 * 60 * 60_000 };
    const queue = new ScheduledMessageQueue(() => true, () => {}, () => now);
    let applySchedule!: (result: ScheduledMessageResult, after?: PathChipsValueState) => void;
    let remount!: () => void;
    const chip = createPathChip({ id: "attachment", fileName: "example.png", winPath: "/attachments/example.png" });
    /** 模拟应用层的受控草稿及预约历史写入，并支持普通／全屏输入框切换。 */
    function ScheduledHarness() {
      const [value, setValue] = useState<PathChipsValueState>({ draft: "", chips: [chip] });
      const [key, setKey] = useState(0);
      remount = () => setKey((current) => current + 1);
      applySchedule = (result, after = value) => {
        recordPathChipsHistoryChange(history, value, after, { restore: async (direction) => queue.restoreHistory(result.historyToken!, direction).ok });
        setValue(after);
      };
      return <><PathChipsInput key={key} history={history} draft={value.draft} chips={value.chips} onDraftChange={(draft) => setValue((current) => ({ ...current, draft }))} onChipsChange={(chips) => setValue((current) => ({ ...current, chips }))} multiline /><div data-testid="chips-count">{value.chips.length}</div></>;
    }
    await act(async () => mounted.root.render(<ScheduledHarness />));
    await dispatchInput(getEditor(mounted.host), "预约正文", "insertText");
    const created = queue.save({ tabId: "tab", tabName: "Example", providerId: "codex", projectId: "project", projectName: "Example", projectWinRoot: "", projectWslRoot: "/repo/example", ptyId: "pty", text: "预约正文", attachmentPaths: ["/attachments/example.png"], imagePaths: ["/attachments/example.png"], scheduledAt: target, repeatEveryMs: 30 * 60_000, repeatEnd });
    await act(async () => applySchedule(created, { draft: "", chips: [] }));
    await act(async () => remount());
    await dispatchInput(getEditor(mounted.host), "后续草稿", "insertText");
    now += 60_000;
    await dispatchKeyDown(getEditor(mounted.host), { key: "z", ctrlKey: true });
    expect(getEditor(mounted.host).value).toBe("");
    expect(queue.list()).toHaveLength(1);
    await dispatchKeyDown(getEditor(mounted.host), { key: "z", ctrlKey: true });
    expect(queue.list()).toEqual([]);
    expect(getEditor(mounted.host).value).toBe("预约正文");
    expect(getChipCount(mounted.host)).toBe(1);
    await dispatchKeyDown(getEditor(mounted.host), { key: "y", ctrlKey: true });
    expect(queue.list()[0]).toMatchObject({ scheduledAt: target, repeatEveryMs: 30 * 60_000, repeatEnd, imagePaths: ["/attachments/example.png"] });
    expect(getEditor(mounted.host).value).toBe("");
    expect(getChipCount(mounted.host)).toBe(0);
    await dispatchKeyDown(getEditor(mounted.host), { key: "y", ctrlKey: true });
    expect(getEditor(mounted.host).value).toBe("后续草稿");

    const edited = queue.save({ ...queue.list()[0], scheduledAt: target + 5 * 60_000, repeatEnd: { mode: "count", count: 8 } }, created.task!.id);
    await act(async () => applySchedule(edited));
    const appended = queue.extend(created.task!.id, 10 * 60_000);
    await act(async () => applySchedule(appended));
    const canceled = queue.cancel(created.task!.id);
    await act(async () => applySchedule(canceled, { draft: "后续草稿\n\n预约正文", chips: [chip] }));
    await dispatchKeyDown(getEditor(mounted.host), { key: "z", ctrlKey: true });
    expect(queue.list()).toHaveLength(2);
    expect(queue.list()[0].repeatEnd).toEqual({ mode: "count", count: 8 });
    expect(queue.list()[1].repeatEnd).toBeUndefined();
    expect(getEditor(mounted.host).value).toBe("后续草稿");
    await dispatchKeyDown(getEditor(mounted.host), { key: "z", ctrlKey: true });
    expect(queue.list()).toHaveLength(1);
    await dispatchKeyDown(getEditor(mounted.host), { key: "z", ctrlKey: true });
    expect(queue.list()[0].scheduledAt).toBe(target);
    expect(queue.list()[0].repeatEnd).toEqual(repeatEnd);
    for (let step = 0; step < 3; step++) await dispatchKeyDown(getEditor(mounted.host), { key: "y", ctrlKey: true });
    expect(queue.list()).toEqual([appended.task]);
    expect(getEditor(mounted.host).value).toBe("后续草稿\n\n预约正文");
  });

  it("外部任务恢复失败时不恢复半份草稿，也不移动撤销位置", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const history = createPathChipsHistory();
    const restore = vi.fn(async () => false);
    recordPathChipsHistoryChange(history, { draft: "已发送正文", chips: [] }, { draft: "", chips: [] }, { restore });
    const onDraftChange = vi.fn();
    await act(async () => mounted.root.render(<PathChipsInput history={history} draft="" chips={[]} onDraftChange={onDraftChange} onChipsChange={() => {}} multiline />));
    await dispatchKeyDown(getEditor(mounted.host), { key: "z", ctrlKey: true });
    expect(restore).toHaveBeenCalledWith("undo");
    expect(getEditor(mounted.host).value).toBe("");
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(history.past).toHaveLength(1);
    expect(history.future).toHaveLength(0);
  });

  it("图片 blob 预览失效后应回退到 file 预览", async () => {
    restoreRaf = installSyncRequestAnimationFrame();
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;

    const imageChip: PathChip = {
      id: "image-fallback-1",
      blob: new Blob(),
      previewUrl: "blob:revoked-image",
      type: "image/png",
      size: 12,
      saved: true,
      fromPaste: true,
      wslPath: "/repo/image.png",
      winPath: "C:\\repo\\image.png",
      fileName: "image.png",
      chipKind: "image",
    } as PathChip;

    await act(async () => {
      mounted.root.render(<Harness initialChips={[imageChip]} />);
    });

    const image = getChipPreviewImage(mounted.host);
    expect(image.getAttribute("src")).toBe("blob:revoked-image");

    await act(async () => {
      image.dispatchEvent(new Event("error", { bubbles: false, cancelable: false }));
    });

    expect(image.getAttribute("src")).toBe("file:///C:/repo/image.png");
  });
});

describe("PathChipsInput 右键菜单事件", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    try { cleanup?.(); } catch {}
    cleanup = null;
  });

  it("输入区右键应放行原生菜单，并阻止父级右键菜单截获", async () => {
    const mounted = createMountedRoot();
    cleanup = mounted.unmount;
    const parentContextMenu = vi.fn((event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
    });

    await act(async () => {
      mounted.root.render(
        <div onContextMenu={parentContextMenu}>
          <Harness initialDraft="hello" />
        </div>
      );
    });

    const editor = getEditor(mounted.host);
    const result = await dispatchContextMenu(editor);

    expect(parentContextMenu).not.toHaveBeenCalled();
    expect(result.allowed).toBe(true);
    expect(result.defaultPrevented).toBe(false);
  });

  it("目录 Chip 右键菜单提供复制文件夹名称选项", async () => {
    cleanup = await renderPathChipsInput([
      createPathChip({
        id: "dir-context-chip",
        chipKind: "file",
        fileName: "docs",
        winPath: "C:\\repo\\docs\\",
        wslPath: "/mnt/c/repo/docs/",
        isDir: true,
      }),
    ]);

    const label = Array.from(document.querySelectorAll("span")).find((span) => span.textContent === "docs");
    if (!label) throw new Error("missing directory chip label");

    const result = await dispatchContextMenu(label as HTMLElement);
    const menuItem = Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "common:files.copyFolderName");

    expect(result.defaultPrevented).toBe(true);
    expect(menuItem).not.toBeUndefined();
  });
});
