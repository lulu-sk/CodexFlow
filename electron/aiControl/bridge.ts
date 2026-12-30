// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../agentSessions/shared/crypto";
import { inspectWorktreeRemovalPathAsync } from "../git/worktreeMetaResolve";
import { claudeDecision, claudeInput, type Interaction } from "./interaction";
import type { Answer, CompletionPlan, InputKind, SessionInfo, StartupCheck, WorkspaceAgent } from "./protocol";
import { hasEvents, parseControl, type ControlAction, type ControlOffer, type ControlRequest, type ControlResult, type Delivery, type TurnSignal } from "./protocol";

type Binding = {
  ptyId: string;
  child: boolean;
  provider?: string;
  support: SessionInfo["input"];
  input?: Interaction & { id: string; finish?: (response?: unknown) => void };
  hinted: boolean;
  turn?: number;
  lastTurn?: number;
  ended?: { at: number; state: "done" | "failed" | "interrupted"; text: string };
  latest?: { startedAt: number; completedAt: number; preview: string | null };
  queue?: (Delivery | QueuedSend)[];
  retry?: NodeJS.Timeout;
  sending?: boolean;
  startup?: StartupCheck;
  awaiting?: { manual: boolean; watch?: Watch; timer: NodeJS.Timeout };
  receipts?: Map<string, { result: ControlResult; until: number; turn?: number }>;
  tabId?: string;
  running?: Map<string, { task: Promise<ControlResult>; turn?: number }>;
  requests?: number;
  removalReviews?: Map<string, string>;
  removals?: Map<string, { turn?: number; path: string; result: ControlResult; until: number }>;
};
type Pending = ControlOffer & { request: ControlRequest; origin?: string; owner?: number; attached?: Set<number>; watch?: Watch; submitted?: boolean;
  preempted?: boolean; cancelledTabs?: Set<string>; timer: NodeJS.Timeout; finish: (result: ControlResult) => void };
type Watch = CompletionPlan & { source: Binding; target: Binding; tabId: string; label: string; reserved?: boolean };
type QueuedSend = { op: "queuedSend"; source: Binding; action: Extract<ControlAction, { op: "send" }>; result: ControlResult; requested: number; receipt?: ControlResult };

/** 部分成功或结果未知也不能自动重做，明确未发送才允许重试。 */
function replayable(result: ControlResult) {
  return result.state !== "candidates" && (result.ok || result.state === "unknown" || "sessions" in result || "reused" in result);
}

/** 普通回车由引擎处理。新订阅必须等下一轮，才不会把旧任务的结果当成新答复。 */
function busyInput(target: Binding, action: QueuedSend["action"]) {
  if (action.timing !== "now" || target.input || hasEvents(action)) return;
  switch (target.provider) {
    case "codex": return "steer-or-queue";
    case "claude": return "between-tools-or-queue";
    case "gemini": return "queue-unless-steering-enabled";
    case "grok": return "queue";
  }
}

/** 只去掉已知的模型信息首行，保留正文、引用和换行，过滤终端控制字符。 */
function replyBody(value: string): string {
  const text = value.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ");
  if (!text.startsWith(">")) return text;
  const header = text.split("\n", 1)[0];
  if (!/^> *(?:\p{Extended_Pictographic}\uFE0F? *)?\*{0,2}(?:模型[：:] *)?(?:GPT|Codex|Claude|Haiku|Sonnet|Opus|Gemini|Grok)/iu.test(header)) return text;
  const fields = header.split(/ *[·|｜] */);
  // 只认以知识截止信息结尾的模型元数据，保留带分隔符的普通引用。
  if (fields.length < 3 || !/^(?:知识截止|knowledge cutoff|\d{4}-\d{2}\*{0,2}$)/i.test(fields[fields.length - 1])) return text;
  for (const field of fields.slice(1, -1)) {
    if (!/^(?:\p{L}[\p{L} ]{0,30}(?:[:： ] *|(?=未知)))?(?:\d+|未知|unknown|—)$/iu.test(field)) return text;
  }
  return text.slice(header.length).replace(/^\n+/, "");
}

/** 问题和审批分别授权。 */
function inputMode(row: Watch, kind: InputKind) {
  return kind === "approval" ? row.onApproval : row.onQuestion;
}

/** 每个应用进程只监听自己的本地管道，每个终端独立授权。 */
export class ControlBridge {
  private sessions = new Map<string, Binding>();
  private pending = new Map<string, Pending>();
  private late = new Map<string, { owner: number; result: ControlResult }>();
  private watches = new Set<Watch>();
  private requests = 0;
  private server?: ReturnType<typeof createServer>;
  private address?: Promise<string>;

  constructor(private live: (ptyId: string) => boolean, private offer: (offer: ControlOffer) => void,
    private linksChanged?: (ids: string[]) => void) {}

  /** 只公开已接入的终端编号，凭据和对话内容留在主进程。 */
  linkedPtyIds(): string[] {
    return Array.from(this.sessions.values(), session => session.ptyId).filter(this.live);
  }

  /** 仅在启动受支持的引擎时监听，不开放网络端口。 */
  private listen(): Promise<string> {
    const name = "cf-" + randomUUID();
    const address = process.platform === "win32" ? "\\\\.\\pipe\\" + name : join(tmpdir(), name);
    const server = this.server = createServer(socket => this.receive(socket));
    // 先识别命令再限制耗时请求，给取消、回答和中断留出连接。
    server.maxConnections = 128;
    return new Promise((resolve, reject) => {
      server.on("error", error => {
        if (this.server === server) this.stop();
        reject(error);
      });
      server.listen(address, () => resolve(address));
      server.unref();
    });
  }

  /** 授权只进本次子进程环境，创建终端失败或中途关闭开关时不生效。 */
  async prepare(child: boolean, provider?: string) {
    const address = await (this.address ??= this.listen());
    const server = this.server;
    const secret = randomBytes(32).toString("hex");
    const support = provider === "codex" ? "codex-menu"
      : provider === "gemini" ? "gemini-menu" : provider === "claude" || provider === "grok" ? "events-only" : "none";
    const session: Binding = { ptyId: "", child, provider, support, hinted: false };
    return {
      link: secret + address,
      markHinted: (claudeHook = false) => {
        session.hinted = true;
        if (provider === "claude" && claudeHook) session.support = "claude-hook";
      },
      bind: (ptyId: string, directory?: string) => {
        session.ptyId = ptyId;
        if (child && directory !== undefined) session.startup = { directory };
        if (!server || server !== this.server || !this.live(ptyId)) return;
        this.sessions.set(secret, session);
        this.linksChanged?.(this.linkedPtyIds());
      },
    };
  }

