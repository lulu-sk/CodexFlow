// SPDX-License-Identifier: Apache-2.0
import { pageEvents, quietTask, replacesActiveTurn, taskStep, type PageEvent, type TaskEvent, type TrayTask } from "./trayState";
import { sha256Hex } from "./agentSessions/shared/crypto";
import { uncToWsl } from "./wsl";
import { findBestMatchingDirKeyScope, normalizeDirKeyScopeValue } from "./agentSessions/shared/path";
import type { IndexedHistoryRecoveryItem } from "./historyListRecovery";

export type Notice = {
  providerId?: string; tabId?: string; threadId?: string; turnId?: string; eventId?: string;
  timestamp?: string; notificationKind?: string; completionKind?: string | null; hookEventName?: string;
  agentId?: string; agentType?: string; transcriptPath?: string; cwd?: string; preview?: string; envLabel?: string;
};
export type IndexedTurnItem = IndexedHistoryRecoveryItem & { projectHash?: string; date?: number; dirKey?: string; codexRelationship?: { kind?: string } };
type Item = IndexedTurnItem;
type Input = { text: string; at: number; through?: number; turnId?: string };
type Proof = { session: string; file: string; key: string; turnId?: string };
type Turn = {
  start: number; end?: number; prompts: Map<string, Prompt>; conflicts: Set<string>;
  reading: number; versions: Map<string, { date: number; offset?: number }>; proofs: Map<string, Proof>; confirmed?: string; nativeId?: string; receivedStart?: boolean; last?: Notice; lastAt?: number;
};
type Prompt = { key: string; at: number; conflict?: boolean; excludedSessions?: Set<string> };
type Terminal = {
  tray: TrayTask;
  id: string; tab: string; provider: string; paths: string[]; owner?: number; session?: string;
  hashes: string[]; prepared?: Prompt; name?: string; turn?: Turn; queue: Notice[]; seen: Set<string>; retired: Set<string>;
};
type Pending = { event: Notice; candidates: Map<Terminal, Turn>; expires: number };
type Delivery = Notice & { tray?: TrayTask;  ptyId: string; startedAt?: number; binding?: string; restore?: boolean; finishedAt?: number; outcome?: TrayTask["outcome"] };
const PENDING_MS = 120_000;
const PREPARE_MS = 10_000;

/** 已提交的轮次在结束后仍可短暂等待索引补齐。 */
function waitingForHistory(turn: Turn | undefined, now: number) {
  return !!turn?.prompts.size && !turn.confirmed && (!turn.end || now - turn.end < PENDING_MS);
}

