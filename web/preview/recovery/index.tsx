// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight, ChevronUp, FlaskConical, RotateCcw } from "lucide-react";
import { createSavedInput, type PersistedRecoveryTabInput, type SavedInput } from "@/lib/renderer-draft-recovery";
import type { DraftAction } from "@/components/prompt-actions";
import { example, seed } from "./records";
import { recordSent, take, useRecords } from "@/features/send-recovery/records";
import { SendNotice } from "@/features/send-recovery/notice";
import "./style.css";
export { prepare } from "./records";

const scenes = [
  ["模型菜单", "点发送，按提示选好模型或取消后，再发一次。"],
  ["送达不明", "发送后等一秒，写几字新草稿，再点「找回原文」。"],
  ["正常发送", "发送后到「暂存 → 最近发送」试试复制和取回。"],
  ["保留与清理", "在「最近发送」存一份到暂存，再把保留时间改为 1 天。"],
  ["发送受阻", "点发送，看看原文是否还在输入框里。"],
  ["发送稍慢", "发送后等一秒，看看是否出现「已收到消息」。"],
  ["等待审批", "试着补充一条消息，看看它是否排队等待审批。"],
  ["自定义回答", "发送自己的答案，看看是否出现「已收到自定义回答」。"],
];
const sample = "请检查项目搜索框的交互。输入关键词后按名称和路径筛选，清空时恢复原列表。\n保留选中的项目和滚动位置，先给出修改建议。";
const prompt = "\r\n\r\n  › ";
const screens = [
  "\x1b[1m选择模型\x1b[0m\r\n\r\n  \x1b[36m❯ 1. 默认模型   ✓\x1b[0m\r\n    2. 快速模型\r\n\r\n  \x1b[90m按 1 / 2 选择 · Enter 确认 · Esc 取消\x1b[0m",
  "正在等待输入" + prompt, "可以继续输入" + prompt, "可以继续输入" + prompt,
  "正在恢复对话，请稍候…", "等待输入" + prompt,
  "\x1b[33m是否允许运行项目测试？\x1b[0m\r\n\r\n  1. 允许这一次   2. 拒绝\r\n  \x1b[90m按 1 或 2 选择，补充消息会排队。\x1b[0m",
  "搜索时要匹配哪些字段？\r\n\r\n  1. 名称   2. 路径   3. 自定义回答" + prompt,
];
type Session = {
  print: (text: string) => void; scene: number; ready: boolean; message: string; hint: string;
  pending?: SavedInput; recorded?: boolean; waiting?: boolean; checking?: boolean; selected?: string;
};
type InputProps = { pid: string; onDraft: (action: DraftAction) => boolean };
const sessions = new Map<string, Session>();
const listeners = new Set<() => void>();

/** 只刷新引导和提示，多个终端的选择互不干扰。 */
function change(pid: string, patch: Partial<Session>) {
  const session = sessions.get(pid);
  if (!session) return;
  sessions.set(pid, { ...session, ...patch });
  listeners.forEach(refresh => refresh());
}

/** 订阅当前模拟会话。 */
function subscribe(refresh: () => void) {
  listeners.add(refresh);
  return () => listeners.delete(refresh);
}

/** 由宿主的终端编号定位当前体验。 */
function useSession(pid: string) {
  return useSyncExternalStore(subscribe, () => sessions.get(pid));
}

/** 场景只替换模拟终端，保留用户正在编辑的内容。 */
function select(pid: string, scene: number) {
  const session = sessions.get(pid)!;
  if (session.checking) return;
  session.print(["\x1b[2J\x1b[H", "  \x1b[1mCodexFlow\x1b[0m  \x1b[90m/  sample-app   ·   模拟对话\x1b[0m", "",
    "  ›  查看项目列表的搜索逻辑", "", "  \x1b[36m•\x1b[0m  已找到项目列表组件。可以继续调整搜索和筛选行为。", "", "  " + screens[scene]].join("\r\n"));
  change(pid, { scene, ready: false, selected: "", message: "", hint: "", pending: undefined, waiting: false });
}