  /** 先验证凭据，再分块接收一条完整请求，避免反复扫描长正文。 */
  private receive(socket: Socket) {
    let secret = "";
    const parts: string[] = [];
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (secret.length < 64) {
        const needed = 64 - secret.length;
        secret += chunk.slice(0, needed);
        if (secret.length < 64) return;
        chunk = chunk.slice(needed);
      }
      const session = this.sessions.get(secret);
      if (!session || !this.live(session.ptyId)) return socket.destroy();
      const end = chunk.indexOf("\n");
      if (end < 0) return void parts.push(chunk);
      parts.push(chunk.slice(0, end));
      socket.removeAllListeners("data");
      socket.setTimeout(0);
      void this.run(session, parts.join(""), socket).then(result => {
        if (!socket.destroyed) socket.end(JSON.stringify(result) + "\n");
      });
    });
  }

  /** 仅限制来自客户端的并发请求。回信、取消和回答不消耗普通请求名额。 */
  private async run(session: Binding, body: string, socket: Socket): Promise<ControlResult> {
    try {
      const args = JSON.parse(body);
      if (session.support === "claude-hook" && Array.isArray(args) && args[0] === "claude-input")
        return this.waitForClaude(session, args[1], socket);
      const action = parseControl(args, session.provider);
      if (typeof action === "string") return { ok: true, help: action };
      if (action.op === "cancel") return this.cancel(session, action.tabId);
      if (action.op === "answer") return this.answer(session, action);
      const urgent = action.op === "interrupt";
      if (this.requests >= (urgent ? 96 : 80) || (session.requests ?? 0) >= (urgent ? 20 : 16)) return { ok: false, error: "Too many requests" };
      this.requests++;
      session.requests = (session.requests ?? 0) + 1;
      try {
        return await this.execute(session, action, socket);
      } finally {
        this.requests--;
        session.requests--;
      }
    } catch (error) {
      return { ok: false, error: error instanceof SyntaxError ? "Invalid JSON. Use stdin with -" : String(error) };
    }
  }

  /** 不同请求可并行。同轮重复发送共用结果，跨轮仍在执行的操作不能重做。 */
  private async execute(session: Binding, action: ControlAction, socket: Socket): Promise<ControlResult> {
    const mutation = action.op === "resume" ? !action.query && !action.read : ["session", "workspace", "send", "terminal"].includes(action.op);
    const turn = session.turn ?? session.lastTurn;
    if (!mutation && action.op !== "delete") return this.perform(session, action, socket, turn);
    const key = action.op === "delete" ? "delete:" + action.target : sha256Hex(JSON.stringify(action));
    const running = session.running ??= new Map();
    const same = running.get(key);
    if (same) return action.op === "send" && same.turn === turn
      ? { ...await same.task, replay: true } : { ok: false, error: "Request in progress" };
    const receipts = session.receipts ??= new Map();
    const prior = receipts.get(key);
    if (prior && replayable(prior.result) && (prior.result.state === "queued" || prior.turn === turn && prior.until > Date.now())) {
      prior.turn = turn;
      return { ...prior.result, replay: true };
    }
    const task = this.perform(session, action, socket, turn);
    running.set(key, { task, turn });
    try {
      const result = await task;
      if (mutation && replayable(result)) {
        // 排队中的请求仍在执行，去重时间从实际投递开始，不能被后续回执挤掉。
        const now = Date.now();
        for (const [id, row] of receipts) {
          if (row.result.ok && row.result.state === "queued") continue;
          if (row.until <= now || id === key || !replayable(row.result)) receipts.delete(id);
        }
        receipts.set(key, { turn, result, until: Date.now() + 60_000 });
        if (receipts.size > 64) for (const [id, row] of receipts) {
          if (row.result.state !== "queued") receipts.delete(id);
          if (receipts.size <= 64) break;
        }
      }
      return result;
    } finally {
      running.delete(key);
    }
  }

  /** 权限、目标和回执按单个请求核对，不占用整个来源或窗口。 */
  private async perform(session: Binding, action: ControlAction, socket: Socket, turn?: number): Promise<ControlResult> {
    // 新工作树可以复用编号和路径。只有目录仍缺失或仅剩未登记的残留时才回放。
    const removal = action.op === "delete" && session.removals?.get(action.target);
    if (action.op === "delete" && removal && removal.turn === turn && removal.until > Date.now()) {
      const lastEnd = session.ended;
      const state = await inspectWorktreeRemovalPathAsync(removal.path);
      if (state === "missing" || (state === "present" && removal.result.leftover
        && await inspectWorktreeRemovalPathAsync(join(removal.path, ".git")) === "missing"))
        return { ...removal.result, replay: true };
      if (this.binding(session.ptyId) !== session || session.ended !== lastEnd) return { ok: false, error: "Session ended" };
      session.removals?.delete(action.target);
    }
    const ptyId = session.ptyId;
    const requested = Date.now();
    const approved = action.op === "send" && !hasEvents(action) || action.op === "latest"
      ? [...this.watches].filter(row => !row.reserved && row.source === session && row.continuous && (action.op === "latest" ? row.onComplete === "reply" : hasEvents(row, "reply"))) : [];
    const reviewedRemoval = action.op === "delete" && action.force && session.removalReviews?.get(action.target);
    let result = await this.dispatch(ptyId, { action, child: session.child, approvedTabs: approved.map(row => row.tabId),
      ...(reviewedRemoval && { reviewedRemoval }) });
    if (action.op === "delete") {
      const { worktreeIdentity, removedPath, ...receipt } = result;
      // 占用等失败不消耗核对记录。重试仍须通过同一工作树的状态核对。
      const deleted = receipt.ok && receipt.state === "deleted";
      if (deleted || typeof worktreeIdentity === "string" && worktreeIdentity !== session.removalReviews?.get(action.target))
        session.removalReviews?.delete(action.target);
      if (!socket.destroyed && typeof worktreeIdentity === "string" && (receipt.uncommitted || receipt.unmerged)) {
        const reviews = session.removalReviews ??= new Map<string, string>();
        reviews.set(action.target, worktreeIdentity);
        if (reviews.size > 64) reviews.delete(reviews.keys().next().value!);
      }
      if (deleted && typeof removedPath === "string" && removedPath) {
        const removals = session.removals ??= new Map();
        removals.set(action.target, { turn, path: removedPath, result: receipt, until: Date.now() + 60_000 });
        if (removals.size > 64) removals.delete(removals.keys().next().value!);
      }
      return receipt;
    }
    if (result.ok && result.reusedConsent && !approved.some(row => this.watches.has(row) && row.tabId === result.tabId && row.target === this.binding(String(result.recipient))))
      return { ok: false, error: "Subscription ended" };
    if (result.ok && (action.op === "latest" || action.op === "rename" || action.op === "close")) {
      const target = typeof result.recipient === "string" && this.binding(result.recipient);
      if (!target || (target === session && action.op !== "rename") || this.binding(ptyId) !== session || typeof result.tabId !== "string") return { ok: false, error: "Session ended" };
      if (action.op === "latest") return { ok: true, tabId: result.tabId, activeTurn: target.turn ?? null, latest: target.latest ?? null };
      if (result.tabId !== action.tabId) return { ok: false, error: "Tab changed" };
      return this.dispatch(target.ptyId, { child: true, action: { op: "editTab", tabId: action.tabId, name: action.op === "rename" ? action.name : undefined } }, ptyId);
    }
    if (result.ok && action.op === "interrupt") {
      const target = typeof result.recipient === "string" && this.binding(result.recipient);
      if (!target || target === session || !target.turn || target.turn > requested || target.turn !== result.startedAt)
        return { ok: false, error: "Turn changed or inactive" };
      for (const row of this.pending.values()) {
        const stop = row.request.action;
        if (row.ptyId === target.ptyId && stop.op === "stopTurn" && stop.startedAt === target.turn)
          return { ok: false, error: "Interrupt in progress" };
      }
      return this.dispatch(target.ptyId, { child: true, action: { op: "stopTurn", startedAt: target.turn } }, ptyId);
    }
    if (action.op === "resume") {
      const { recipient, label, expectedSessionId, ...receipt } = result;
      if (!result.ok || action.query || action.read || result.state === "candidates") return receipt;
      if ((result.state !== "opened" && result.state !== "reused") || typeof result.tabId !== "string" || action.title && action.scope)
        return { ok: false, error: "No unique session" };
      const tabId = result.tabId;
      if (typeof expectedSessionId !== "string" || !expectedSessionId.trim()) return { ok: false, error: "Missing session identity" };
      if (action.task) {
        // 与普通发消息共用空闲队列和订阅，不能把恢复前的上一轮当成任务回复。
        result = await this.route(session, { ...action, op: "send", tabId, text: action.task, timing: "idle" }, result, requested);
        if (!result.ok) result.tabId = tabId;
      } else {
        // 引擎退出后外层终端可能仍在运行，只有持有它的窗口能核对输入区。
        const target = typeof recipient === "string" && this.binding(recipient);
        if (!target || target === session || this.binding(ptyId) !== session) return { ok: false, tabId, error: "Session ended" };
        const verified = await this.dispatch(target.ptyId, { child: true, action: {
          op: "verifyResume", tabId, expectedSessionId, initial: result.state === "opened",
        } }, ptyId);
        if (!verified.ok) return { ok: false, tabId, error: verified.error };
        result = receipt;
      }
    }
    if (result.ok && (action.op === "send" || action.op === "watch" || action.op === "session" && (result.recipient || action.agent.task)))
      result = await this.route(session, action, result, requested);
    return result;
  }

  /** 请求和跨窗投递都由实际持有目标终端的窗口领取。 */
  private dispatch(ptyId: string, request: ControlRequest, origin?: string, watch?: Watch) {
    return new Promise<ControlResult>(resolve => {
      const id = randomUUID();
      // 领取前超时肯定没有写入，只有完成回传可留在原队首等窗口就绪。
      const { action } = request;
      const timer = setTimeout(() => finish(action.op === "deliver" && action.mode === "reply" && action.replyId
        ? { ok: false, deferred: true } : { ok: false, error: "No active owner window" }), 5000);
      /** 超时、撤权及页面回报共用一个完成入口。 */
      const finish = (result: ControlResult) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(pending.timer);
        resolve(result);
      };
      const pending: Pending = { id, ptyId, request, origin, watch, timer, finish };
      this.pending.set(id, pending);
      this.offer({ id, ptyId });
    });
  }

  /** 只在本实例仍有授权的引擎中查找，不能把普通终端作为收件人。 */
  private binding(ptyId: string) {
    if (this.live(ptyId)) for (const item of this.sessions.values()) if (item.ptyId === ptyId) return item;
  }

  /** 从创建终端起记录人工接手，即使首条任务稍后才到、窗口已换也不代按。 */
  userInput(ptyId: string, data: string) {
    const session = this.binding(ptyId);
    if (!session || /^\x1b\[<[\d;]+[Mm]$/.test(data)) return;
    if (session.startup) session.startup.manual = true;
    // 点击、滚动和选择文字均不代表接管，只有提交或中止才撤掉待开工的订阅。
    if (session.awaiting && !session.awaiting.manual && /^(?:\r\n?|\n|\x1b|\x03)$/.test(data)) this.abandonWait(session);
  }

  /** 按实际启动方式返回能力和轮次，拖出窗口时无需复制对话文本。 */
  sessionInfo(ptyId: string): SessionInfo | undefined {
    const session = this.binding(ptyId);
    if (!session) return;
    const busy = session.input || session.awaiting || session.sending || session.queue?.length || [...this.pending.values()].some(row => row.ptyId === ptyId || row.origin === ptyId);
    return { startedAt: session.turn, input: session.support, interrupt: session.provider === "codex" || session.provider === "claude",
      ...(busy && { busy: true as const }) };
  }

  /** 每个工作区启动即登记，策略只取已确认请求的原始序号，避免并行完成时错配。 */
  attach(id: string, owner: number, agent: WorkspaceAgent): Promise<ControlResult> | ControlResult {
    const row = this.pending.get(id);
    const action = row?.request.action;
    const source = row && this.binding(row.ptyId);
    const target = agent && this.binding(agent.recipient);
    if (!row || row.owner !== owner || !source || action?.op !== "workspace" || !target?.child || !Number.isInteger(agent.index)
      || !action.items[agent.index] || row.attached?.has(agent.index)) return { ok: false, error: "Invalid workspace subscription" };
    const plan = action.items[agent.index];
    if (plan.provider && plan.provider !== target.provider) return { ok: false, error: "Unexpected agent" };
    (row.attached ??= new Set()).add(agent.index);
    return this.route(source, { op: "session", agent: plan, ...plan },
      { ok: true, ...agent, batch: id, total: action.items.filter(item => item.task).length }, Date.now());
  }

  /** 只检查会唤醒其他引擎的边，阻止多方回传形成闭环。 */
  private createsLoop(source: Binding, target: Binding) {
    const seen = new Set([target]);
    for (const node of seen) {
      if (node === source) return true;
      for (const row of this.watches) if (row.source === node && hasEvents(row, "reply")) seen.add(row.target);
    }
    return false;
  }

  /** 确认后锁定真实终端，先登记再发消息，避免快速回复先于发送回执到达。 */
  private async route(source: Binding, action: Extract<ControlAction, { op: "send" | "watch" | "session" }>, result: ControlResult, requested: number, dequeued?: QueuedSend): Promise<ControlResult> {
    const { recipient, tabId, label } = result;
    const target = typeof recipient === "string" && this.binding(recipient);
    if (!target || source === target || this.binding(source.ptyId) !== source || typeof tabId !== "string" || typeof label !== "string")
      return { ok: false, tabId, error: "Expected a different live CodexFlow agent with control enabled" };
    target.tabId = tabId;
    if (action.op === "session" && action.agent.task) {
      if (!target.startup) return { ok: false, tabId, error: "Missing startup target" };
      const { agent, ...plan } = action;
      action = { ...plan, op: "send", tabId, text: agent.task!, timing: "idle" };
    }
    if (dequeued && result.reusedConsent && ![...this.watches].some(row => row.source === source && row.target === target
      && row.tabId === tabId && row.continuous && hasEvents(row, "reply"))) return { ok: false, error: "Subscription ended" };
    if (action.op === "watch" && !action.continuous && target.ended && target.ended.at > requested)
      return { ok: false, error: "Turn ended during confirmation. No subscription created" };
    const startup = action.op === "send" && target.startup;
    const native = action.op === "send" && !startup && target.turn && busyInput(target, action);
    if (action.op === "send" && !dequeued && (target.sending || target.awaiting || !native && (target.turn || target.queue?.length || target.retry))) {
      return this.enqueue(target, { op: "queuedSend", source, action, result, requested });
    }
    const { onComplete, onError, followUp, continuous } = action;
    const input = target.support;
    const onQuestion = input === "none" ? "none" : action.onQuestion;
    const onApproval = input === "none" ? "none" : action.onApproval;
    const modes = [onComplete, onError, onQuestion, onApproval];
    let watch: Watch | undefined;
    if (modes.some(mode => mode && mode !== "none")) {
      if (modes.includes("reply") && this.createsLoop(source, target)) return { ok: false, error: "Reply loop" };
      for (const row of this.watches) {
        if (row.source === source && row.target === target) return { ok: false, error: "Duplicate subscription" };
        if (input !== "events-only" && row.target === target && (input !== "gemini-menu" && row.onApproval === "reply" && onApproval === "reply" || row.onQuestion === "reply" && onQuestion === "reply"))
          return { ok: false, error: "Responder already subscribed" };
      }
      watch = { source, target, tabId, label: label.slice(0, 256), onComplete, onQuestion, onApproval, onError, followUp, continuous,
        reserved: action.op === "send" };
      this.watches.add(watch);
      if (action.op === "session" && target.ended && !target.turn) this.publishEnd(watch, target.ended);
      else if (target.input) this.publishInput(watch);
    } else if (action.op === "watch") return { ok: false, input, error: "No supported events for this agent" };
    if (action.op === "send") {
      target.sending = true;
      if (startup) {
        const receipt = dequeued?.receipt ?? { ok: true, tabId, state: "queued", onComplete, project: result.project, provider: result.provider };
        const item: QueuedSend = { op: "queuedSend", source, action, result, requested, receipt };
        const pending = this.sendFirst(target, item, { ...startup, batch: result.batch as string | undefined, total: result.total as number | undefined,
          verifySpeed: result.verifySpeed as StartupCheck["verifySpeed"] }, !!dequeued, watch);
        // 队列里的首发也必须持有发送锁，直到用户完成确认。
        if (dequeued) await pending;
        return receipt;
      }
      try {
        const activeTurn = native ? target.turn : undefined;
        const sent = await this.dispatch(target.ptyId, { child: true, action: { op: "deliver", mode: "send", tabId, text: action.text, label: "", activeTurn,
          ...(typeof result.expectedSessionId === "string" && { expectedSessionId: result.expectedSessionId, initial: result.state === "opened" }) } }, source.ptyId, watch);
        if (native && sent.ok) return { ok: true, tabId, state: "submitted", busyInput: native };
        if (!sent.ok) {
          if (watch) this.watches.delete(watch);
          // 只有窗口确认尚未写入时才能改为空闲投递，不能重试部分粘贴。
          if (sent.deferred && (sent.preempted || target.turn)) return this.enqueue(target, { op: "queuedSend", source,
            action: { ...action, timing: "idle" }, result, requested, receipt: dequeued?.receipt }, !!sent.preempted);
          return sent;
        }
      } finally {
        if (!dequeued) {
          target.sending = false;
          void this.flush(target);
        }
      }
    }
    return { ok: true, tabId, state: action.op === "send" ? "submitted" : action.op === "watch" ? "subscribed" : "opened", input, onComplete, onQuestion, onApproval, onError, continuous: watch?.continuous };
  }

  /** 等待用户期间只占目标队首。先保留订阅名额，首条真正提交后才允许回传。 */
  private async sendFirst(target: Binding, item: QueuedSend, startup: StartupCheck, dequeued: boolean, watch?: Watch) {
    const { source, action, result } = item;
    const delivery: Delivery = { op: "deliver", mode: "send", text: action.text, tabId: String(result.tabId), label: String(result.label),
      initial: true, startup, expectedSessionId: typeof result.expectedSessionId === "string" ? result.expectedSessionId : undefined };
    const sent = await this.dispatch(target.ptyId, { action: delivery, child: true }, source.ptyId, watch);
    // 首发失败也已创建了标签，不能让重试再开一个。
    this.updateReceipt(item, { ok: true, state: sent.ok ? "submitted" : sent.state === "unknown" ? "unknown" : "opened" });
    if (!sent.ok) {
      if (watch) this.watches.delete(watch);
      // 确认失败、撤权或部分写入后，后续任务不能跳过首条继续执行。
      if (target.startup) target.startup.manual = true;
      if (!sent.cancelled) this.notifyUnsent(item, sent);
      for (const queued of target.queue ?? []) if (queued.op === "queuedSend") this.notifyUnsent(queued);
      target.queue = target.queue?.filter(queued => queued.op !== "queuedSend");
    } else delete target.startup;
    if (!dequeued) {
      target.sending = false;
      void this.flush(target);
    }
  }

  /** 快速结束和正常结束共用同一套回传规则，只消费单轮订阅。 */
  private publishEnd(row: Watch, end: NonNullable<Binding["ended"]>) {
    if (row.reserved) return;
    if (!row.continuous) this.watches.delete(row);
    const failed = end.state !== "done";
    const mode = failed ? row.onError ?? (row.onComplete !== "none" ? "notify" : "none") : row.onComplete;
    if (mode && mode !== "none") this.publish(row, { op: "deliver", mode, event: end.state, text: end.text,
      label: row.label, followUp: failed ? undefined : row.followUp, failed });
  }

  /** 只给本次订阅的来源发事件。来源忙时沿用原有队列。 */
  private publish(row: Watch, action: Delivery) {
    if (row.reserved) return;
    action.fromTabId = row.tabId;
    if (action.mode === "notify") void this.dispatch(row.source.ptyId, { action, child: true });
    else {
      if (action.event !== "question" && action.event !== "approval") action.replyId = randomUUID();
      (row.source.queue ??= []).push(action);
      void this.flush(row.source);
    }
  }

  /** 等待输入不消费完成订阅。非交互通知没有可答编号。 */
  private publishInput(row: Watch) {
    const input = row.target.input;
    if (!input) return;
    const mode = inputMode(row, input.kind);
    if (mode && mode !== "none") this.publish(row, { op: "deliver", mode, event: input.kind,
      label: row.label, text: input.prompt, requestId: mode === "reply" ? input.id : undefined });
  }

  /** 纯提醒没有题号，也要按来源与目标撤回。任务结束时保留已经排队的结果。 */
  private discardDeliveries(source: Binding, expired: (item: Delivery) => boolean) {
    const head = source.queue?.[0];
    const removed = head?.op === "deliver" && !!head.replyId && expired(head);
    if (removed) this.clearRetry(source, head);
    if (source.queue?.length) source.queue = source.queue.filter(item => item.op !== "deliver" || !expired(item));
    for (const pending of this.pending.values()) {
      const action = pending.request.action;
      if (pending.ptyId === source.ptyId && action.op === "deliver" && expired(action))
        pending.finish({ ok: false, error: "Cancelled" });
    }
    if (removed) void this.flush(source);
  }

  /** 移除队首时撤掉同一条回复的计时和提示，不影响下一条。 */
  private clearRetry(session: Binding, action: Delivery) {
    clearTimeout(session.retry);
    session.retry = undefined;
    if (action.replyId) this.offer({ ptyId: session.ptyId, id: action.replyId, clearReply: true });
  }

  /** 人工处理、关闭或换题时同步撤回排队中和正在等待投递的旧题。 */
  private clearInput(target: Binding, response?: unknown) {
    for (const row of this.watches) if (row.target === target)
      this.discardDeliveries(row.source, item => item.fromTabId === row.tabId && (item.event === "question" || item.event === "approval"));
    const input = target.input;
    if (!input) return;
    target.input = undefined;
    for (const pending of this.pending.values()) {
      const action = pending.request.action;
      if (action.op === "respond" && action.answer.requestId === input.id)
        pending.finish({ ok: false, error: "Prompt expired" });
    }
    input.finish?.(response);
  }

  /** 只有授权的回答者才会让钩子等待，否则原生问题立即呈现。 */
  private waitForClaude(target: Binding, raw: string, socket: Socket): Promise<ControlResult> | ControlResult {
    const input = claudeInput(raw);
    if (!input || target.input) return { ok: true };
    const listeners = [...this.watches].filter(row => !row.reserved && row.target === target);
    const wait = listeners.some(row => inputMode(row, input.kind) === "reply");
    if (!wait) {
      for (const row of listeners) if (inputMode(row, input.kind) === "notify")
        this.publish(row, { op: "deliver", mode: "notify", event: input.kind, label: row.label, text: input.prompt });
      return { ok: true };
    }
    return new Promise(resolve => {
      const id = randomUUID();
      /** 钩子超时或中途断连时，过期回答不得作用于下一题。 */
      const expire = () => { if (target.input?.id === id) this.clearInput(target); };
      const timeout = setTimeout(expire, 120000);
      socket.once("close", expire);
      target.input = { ...input, id, finish: response => {
        clearTimeout(timeout);
        socket.off("close", expire);
        resolve({ ok: true, response });
      } };
      for (const row of listeners) this.publishInput(row);
    });
  }

  /** 回答权绑定来源、目标和本题。Claude 回到原钩子，原生菜单在目标窗口再次核对题面。 */
  private async answer(source: Binding, answer: Answer): Promise<ControlResult> {
    const row = [...this.watches].find(item => !item.reserved && item.source === source && item.target.input?.id === answer.requestId);
    const input = row?.target.input;
    if (!row || !input || inputMode(row, input.kind) !== "reply" || this.binding(row.target.ptyId) !== row.target)
      return { ok: false, error: "No matching live request" };
    if (input.finish) {
      const response = claudeDecision(input, answer);
      if (!response) return { ok: false, error: "Answer does not match this prompt" };
      this.clearInput(row.target, response);
      return { ok: true, state: "answered" };
    }
    const startedAt = row.target.turn;
    if (!startedAt || (row.target.provider !== "codex" && row.target.provider !== "gemini") || [...this.pending.values()].some(p => p.ptyId === row.target.ptyId && p.request.action.op === "respond"))
      return { ok: false, error: "Turn not available" };
    const result = await this.dispatch(row.target.ptyId, { child: true, action: {
      op: "respond", startedAt, kind: input.kind, prompt: input.prompt, answer,
    } }, source.ptyId);
    if (result.ok && row.target.input === input) this.clearInput(row.target);
    return result;
  }

  /** 撤回尚未投递的消息，关闭或中断的来源不能再唤醒别的会话。 */
  private discardSends(source: Binding, tabId?: string) {
    for (const target of this.sessions.values()) {
      if (target.queue?.length) target.queue = target.queue.filter(item => {
        if (item.op !== "queuedSend" || item.source !== source || tabId && item.result.tabId !== tabId) return true;
        if (item.receipt) item.receipt.ok = false;
        return false;
      });
    }
  }

  /** 取消仅影响调用方与该标签的订阅，不能替其他会话取消。 */
  private cancel(source: Binding, tabId: string): ControlResult {
    for (const row of this.watches) {
      if (row.source !== source || row.tabId !== tabId) continue;
      if (row.target.input && inputMode(row, row.target.input.kind) === "reply") this.clearInput(row.target);
      this.watches.delete(row);
    }
    this.discardDeliveries(source, item => item.fromTabId === tabId);
    this.discardSends(source, tabId);
    for (const row of this.pending.values()) {
      const action = row.request.action;
      if (row.ptyId === source.ptyId && (action.op === "send" || action.op === "watch")) {
        if (action.tabId === tabId) row.finish({ ok: false, error: "Cancelled" });
        else if (!action.tabId) (row.cancelledTabs ??= new Set()).add(tabId);
      }
      if (row.origin === source.ptyId && action.op === "deliver" && action.tabId === tabId && !row.submitted)
        this.expire(row, "Cancelled");
    }
    return { ok: true, state: "cancelled" };
  }

  /** 回车与工作信号分开到达。仅暂停这个终端，手动接管或过期都不能沿用旧订阅。 */
  private endWait(target: Binding, started: boolean) {
    const pending = target.awaiting;
    if (!pending) return;
    clearTimeout(pending.timer);
    target.awaiting = undefined;
    const watch = pending.watch;
    if (!watch || !this.watches.has(watch)) return;
    if (started) watch.reserved = undefined;
    else {
      this.watches.delete(watch);
      void this.dispatch(watch.source.ptyId, { child: true, action: { op: "deliver", mode: "notify", event: "partial",
        fromTabId: watch.tabId, label: watch.label, text: "" } });
    }
  }

  /** 绑定真实回车。快速完成时按同步上报的请求编号认领，迟到的最终回执不重复绑定。 */
  private submitted(target: Binding, pending?: Pending, fallbackAt?: number) {
    if (pending) pending.submitted = true;
    else for (const row of this.pending.values()) {
      const action = row.request.action;
      if (row.ptyId === target.ptyId && !row.submitted && action.op === "deliver" && action.mode !== "notify"
        && !action.startup && !action.activeTurn) row.preempted = true;
    }
    const watch = pending?.watch;
    this.endWait(target, false);
    // 只有旧窗口缺少同步提交信号时，才按最终回执的时间补认已经开始的任务。
    if (fallbackAt && (target.turn ?? target.lastTurn ?? 0) >= fallbackAt) {
      if (watch && this.watches.has(watch)) {
        watch.reserved = undefined;
        if (target.input) this.publishInput(watch);
        else if (!target.turn && target.ended) this.publishEnd(watch, target.ended);
      }
      return;
    }
    const timer = setTimeout(() => {
      if (target.awaiting?.timer !== timer) return;
      this.abandonWait(target);
    }, 30_000);
    timer.unref();
    target.awaiting = { manual: !pending, watch, timer };
  }

  /** 未确认开工时不再自动写入下一条，保留用户输入并告知未发送的内容。 */
  private abandonWait(target: Binding) {
    const manual = target.awaiting?.manual;
    this.endWait(target, false);
    // 用户的本地命令可能不启动对话，到期只解除等待，保留回复和排队消息。
    if (!manual) this.stopQueue(target);
    void this.flush(target);
  }

  /** 停止后将已收到的回信留给用户，排队任务退回来源。 */
  private stopQueue(session: Binding) {
    const head = session.queue?.[0];
    if (head?.op === "deliver" && head.replyId) this.clearRetry(session, head);
    for (const item of session.queue ?? []) {
      if (item.op === "deliver") item.mode = "notify";
      else this.notifyUnsent(item);
    }
    session.queue = session.queue?.filter(item => item.op === "deliver");
  }

  /** 新开轮和替换旧轮都能接管等待中的投递。工作中只放行已有的原生插话。 */
  private beginTurn(session: Binding, at: number) {
    session.turn = at;
    // 引擎与宿主的时钟可能不同，只认回车之后首次通过轮次检查的开始信号。
    this.endWait(session, true);
    void this.flush(session);
  }

  /** 仅接受主进程核实的换轮，撤回旧问题，队列留到新轮结束。 */
  replaceTurn(ptyId: string, previous: number, next: number) {
    const session = this.binding(ptyId);
    if (!session || session.turn !== previous || next <= previous) return;
    session.lastTurn = previous;
    this.clearInput(session);
    this.beginTurn(session, next);
  }

  /** 同一主轮次可多次等待输入，但只结束一次。 */
  signal(ptyId: string, event: TurnSignal, owner?: number) {
    const session = this.binding(ptyId);
    if (!session || !event || !Number.isSafeInteger(event.startedAt) || event.startedAt <= 0) return;
    if (event.state === "submitted") {
      const row = event.requestId && this.pending.get(event.requestId);
      if (event.requestId && (!row || row.owner !== owner || row.ptyId !== ptyId || row.submitted
        || row.request.action.op !== "deliver" || row.request.action.mode === "notify" || row.request.action.activeTurn)) return;
      this.submitted(session, row || undefined);
      return;
    }
    if (event.state === "working") {
      if (session.startup) session.startup.manual = true;
      if (event.startedAt > (session.lastTurn ?? 0) && !session.turn) this.beginTurn(session, event.startedAt);
      return;
    }
    if (session.turn !== event.startedAt) return;
    if (event.state === "resumed" && (session.provider === "codex" || session.provider === "gemini")) return this.clearInput(session);
    if (event.state === "input") {
      if (event.kind !== "question" && event.kind !== "approval") return;
      if (session.support === "gemini-menu" && event.kind === "approval") this.clearInput(session);
      if ((session.support === "codex-menu" || session.support === "gemini-menu" && event.kind === "question")
        && typeof event.prompt === "string" && event.prompt && event.prompt.length <= 8192) {
        if (session.input?.prompt === event.prompt && session.input.kind === event.kind) return;
        this.clearInput(session);
        session.input = { id: randomUUID(), kind: event.kind, prompt: event.prompt };
        for (const row of this.watches) if (row.target === session) this.publishInput(row);
      } else if (!session.input && session.support !== "none" && session.support !== "claude-hook" && typeof event.preview === "string") {
        for (const row of this.watches) {
          const mode = inputMode(row, event.kind);
          if (row.target === session && mode && mode !== "none") this.publish(row, { op: "deliver", mode,
            label: row.label, event: event.kind, text: event.preview.slice(0, 2048) });
        }
      }
      return;
    }
    if (event.state !== "done" && event.state !== "failed" && event.state !== "interrupted") return;
    this.clearInput(session);
    session.lastTurn = session.turn;
    session.turn = undefined;
    const failed = event.state !== "done";
    const text = typeof event.preview === "string" ? replyBody(event.preview) : "";
    session.ended = { at: Date.now(), state: event.state, text };
    if (!failed) session.latest = { startedAt: event.startedAt, completedAt: session.ended.at, preview: text || null };
    // 来源中断时撤销代答权，保留已有的结果提醒。
    if (failed) {
      // 已被窗口领取但仍在等待输入框的回传也要撤销，防止用户中断后再次启动。
      for (const pending of this.pending.values()) {
        const action = pending.request.action;
        if (pending.submitted) continue;
        if (pending.origin === ptyId || !pending.origin && pending.ptyId === ptyId && action.op !== "deliver") {
          this.expire(pending, "Source stopped");
          continue;
        }
        if (pending.ptyId !== ptyId || action.op !== "deliver" || action.mode === "notify") continue;
        if (action.mode === "send") {
          this.expire(pending, "Target stopped");
          continue;
        }
        pending.finish({ ok: false, error: "Source stopped" });
        if (!action.requestId && !action.replyId) (session.queue ??= []).unshift(action);
      }
      this.discardSends(session);
      this.stopQueue(session);
      for (const row of this.watches) if (row.source === session) {
        if (row.target.input && inputMode(row, row.target.input.kind) === "reply") this.clearInput(row.target);
        if (row.continuous) {
          this.watches.delete(row);
          continue;
        }
        for (const key of ["onComplete", "onError", "onQuestion", "onApproval"] as const)
          if (row[key] === "reply") row[key] = "notify";
      }
    }
    for (const row of this.watches) if (row.target === session) this.publishEnd(row, session.ended);
    void this.flush(session);
  }

  /** 延迟投递失败时只通知用户，不把状态信息交给模型。 */
  private notifyUnsent(item: QueuedSend, sent?: ControlResult) {
    if (item.receipt?.state === "queued") item.receipt.ok = false;
    /** 撤权后等窗口回报是否写入，仍无法确认时只提醒核对。 */
    const notify = () => {
      if (sent?.ok || this.binding(item.source.ptyId) !== item.source) return;
      void this.dispatch(item.source.ptyId, { child: true, action: { op: "deliver", mode: "notify",
        event: sent?.state === "unknown" ? "unconfirmed" : "unsent", label: String(item.result.label), text: item.action.text } });
    };
    if (sent?.state === "unknown") setTimeout(notify, 1200).unref();
    else notify();
  }

  /** 只保存原消息和授权，实际投递时再订阅结果。 */
  private enqueue(target: Binding, item: QueuedSend, first = false): ControlResult {
    if ((target.queue?.length ?? 0) >= 32) return { ok: false, error: "Message queue full" };
    const queue = target.queue ??= [];
    if (first) queue.unshift(item);
    else queue.push(item);
    return item.receipt ??= { ok: true, state: "queued", tabId: item.result.tabId, onComplete: item.action.onComplete };
  }

  /** 撤回只能让未投递的消息重试，真正提交后保留短期回执。 */
  private updateReceipt(item: QueuedSend, sent: ControlResult) {
    if (!item.receipt || item.receipt === sent) return;
    Object.assign(item.receipt, sent);
    for (const row of item.source.receipts?.values() ?? []) if (row.result === item.receipt) {
      // 超时后仍可能收到真实回执，继续引用对应的结果。
      if (!sent.ok && sent.state === "unknown") row.result = sent;
      row.until = Date.now() + 60_000;
      break;
    }
  }

  /** 写入串行化。工作中只取能立即补充的消息，普通任务和回传保持原顺序。 */
  private async flush(session: Binding) {
    if (session.sending || session.awaiting || session.retry || !session.queue?.length || this.binding(session.ptyId) !== session) return;
    const index = session.turn ? session.queue.findIndex(item => !session.startup && item.op === "queuedSend" && busyInput(session, item.action)) : 0;
    if (index < 0) return;
    session.sending = true;
    try {
      const action = session.queue[index];
      // 等回执期间保留队首，取消或撤权直接移除，迟到的回执不能把它加回来。
      const reply = action.op === "deliver" && action.mode === "reply" && action.replyId;
      if (!reply) session.queue.splice(index, 1);
      if (action.op === "queuedSend") {
        const sent = await this.route(action.source, action.action, action.result, action.requested, action);
        this.updateReceipt(action, sent);
        if (!sent.ok) this.notifyUnsent(action, sent);
        return;
      }
      const sent = await this.dispatch(session.ptyId, { action, child: true });
      if (sent.preempted) {
        if (!reply) session.queue.unshift(action);
        return;
      }
      if (reply) {
        if (session.queue[0] !== action || action.mode !== "reply" || this.binding(session.ptyId) !== session) return;
        if (!sent.ok && sent.deferred === true && sent.state !== "unknown") {
          if (typeof sent.tabId === "string") action.tabId ??= sent.tabId;
          if (sent.reminded === true) action.reminded = true;
          session.retry = setTimeout(() => {
            session.retry = undefined;
            void this.flush(session);
          }, 1200);
          session.retry.unref();
        } else {
          session.queue.shift();
          if (action.tabId && sent.state !== "unknown") this.clearRetry(session, action);
        }
        return;
      }
      if (!sent.ok && action.requestId) for (const row of this.watches) {
        if (row.source === session && row.target.input?.id === action.requestId && row.target.input.finish)
          this.clearInput(row.target);
      }
    } finally {
      session.sending = false;
      void this.flush(session);
    }
  }

  /** 拖出窗口时，只有首个持有该终端的页面可以领取。 */
  claim(id: string, owner: number): ControlRequest | undefined {
    const row = this.pending.get(id);
    if (!row || row.owner !== undefined || !this.live(row.ptyId)) return;
    row.owner = owner;
    clearTimeout(row.timer);
    const { action } = row.request;
    if (action.op === "deliver" && action.startup && this.binding(row.ptyId)?.startup?.manual) action.startup.manual = true;
    const timeout = action.op === "editTab" ? 5000 : action.op === "deliver" && !action.startup || action.op === "verifyResume" ? 60000 : 41 * 60000;
    row.timer = setTimeout(() => this.expire(row, "Timed out"), timeout);
    return row.request;
  }

  /** 失效只影响该请求。已领取的写入可能部分成功，迟到回执只能更新原结果。 */
  private expire(row: Pending, error: string) {
    const { id, owner, request: { action } } = row;
    if (owner === undefined || action.op !== "deliver" || action.mode === "notify") {
      const changed = owner !== undefined && (["session", "workspace", "terminal", "delete", "reset", "merge", "editTab", "respond", "stopTurn", "remark"].includes(action.op)
        || action.op === "resume" && !action.read && !action.query || action.op === "setup" && action.change
        || (action.op === "build" || action.op === "run") && action.save);
      return row.finish({ ok: false, error, ...(changed && { state: "unknown" }) });
    }
    const result = { ok: false, state: "unknown", tabId: action.tabId, error: "Delivery result unknown. Do not resend." };
    this.late.set(id, { owner, result });
    setTimeout(() => this.late.delete(id), 60_000).unref();
    row.finish(result);
    if (action.replyId) void this.dispatch(row.ptyId, { child: true, action: { ...action, mode: "notify", event: "partial" } });
  }

  /** 页面重载会复用窗口编号，旧页面领过的请求不能留给新页面执行。 */
  releaseOwner(owner: number) {
    for (const row of this.pending.values()) if (row.owner === owner) this.expire(row, "Window closed");
  }

  /** 在异步准备或用户确认之后再次检查授权。 */
  valid(id: string, owner: number, tabId?: string): boolean {
    const row = this.pending.get(id);
    if (row?.owner !== owner || row.preempted || !this.live(row.ptyId)) return false;
    if (tabId && row.cancelledTabs?.has(tabId)) return false;
    return true;
  }

  /** 普通请求不能用于删除，强删还必须匹配本会话回报过的风险。 */
  validRemoval(id: string, owner: number, forceIdentity?: string): boolean {
    const request = this.pending.get(id)?.request;
    return request?.action.op === "delete" && this.valid(id, owner)
      && (forceIdentity === undefined || request.action.force === true && request.reviewedRemoval === forceIdentity);
  }

  /** 仅接收领取窗口的回执。 */
  finish(id: string, owner: number, result: ControlResult) {
    const row = this.pending.get(id);
    if (typeof result?.ok !== "boolean") return;
    if (row?.owner === owner) {
      if (typeof result.tabId === "string" && row.cancelledTabs?.has(result.tabId)) return row.finish({ ok: false, error: "Cancelled" });
      if (row.preempted && !row.submitted && !result.ok && result.state !== "unknown")
        return row.finish({ ok: false, deferred: true, preempted: true });
      const action = row.request.action;
      if (result.ok && !row.submitted && action.op === "deliver" && action.mode !== "notify" && !action.activeTurn) {
        const target = this.binding(row.ptyId);
        if (target && typeof result.submittedAt === "number") this.submitted(target, row, result.submittedAt);
        else if (row.watch) row.watch.reserved = undefined;
      }
      return row.finish(result);
    }
    const late = this.late.get(id);
    if (late?.owner !== owner) return;
    this.late.delete(id);
    if (result.ok) {
      delete late.result.error;
      late.result.ok = true;
      late.result.state = "submitted";
    } else if (result.state !== "unknown") Object.assign(late.result, { state: "unsent", error: "Not sent" });
  }

  /** 只有仍有效且没有原生提示的终端才需要输入框补充说明。 */
  needsHint(ptyId: string) {
    return this.live(ptyId) && [...this.sessions.values()].some(s => s.ptyId === ptyId && !s.hinted);
  }

  /** 终端退出时销毁凭据，即便其子进程仍在运行。 */
  revoke(ptyId: string) {
    for (const [key, session] of this.sessions) if (session.ptyId === ptyId) {
      // 来源退出只结束订阅和未决交互，已经完成的回复归接收方队列所有。
      this.clearInput(session);
      if (session.tabId) for (const source of this.sessions.values()) {
        for (const [id, row] of source.receipts ?? []) if (row.result.tabId === session.tabId) source.receipts?.delete(id);
      }
      for (const row of this.watches) {
        if (row.target === session) this.watches.delete(row);
        else if (row.source === session) this.cancel(session, row.tabId);
      }
      clearTimeout(session.retry);
      clearTimeout(session.awaiting?.timer);
      this.discardSends(session);
      for (const item of session.queue ?? []) if (item.op === "queuedSend") this.notifyUnsent(item);
      this.sessions.delete(key);
      this.linksChanged?.(this.linkedPtyIds());
    }
    for (const row of this.pending.values()) {
      if (row.ptyId !== ptyId && row.origin !== ptyId) continue;
      const action = row.request.action;
      // 终端退出不等于标签已关闭。仅对此操作保留目标窗口的真实回执。
      if (row.ptyId === ptyId && row.owner !== undefined && action.op === "editTab" && !action.name) continue;
      this.expire(row, "Session ended");
    }
  }

  /** 关闭开关同时撤销所有旧授权，重新开启也不恢复。 */
  stop() {
    this.server?.close();
    this.server = this.address = undefined;
    for (const session of this.sessions.values()) {
      clearTimeout(session.retry);
      clearTimeout(session.awaiting?.timer);
      this.clearInput(session);
    }
    if (this.sessions.size) {
      this.sessions.clear();
      this.linksChanged?.([]);
    }
    this.watches.clear();
    this.late.clear();
    for (const row of this.pending.values()) row.finish({ ok: false, error: "Disabled" });
  }
}