/** 两种 WSL 共享名指向同一文件，发行版及 Linux 文件名大小写仍需区分。 */
function historyFileKey(file: string) {
  const info = uncToWsl(file.replace(/\//g, "\\"));
  return info ? "wsl:" + info.distro.toLowerCase() + info.wslPath : normalizeDirKeyScopeValue(file);
}

/** 只在内存保留完整输入的摘要，忽略终端换行格式差异。 */
function digest(text: string) {
  return sha256Hex(text.trim().replace(/\r\n/g, "\n"));
}

/** 限制无界增长的事件编号集合。 */
function remember(set: Set<string>, key: string) {
  set.add(key);
  if (set.size > 64) set.delete(set.values().next().value!);
}

/** 同一个终端跨窗口共享轮次，历史确认与完成消费相互独立。 */
export class SessionOwnership {
  private readonly live = new Map<string, Terminal>();
  private pending: Pending[] = [];
  private readonly reads = new Map<string, Promise<Input | undefined>>();
  constructor(private readonly send: (owner: number, message: Delivery) => void, private readonly changed?: () => void,
    private readonly replaceTurn?: (id: string, previous: number, next: number) => void) {}

  /** 每个标签只保留当前轮。页面换手期间也从这里读取。 */
  tasks() {
    return Array.from(this.live.values(), t => quietTask(t.tray));
  }

  /** 全部语义事件串行落入同一份状态，页面不写回等待、失败或未读快照。 */
  private step(t: Terminal, event: TaskEvent, turn = t.tray.turn) {
    const next = taskStep(t.tray, event, turn, Date.now());
    if (!next) this.live.delete(t.id);
    else if (next === t.tray) return;
    else {
      const previous = t.tray;
      t.tray = next;
      if (replacesActiveTurn(previous, next)) this.replaceTurn?.(t.id, previous.turn, next.turn);
    }
    this.changed?.();
  }

  /** 仅由成功创建终端的主进程登记，启动编号优先于页面快照。 */
  open(id: string, tab: string, provider: string, paths: string[], owner: number, session?: string, hashes: string[] = []) {
    if (!tab || !id) return;
    this.live.set(id, { id, tab, provider, hashes, paths: paths.map(normalizeDirKeyScopeValue).filter(Boolean),
      owner, session, tray: { tab, provider, session: session || "", project: "", name: "", state: "idle", turn: 0, at: 0, running: false, unread: 0 }, queue: [], seen: new Set(), retired: new Set() });
  }

  /** 退出时清除事件，不能把多候选事件转给剩下的终端。 */
  close(id: string) {
    const terminal = this.live.get(id);
    if (!terminal) return;
    this.step(terminal, "close");
    this.retire(terminal);
  }

  /** 移除已失效的轮次，不连带删除同批次其他终端等待的事件。 */
  private retire(t: Terminal) {
    t.queue.length = 0;
    const now = Date.now();
    this.pending = this.pending.filter(p => {
      p.candidates.delete(t);
      return p.expires >= now && p.candidates.size > 0;
    });
  }

  /** 页面销毁时终端仍可移回主窗口，交接期间暂存已确认事件。 */
  releaseWindow(owner: number) {
    for (const t of this.live.values()) if (t.owner === owner) {
      this.step(t, "reload");
      t.owner = undefined;
    }
  }

  /** 摘要只提供名称和秒表。重载后的空页面不能抹掉任何任务。 */
  rememberTray(owner: number, tasks: Map<string, TrayTask>) {
    for (const t of this.live.values()) if (t.owner === owner) {
      const row = tasks.get(t.tab);
      if (!row) continue;
      // 静音跟随标签，换轮瞬间的摘要也要生效。
      t.tray = { ...t.tray, muted: row.muted };
      if (row.turn !== t.tray.turn) continue;
      t.tray = { ...taskStep(t.tray, "clock", row.turn, row.at, row)!, name: row.name, project: row.project,
        session: row.session || t.session || t.tray.session };
    }
  }

  /** 编辑请求只绑定当前窗口拥有的终端和主会话。 */
  draftTarget(id: string, owner: number, provider: string) {
    const t = this.live.get(id);
    if (t?.owner === owner && t.provider === provider) return { tab: t.tab, session: t.session };
  }

  /** 通知被点击时才查询当前窗口。 */
  owner(tab: string) {
    return [...this.live.values()].find(t => t.tab === tab)?.owner;
  }

  /** 已打开的独立窗口也要收到对应历史正文的增量刷新。 */
  historyOwners(item: IndexedTurnItem) {
    const owners = new Set<number>();
    for (const t of this.live.values()) {
      if (t.owner !== undefined && t.provider === item.providerId && t.session && (t.session === item.resumeId || t.session === item.id))
        owners.add(t.owner);
    }
    return owners;
  }

  /** 移交期间只保存已判定归属的少量事件。 */
  private deliver(t: Terminal, event: Notice, extra?: Partial<Delivery>) {
    if (t.owner === undefined) {
      if (!extra) {
        if (t.queue.length >= 12) t.queue.shift();
        t.queue.push(event);
      }
      return;
    }
    this.send(t.owner, { ...event, tabId: t.tab, providerId: t.provider, ptyId: t.id, startedAt: t.turn?.start, ...extra });
  }

  /** 页面只可上报自己持有的终端，旧页面迟到的结束请求无效。 */
  action(owner: number, id: string, action: string, at: number, value?: string, name?: string) {
    const t = this.live.get(id);
    if (!t || (value !== undefined && (typeof value !== "string" || value.length > 65536))) return false;
    if (action === "attach") {
      if (t.owner !== undefined && t.owner !== owner) return false;
      if (value && value.length <= 512) t.session ||= value;
      if (typeof name === "string") t.name = name.slice(0, 256);
      t.owner = owner;
      const turn = t.turn;
      this.step(t, "attach");
      this.deliver(t, {}, { restore: true, tray: t.tray, binding: turn?.confirmed, finishedAt: turn?.end, outcome: t.tray.outcome });
      const queue = t.queue.splice(0);
      if (turn?.last && !turn.end && !queue.includes(turn.last)) queue.push(turn.last);
      for (const event of queue) this.deliver(t, event);
      return true;
    }
    if (owner !== t.owner) return false;
    if (action === "release") {
      this.step(t, "release");
      t.owner = undefined;
      return true;
    }
    if (action === "tray") {
      if (at !== t.tray.turn || !pageEvents.includes(value as PageEvent)) return false;
      if ((value === "approval" || value === "question" || value === "resumed") && t.provider !== "codex") return false;
      this.step(t, value as PageEvent, at);
      return true;
    }
    if (!Number.isSafeInteger(at) || at <= 0 || at > Date.now() + 2000) return false;
    if (action === "prepare" && value?.trim()) {
      this.registerPrompt(t, { key: digest(value), at });
      return true;
    }
    if (action === "start") {
      if (t.turn && at <= t.turn.start) return false;
      this.startTurn(t, at, typeof name === "string" && name.length <= 512 ? name : undefined, value);
      return true;
    }
    const turn = t.turn;
    if (!turn || turn.start !== at) return false;
    if (action === "resume" && t.provider === "codex" && t.tray.outcome === "failed") {
      delete turn.end;
      this.step(t, "resume");
      return true;
    }
    if (turn.end) return false;
    if (action === "finish" || action === "cancel") {
      turn.end = Date.now();
      this.step(t, action === "finish" ? value === "unread" ? "finish" : "visible" : value === "failed" ? "fail" : "interrupt");
      delete turn.last;
      if (action === "cancel") turn.prompts.clear();
      return true;
    }
    if (action !== "append") return false;
    if (value?.trim()) this.registerPrompt(t, { key: digest(value), at: Date.now() }, turn);
    return true;
  }

  /** 保留输入时刻，跨标签的相同正文不能作为唯一归属证据。 */
  private registerPrompt(t: Terminal, prompt: Prompt, turn?: Turn) {
    const { key, at } = prompt;
    if (!turn) t.prepared = prompt;
    else if (turn.prompts.size >= 12) return;
    else if (!turn.prompts.has(key)) turn.prompts.set(key, prompt);
    const from = turn ? Math.min(turn.start, at) : at;
    const earliest = t.provider === "antigravity" ? Math.floor(from / 1000) * 1000 : from;
    const peers = [...this.live.values()].filter(peer => peer !== t && peer.provider === t.provider
      && peer.paths.some(p => t.paths.includes(p)));
    // 只有排除已确认轮次时才额外检查慢启动的同文提交，十秒过期不代表引擎已放弃它。
    const hasPrepared = peers.some(peer => peer.prepared?.key === key);
    for (const peer of peers) {
      // 对方可能在开始回执之前关闭，冲突须随待确认输入保留到开轮。
      const pending = peer.prepared;
      if (pending?.key === key && Math.abs(pending.at - at) <= PREPARE_MS) {
        pending.conflict = true;
        prompt.conflict = true;
      }
      const other = peer.turn;
      if (other?.prompts.has(key) && (!other.end || other.end >= earliest)) {
        if (other.confirmed && !hasPrepared) {
          // 只排除已确认的会话，防止对方关闭后迟到的同文记录被误领。
          const current = turn?.prompts.get(key) ?? prompt;
          (current.excludedSessions ??= new Set()).add(other.confirmed);
          continue;
        }
        other.conflicts.add(key);
        prompt.conflict = true;
      }
    }
    if (prompt.conflict) turn?.conflicts.add(key);
  }

  /** 按最具体的项目目录过滤，子目录项目不能被父项目抢走。 */
  private scope(provider: string, cwd?: string, direct?: Terminal) {
    const all = [...this.live.values()];
    const best = cwd && findBestMatchingDirKeyScope(cwd, all.flatMap(t => t.paths));
    return all.filter(t => t.provider === provider && (best ? t.paths.includes(best)
      : (!cwd || provider !== "codex") && (direct ? t === direct || t.paths.some(p => direct.paths.includes(p)) : !cwd)));
  }

  /** 接收五种已经解析的原生事件。未知会话独立等待，不借用任何标签。 */
  notify(event: Notice) {
    const provider = event.providerId || "codex";
    const direct = [...this.live.values()].find(t => t.tab === event.tabId && t.provider === provider);
    if (event.tabId && !direct) return;
    const peers = this.scope(provider, event.cwd, direct);
    const at = Date.parse(event.timestamp || "");
    const session = event.threadId?.trim();
    const sub = event.completionKind === "subagent" || event.hookEventName === "SubagentStop" || event.agentId;
    if (sub) {
      if (direct && peers.includes(direct) && !event.notificationKind) this.deliver(direct, { ...event, completionKind: "subagent" });
      return;
    }
    if (!direct && (provider === "codex" || peers.filter(t => !event.envLabel || t.name === event.envLabel).length !== 1)) return;
    const known = peers.filter(t => session && t.session === session);
    if (known.length > 1 || (!known.length && session && [...this.live.values()].some(t => t.provider === provider && t.session === session))) return;
    const eligible = peers.filter(t => t.turn && !t.turn.end && (!Number.isFinite(at) || t.turn.start <= at));
    if (known.length === 1) {
      this.forward(known[0], event);
      return;
    }
    // 仅当有候选且都排除了该会话时才丢弃，以免漏掉新标签恢复会话时早到的通知。
    if (session && eligible.length && eligible.every(t => [...t.turn!.prompts.values()].some(prompt => prompt.excludedSessions?.has(session)))) return;
    const target = direct || peers.find(t => !event.envLabel || t.name === event.envLabel);
    // 重复输入的冲突不会随另一方退出、完成而消失。无会话号的回执也不能越过冲突。
    const conflict = eligible.length > 1 || eligible.some(t => t.turn?.conflicts.size);
    if (target && !conflict && peers.includes(target) && (!eligible.length || eligible.includes(target))
      && (target.turn?.end || !target.turn?.confirmed || !session || target.turn.confirmed === session)) {
      this.forward(target, event);
      return;
    }
    if (!session || !Number.isFinite(at) || !eligible.length) return;
    this.pending = this.pending.filter(p => p.expires >= Date.now());
    if (this.pending.length >= 128) this.pending.shift();
    this.pending.push({ event, candidates: new Map(eligible.map(t => [t, t.turn!])), expires: Date.now() + PENDING_MS });
  }

  /** 页面开始与原生换轮只消费一次待确认输入，历史可能早于开始回调写入。 */
  private startTurn(t: Terminal, start: number, nativeId?: string, value?: string): Turn {
    if (t.turn?.nativeId) remember(t.retired, t.turn.nativeId);
    this.retire(t);
    this.step(t, "start", start);
    const turn: Turn = { start, nativeId, reading: 0, prompts: new Map(), conflicts: new Set(), versions: new Map(), proofs: new Map() };
    t.turn = turn;
    const prepared = t.prepared;
    delete t.prepared;
    if (value?.trim()) this.registerPrompt(t, { key: digest(value), at: start }, turn);
    else if (prepared && start >= prepared.at && start - prepared.at <= PREPARE_MS)
      this.registerPrompt(t, prepared, turn);
    return turn;
  }

  /** 拒绝已处理轮次、过期回执和重复文件事件。 */
  private forward(t: Terminal, event: Notice) {
    let turn = t.turn;
    const at = Date.parse(event.timestamp || "");
    const start = event.notificationKind === "started";
    if ((event.eventId && t.seen.has(event.eventId)) || (event.turnId && t.retired.has(event.turnId))) return;
    // 移交窗口期间没有页面建立首轮计时，按原生起点回放，避免排队时间被算成事件延迟。
    if (!turn && start && t.owner === undefined && Number.isFinite(at) && at > 0 && at <= Date.now() + 2000 && !event.agentType) {
      turn = this.startTurn(t, at, event.turnId);
    }
    if (turn?.end && event.turnId && event.turnId === turn.nativeId) return;
    if (turn && (at < turn.start || at < (turn.lastAt || 0))) return;
    if (turn?.end) {
      if (!(at > turn.end)) return;
      // Claude 提交钩子可能拒绝，快速回复的 Stop 又可能早于轮询。只转交本轮候选，由页面确认后登记计时。
      if (t.provider === "claude" && t.owner !== undefined) {
        if (event.agentType || at > Date.now() + 2000) return;
        const submittedAt = t.prepared?.at;
        if (!start && (event.notificationKind || !submittedAt || submittedAt <= turn.end || at < submittedAt)) return;
        if (event.eventId) remember(t.seen, event.eventId);
        this.deliver(t, event, { startedAt: submittedAt });
        return;
      }
      if (!start) return;
    }
    if (turn) {
      if (turn.nativeId && event.turnId && turn.nativeId !== event.turnId && !start) return;
      // 无轮次号时只认新的主请求，工具回传不会产生 started。
      const freshPrompt = !event.turnId && !turn.nativeId && (t.provider === "claude" || t.provider === "antigravity")
        && at > (turn.lastAt ?? turn.start) && (turn.receivedStart || t.tray?.state === "notice" || t.queue.some(e => e.notificationKind === "attention"));
      if (start && (turn.end || freshPrompt || turn.nativeId && event.turnId && turn.nativeId !== event.turnId)) {
        if (!Number.isFinite(at) || at <= turn.start || at > Date.now() + 2000 || event.agentType) return;
        turn = this.startTurn(t, at, event.turnId);
      }
      if (start) turn.receivedStart = true;
      if (event.turnId) turn.nativeId = event.turnId;
      if (Number.isFinite(at)) turn.lastAt = at;
      if (!event.notificationKind || start) turn.last = event;
    }
    if (event.eventId) remember(t.seen, event.eventId);
    this.deliver(t, event);
  }

  /** 没有标签等待关联时，索引器无需解析本轮输入。 */
  needsTurnInput(provider: string) {
    const now = Date.now();
    for (const t of this.live.values()) {
      if (t.provider === provider && waitingForHistory(t.turn, now)) return true;
    }
    return false;
  }

  /** 只读取有本轮提交且尚未确认的项目增量，整批核对后再写回。 */
  async observe(items: readonly Item[], read: (item: Item, cursor: { offset?: number }) => Promise<Input | undefined>) {
    const now = Date.now();
    const waiting = [...this.live.values()].filter(t => waitingForHistory(t.turn, now));
    if (!waiting.length) return;
    const batch = new Map<Terminal, Turn>();
    let overflow = false;
    const work: Promise<void>[] = [];
    for (const item of items) {
      const session = item.resumeId || (item.providerId === "codex" ? item.id : undefined);
      if (!session || !item.providerId || !item.filePath || !item.dirKey || item.codexRelationship?.kind === "subagent") continue;
      if (!waiting.some(t => t.provider === item.providerId && Number(item.date) >= t.turn!.start - 2000)) continue;
      const peers = this.scope(item.providerId, item.dirKey);
      if (!peers.length && item.providerId === "gemini" && item.projectHash)
        peers.push(...[...this.live.values()].filter(t => t.provider === "gemini" && t.hashes.includes(item.projectHash!)));
      const date = Number(item.date);
      const candidates = peers.filter(t => waiting.includes(t) && date >= t.turn!.start - 2000
        && (t.turn!.versions.get(item.filePath!)?.date ?? -1) < date);
      if (!candidates.length) continue;
      const turns = candidates.map(t => t.turn!);
      if (work.length >= 24) {
        overflow = true;
        break;
      }
      for (const [i, t] of candidates.entries()) {
        if (!batch.has(t)) turns[i].reading++;
        batch.set(t, turns[i]);
      }
      const key = JSON.stringify([item.providerId, item.filePath, date]);
      const offset = Math.min(...turns.map(turn => turn.versions.get(item.filePath!)?.offset || 0));
      const cursor = { date, offset };
      const request = this.reads.get(key) || read({ ...item, resumeId: session }, cursor).finally(() => this.reads.delete(key));
      this.reads.set(key, request);
      work.push(request.then(input => {
        for (const turn of turns) {
          if (turn.versions.size >= 32) turn.versions.delete(turn.versions.keys().next().value!);
          const previous = turn.versions.get(item.filePath!);
          if (!previous || previous.date < date) turn.versions.set(item.filePath!, cursor);
        }
        if (!input?.text || !Number.isFinite(input.at)) return;
        const key = digest(input.text);
        for (const [i, t] of candidates.entries()) {
          const turn = turns[i];
          const submitted = turn.prompts.get(key);
          if (t.turn !== turn || !submitted || turn.conflicts.has(key) || submitted.excludedSessions?.has(session)
            || (input.at < submitted.at && (!input.through || input.through < submitted.at || date < submitted.at))
            || input.at > (turn.end || Date.now()) || turn.proofs.size >= 12) continue;
          if (peers.some(peer => peer !== t && peer.session === session)) continue;
          const file = historyFileKey(item.filePath!);
          turn.proofs.set(file, { session, file, key, turnId: input.turnId });
        }
      }).catch(() => {}));
    }
    await Promise.all(work);
    for (const [t, turn] of batch) {
      // 列表查询和索引推送可能同时在读不同文件，最后一批返回才有资格确认唯一性。
      if (--turn.reading || overflow || this.live.get(t.id) !== t || t.turn !== turn || turn.confirmed || turn.proofs.size !== 1) continue;
      const proof = [...turn.proofs.values()][0];
      const prompt = turn.prompts.get(proof.key);
      if (!prompt || turn.conflicts.has(proof.key) || prompt.excludedSessions?.has(proof.session)) continue;
      if (turn.nativeId && proof.turnId && turn.nativeId !== proof.turnId) continue;
      const events = this.pending.filter(p => p.candidates.get(t) === turn && p.event.threadId === proof.session && p.expires >= Date.now());
      const notices = events.map(p => p.event);
      if (turn.last?.threadId === proof.session) notices.push(turn.last);
      if (turn.last?.threadId && turn.last.threadId !== proof.session && !events.length) continue;
      if (notices.some(event => (proof.turnId && event.turnId && proof.turnId !== event.turnId)
        || (t.provider === "gemini" && event.transcriptPath && historyFileKey(event.transcriptPath) !== proof.file))) continue;
      if ([...this.live.values()].some(peer => peer !== t && peer.provider === t.provider && peer.session === proof.session)) continue;
      t.session = turn.confirmed = proof.session;
      this.deliver(t, {}, { binding: proof.session });
      this.pending = this.pending.filter(p => !events.includes(p));
      if (!turn.end) for (const { event } of events) this.forward(t, event);
    }
  }
}