/** 仅响应用户在终端主动按下的按键。 */
export function connect(pid: string, print: Session["print"]) {
  sessions.set(pid, { print, scene: 0, ready: false, message: "", hint: "" });
  select(pid, 0);
  return {
    /** 用户处理菜单后不代发输入框中的消息。 */
    input(key: string) {
      const state = sessions.get(pid)!;
      if (state.ready || ![0, 6].includes(state.scene)) return false;
      const approval = state.scene === 6;
      if (!approval && (key === "1" || key === "2")) {
        change(pid, { selected: key });
        print("\r\n  已选" + (key === "1" ? "默认" : "快速") + "模型，按 Enter 确认或 Esc 取消。");
        return true;
      }
      if (approval ? !["1", "2"].includes(key) : !["\x1b", "\r"].includes(key)) return true;
      const result = approval ? (key === "1" ? "已允许本次操作" : "已拒绝本次操作")
        : key === "\x1b" ? "已退出选择，模型未变" : "已确认" + (state.selected === "2" ? "快速" : "默认") + "模型";
      print("\r\n\r\n  \x1b[32m✓\x1b[0m  " + result + prompt);
      change(pid, { ready: true, message: "", hint: approval ? result : "现在可以点发送了，原文不会自动发出。" });
      return true;
    },
    /** 关闭标签即释放模拟状态。 */
    close() { sessions.delete(pid); },
  };
}

/** 普通命令行和已有历史继续使用预览宿主的默认行为。 */
export function connected(pid: string) {
  return sessions.has(pid);
}

/** 将正文作为普通文字回显，避免粘贴的控制字符改变模拟终端。 */
function plain(text: string) {
  return text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "").replace(/\n/g, "\r\n     ");
}

/** 仅模拟提交结果。返回成功后由真实发送流程处理输入清空、焦点和撤销。 */
export async function send(pid: string, text: string, input: PersistedRecoveryTabInput, valid: () => boolean) {
  const state = sessions.get(pid)!;
  const scene = state.ready ? 2 : state.scene;
  if (scene === 0) {
    change(pid, { message: "选好模型或取消后再发" });
    return false;
  }
  if (scene === 4 || scene === 5) {
    // 核对期间只防止切换场景，不弹提示，也不改变输入区高度。
    change(pid, { checking: true, message: "" });
    if (scene === 5) state.print(plain(text));
    await new Promise(resolve => window.setTimeout(resolve, 950));
    change(pid, { checking: false });
    if (!valid()) return false;
    if (scene === 4) {
      change(pid, { message: "请留意上方消息区的提示" });
      return false;
    }
  }
  let item: SavedInput;
  let recorded: boolean;
  try {
    item = createSavedInput(input);
    recorded = recordSent(item);
  } catch {
    change(pid, { message: "消息或附件保存失败，请稍后重试" });
    return false;
  }
  if (scene === 1) {
    change(pid, { message: "", pending: item, recorded, waiting: true });
    window.setTimeout(() => {
      if (sessions.get(pid)?.pending === item) change(pid, { waiting: false, hint: "先写几字再找回原文，原文会追加到末尾，不会重发。" });
    }, 1000);
    return true;
  }
  const result = scene === 6 ? "已排队，仍在等待审批。按 1 允许，按 2 拒绝。" : scene === 7 ? "已收到自定义回答。" : "已收到消息。";
  state.print((scene === 5 ? "" : (scene === 6 ? prompt : "") + plain(text)) + "\r\n\r\n  \x1b[32m✓\x1b[0m  " + result + (scene === 6 ? "" : prompt));
  change(pid, { message: "", ready: scene !== 6, hint: scene === 6 ? result : recorded ? "到「暂存 → 最近发送」取回原文，按 Ctrl + Z 撤销。" : "记录已关闭。本次发送不会出现在最近发送里。" });
  return true;
}

/** 输入框上方的产品提示，找回时复用取回及撤销逻辑。 */
export function Notice({ pid, onDraft, onTerminal, fullscreen }: InputProps & { onTerminal: () => void; fullscreen: boolean }) {
  const state = useSession(pid);
  const { items } = useRecords();
  if (!state) return null;
  const { pending, recorded, message, scene, ready } = state;
  const recover = pending && !state.waiting && (!recorded || items.some(item => item.id === pending.id));
  if (state.checking || (!message && !recover)) return null;
  const kind = recover ? "uncertain" : !ready && scene === 0 ? "model" : scene === 4 ? "blocked" : "storage";
  return <SendNotice kind={kind} fullscreen={fullscreen}
    onAction={recover && pending ? () => {
      if (onDraft(take(pending, recorded))) change(pid, { pending: undefined, hint: "原文已找回，未重新发送。按 Ctrl + Z 可撤销。" });
    } : kind === "storage" ? undefined : onTerminal}
    onClose={() => change(pid, message ? { message: "" } : { pending: undefined, hint: "" })} />;
}

/** 在原有终端上方放置可收起的体验说明，不遮挡输入和菜单。 */
export function Guide({ pid, hasInput, onDraft }: InputProps & { hasInput: boolean }) {
  const state = useSession(pid);
  const [collapsed, setCollapsed] = useState(false);
  /** 示例也经过原输入框的追加和撤销，切换场景不覆盖用户草稿。 */
  function fill() {
    onDraft(take(example(sessions.get(pid)?.scene === 7 ? "按名称、路径和项目备注一起搜索。" : sample), false));
  }
  useEffect(() => {
    if (!state || state.hint || hasInput || state.scene !== 0) return;
    const id = requestAnimationFrame(fill);
    return () => cancelAnimationFrame(id);
  }, [pid]);
  if (!state) return null;
  const { scene, hint, checking } = state;
  return <section className="cf-recovery-guide" aria-label="发送保护体验引导" data-blocked={!!state.message}>
    <div className="cf-recovery-row">
      <button type="button" aria-label="发送保护预览" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        <FlaskConical size={15} /><span>发送保护预览</span>{collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
      {!collapsed && <>
        <select disabled={checking} aria-label="体验场景" value={scene} onChange={event => select(pid, Number(event.target.value))}>
          {scenes.map(([name], i) => <option key={i} value={i}>{i + 1} / {scenes.length}　{name}</option>)}
        </select>
        <button type="button" className="cf-recovery-next" title="下一项" disabled={checking} onClick={() => select(pid, (scene + 1) % scenes.length)}>下一项<ChevronRight size={14} /></button>
        <p aria-live="polite">{hint || scenes[scene][1]}</p>
        <button type="button" className="cf-recovery-fill" disabled={checking} onClick={fill}>{hasInput ? "追加示例" : "填入示例"}</button>
        <button type="button" title="重置场景并补充示例，保留你的输入和记录" aria-label="重置示例" disabled={checking} onClick={() => {
          try { seed(); select(pid, 0); if (!hasInput) fill(); } catch { change(pid, { hint: "示例保存失败，输入已保留。" }); }
        }}><RotateCcw size={14} /></button>
      </>}
    </div>
  </section>;
}

/** 使用原有的新建代理入口打开一次体验会话。 */
export function mount() {
  document.title = "CodexFlow · 发送保护与暂存预览";
  const root = document.getElementById("root")!;
  /** 按钮由应用初始化后异步挂载。 */
  function start() {
    const button = root.querySelector<HTMLButtonElement>('[data-capture-group="tabs"] button[aria-label="新建代理"]');
    if (!button || button.disabled) return;
    observer.disconnect();
    if (!root.querySelector('[data-capture-group="terminal"]')) button.click();
  }
  const observer = new MutationObserver(start);
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  start();
}
