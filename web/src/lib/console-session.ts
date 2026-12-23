// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/**
 * 控制台会话（Tabs + PTY 绑定）在渲染层的轻量持久化。
 *
 * 目标
 * - 解决“意外 reload / HMR / 白屏重载后标签页与控制台丢失”的体验问题；
 * - 仅保存结构信息（tab 列表、活跃 tab、tabId->ptyId 映射），不保存终端输出正文；
 * - 终端输出正文由主进程 PTY 尾部缓冲提供回放（见 `pty.backlog`）。
 */

const CONSOLE_SESSION_STORAGE_KEY = "codexflow.consoleSession.v1";
const CONSOLE_SESSION_VERSION = 1 as const;
const TAB_NUMBER_KEY = "codexflow.tabNumber.v1:";
const RESUME_NUMBERS_KEY = "codexflow.resumeNumbers.v1";

export type PersistedConsoleTab = {
  tabNumber?: number;
  admin?: boolean;
  /** 不再提醒此标签的通知。 */
  muted?: boolean;
  id: string;
  name: string;
  /** 手动名称始终优先；旧快照缺失来源时保守保留。 */
  nameSource?: "default" | "agent" | "history" | "manual";
  providerId: string;
  kind?: "terminal" | "git";
  windowId?: string;
  historySessionId?: string;
  engineExitCode?: number;
  createdAt: number;
};

export type PersistedWindowUiState = {
  selectedProjectId: string;
  selectedProjectName?: string;
  activeTabIdByProject: Record<string, string | null>;
  showHistoryPanel?: boolean;
};

export type PersistedConsoleSession = {
  version: typeof CONSOLE_SESSION_VERSION;
  savedAt: number;
  /** 用于区分“同一主进程生命周期内的 reload/HMR”与“应用重启”。 */
  bootId?: string;
  tabsByProject: Record<string, PersistedConsoleTab[]>;
  ptyByTab: Record<string, string>;
  tabEnvByTab?: Record<string, { terminal?: "wsl" | "windows" | "pwsh" | "cmd"; distro?: string }>;
  windowUiStateById?: Record<string, PersistedWindowUiState>;
};

/**
 * 安全获取 localStorage（部分环境可能抛异常）。
 */
function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 固定编号从 1 开始，位置索引不能作为缺失编号的后备值。 */
function validTabNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** 只把上次退出时仍打开的会话与编号交给新进程，不恢复旧终端或授权。 */
function rememberResumeNumbers(ls: Storage, tabsByProject: Record<string, PersistedConsoleTab[]>) {
  const entries = Object.entries(tabsByProject).flatMap(([projectId, tabs]) => tabs
    .filter(tab => tab.historySessionId && tab.tabNumber)
    .map(({ providerId, historySessionId, tabNumber }) => ({ projectId, providerId, historySessionId, tabNumber })));
  ls.setItem(RESUME_NUMBERS_KEY, JSON.stringify(entries));
}

/** 跨窗口串行发号。单独保存最大值，关闭最后一个标签也不会回收它的编号。 */
export async function allocateTabNumber(projectId: string, resume?: Pick<PersistedConsoleTab, "providerId" | "historySessionId">): Promise<number | undefined> {
  try {
    return await navigator.locks.request(TAB_NUMBER_KEY, () => {
      const ls = window.localStorage;
      const key = TAB_NUMBER_KEY + projectId;
      const last = Number(ls.getItem(key));
      if (!Number.isSafeInteger(last) || last < 0) return;
      if (resume?.historySessionId) {
        const saved = JSON.parse(ls.getItem(RESUME_NUMBERS_KEY) || "[]");
        if (Array.isArray(saved)) {
          const matches = saved.filter(item => item?.projectId === projectId && item.providerId === resume.providerId
            && item.historySessionId === resume.historySessionId);
          const number = matches[0]?.tabNumber;
          if (matches.length === 1 && validTabNumber(number) && number <= last) {
            ls.setItem(RESUME_NUMBERS_KEY, JSON.stringify(saved.filter(item => item !== matches[0])));
            return number;
          }
        }
      }
      if (!validTabNumber(last + 1)) return;
      ls.setItem(key, String(last + 1));
      return last + 1;
    });
  } catch {
    // 存储不可用时仍可打开终端，禁止猜测编号。
    return undefined;
  }
}

/**
 * 将输入转为非空字符串；否则返回空串。
 */
function toNonEmptyString(value: unknown): string {
  const s = typeof value === "string" ? value.trim() : String(value ?? "").trim();
  return s;
}

/**
 * 归一化 tab 运行环境快照；仅保留当前渲染层真正依赖的字段。
 */
function normalizeTabEnvByTab(input: unknown): Record<string, { terminal?: "wsl" | "windows" | "pwsh" | "cmd"; distro?: string }> {
  const out: Record<string, { terminal?: "wsl" | "windows" | "pwsh" | "cmd"; distro?: string }> = {};
  if (!input || typeof input !== "object") return out;
  for (const [tabIdRaw, itemRaw] of Object.entries(input as Record<string, unknown>)) {
    const tabId = toNonEmptyString(tabIdRaw);
    if (!tabId || !itemRaw || typeof itemRaw !== "object") continue;
    const item = itemRaw as Record<string, unknown>;
    const terminalRaw = toNonEmptyString(item.terminal).toLowerCase();
    const terminal = terminalRaw === "windows" || terminalRaw === "pwsh" || terminalRaw === "wsl" || terminalRaw === "cmd"
      ? (terminalRaw as "wsl" | "windows" | "pwsh" | "cmd")
      : undefined;
    const distro = toNonEmptyString(item.distro);
    out[tabId] = {
      terminal,
      distro: distro || undefined,
    };
  }
  return out;
}

/**
 * 归一化单个窗口的 UI 状态。
 */
function normalizeWindowUiState(input: unknown): PersistedWindowUiState {
  if (!input || typeof input !== "object") {
    return {
      selectedProjectId: "",
      selectedProjectName: "",
      activeTabIdByProject: {},
      showHistoryPanel: true,
    };
  }
  const obj = input as Record<string, unknown>;
  const selectedProjectId = toNonEmptyString(obj.selectedProjectId);
  const selectedProjectName = toNonEmptyString(obj.selectedProjectName);
  const activeTabIdByProject = normalizeActiveTabByProject(obj.activeTabIdByProject);
  const showHistoryPanel = typeof obj.showHistoryPanel === "boolean" ? obj.showHistoryPanel : true;
  return {
    selectedProjectId,
    selectedProjectName,
    activeTabIdByProject,
    showHistoryPanel,
  };
}

/**
 * 归一化全部窗口 UI 状态。
 */
function normalizeWindowUiStateById(input: unknown): Record<string, PersistedWindowUiState> {
  const out: Record<string, PersistedWindowUiState> = {};
  if (!input || typeof input !== "object") return out;
  for (const [windowIdRaw, stateRaw] of Object.entries(input as Record<string, unknown>)) {
    const windowId = toNonEmptyString(windowIdRaw);
    if (!windowId) continue;
    out[windowId] = normalizeWindowUiState(stateRaw);
  }
  return out;
}

/**
 * 对 tabsByProject 做最小校验与归一化，避免脏数据导致 UI 崩溃。
 */
function normalizeTabsByProject(input: unknown): Record<string, PersistedConsoleTab[]> {
  const out: Record<string, PersistedConsoleTab[]> = {};
  if (!input || typeof input !== "object") return out;
  for (const [projectIdRaw, listRaw] of Object.entries(input as Record<string, unknown>)) {
    const projectId = toNonEmptyString(projectIdRaw);
    if (!projectId) continue;
    if (!Array.isArray(listRaw)) continue;
    const tabs: PersistedConsoleTab[] = [];
    for (const item of listRaw) {
      if (!item || typeof item !== "object") continue;
      const obj = item as any;
      const id = toNonEmptyString(obj.id);
      if (!id) continue;
      const name = toNonEmptyString(obj.name) || "Console";
      const providerId = toNonEmptyString(obj.providerId) || "codex";
      const kindRaw = toNonEmptyString(obj.kind).toLowerCase();
      const kind = kindRaw === "git" ? "git" : "terminal";
      const windowId = toNonEmptyString(obj.windowId) || undefined;
      const historySessionId = toNonEmptyString(obj.historySessionId) || undefined;
      const createdAtNum = Number(obj.createdAt);
      const createdAt = Number.isFinite(createdAtNum) ? createdAtNum : Date.now();
      const nameSource = ["default", "agent", "history", "manual"].includes(obj.nameSource) ? obj.nameSource : undefined;
      const engineExitCode = typeof obj.engineExitCode === "number" && Number.isInteger(obj.engineExitCode) && obj.engineExitCode !== 0
        ? obj.engineExitCode : undefined;
      const tabNumber = validTabNumber(obj.tabNumber) ? obj.tabNumber : undefined;
      tabs.push({ id, tabNumber, name, nameSource, providerId, kind, windowId, historySessionId, engineExitCode, createdAt, admin: obj.admin === true || undefined, muted: obj.muted === true || undefined });
    }
    out[projectId] = tabs;
  }
  return out;
}

/**
 * 归一化 Record<string, string|null>（空字符串视为 null）。
 */
function normalizeActiveTabByProject(input: unknown): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (!input || typeof input !== "object") return out;
  for (const [projectIdRaw, tabIdRaw] of Object.entries(input as Record<string, unknown>)) {
    const projectId = toNonEmptyString(projectIdRaw);
    if (!projectId) continue;
    const tabId = toNonEmptyString(tabIdRaw);
    out[projectId] = tabId ? tabId : null;
  }
  return out;
}

/**
 * 归一化 Record<string, string>（用于 tabId -> ptyId）。
 */
function normalizePtyByTab(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object") return out;
  for (const [tabIdRaw, ptyIdRaw] of Object.entries(input as Record<string, unknown>)) {
    const tabId = toNonEmptyString(tabIdRaw);
    const ptyId = toNonEmptyString(ptyIdRaw);
    if (!tabId || !ptyId) continue;
    out[tabId] = ptyId;
  }
  return out;
}

/**
 * 读取控制台会话快照。
 */
export function loadConsoleSession(options?: { currentBootId?: string }): PersistedConsoleSession | null {
  const ls = getLocalStorageSafe();
  if (!ls) return null;
  try {
    const raw = ls.getItem(CONSOLE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as any;
    const version = Number(parsed?.version);
    if (version !== CONSOLE_SESSION_VERSION) return null;
    const bootId = toNonEmptyString(parsed?.bootId);
    const currentBootId = toNonEmptyString(options?.currentBootId);
    const tabsByProject = normalizeTabsByProject(parsed?.tabsByProject);
    // 升级旧快照时一次性补号，立即写回，避免其他窗口根据新顺序重新编号。
    if (!parsed.numbered) {
      for (const [projectId, tabs] of Object.entries(tabsByProject)) {
        const key = TAB_NUMBER_KEY + projectId;
        let last = Number(ls.getItem(key));
        if (!Number.isSafeInteger(last) || last < 0) continue;
        if (!validTabNumber(last + tabs.length)) continue;
        try { ls.setItem(key, String(last + tabs.length)); } catch { continue; }
        for (const tab of tabs) tab.tabNumber = ++last;
      }
      // 存储写满也要保留仍可用的终端绑定。
      try { ls.setItem(CONSOLE_SESSION_STORAGE_KEY, JSON.stringify({ ...parsed, tabsByProject, numbered: true })); } catch {}
    }
    // 若提供 currentBootId，则仅允许恢复同一主进程生命周期内的快照，避免重启后残留无效控制台
    if (currentBootId) {
      if (!bootId || bootId !== currentBootId) {
        try { rememberResumeNumbers(ls, tabsByProject); } catch {}
        try { ls.removeItem(CONSOLE_SESSION_STORAGE_KEY); } catch {}
        return null;
      }
    }
    const selectedProjectId = toNonEmptyString(parsed?.selectedProjectId);
    const ptyByTab = normalizePtyByTab(parsed?.ptyByTab);
    const tabEnvByTab = normalizeTabEnvByTab(parsed?.tabEnvByTab);
    const windowUiStateById = normalizeWindowUiStateById(parsed?.windowUiStateById);
    const savedAtNum = Number(parsed?.savedAt);
    const savedAt = Number.isFinite(savedAtNum) ? savedAtNum : Date.now();
    if (!windowUiStateById.main) {
      windowUiStateById.main = {
        selectedProjectId,
        selectedProjectName: "",
        activeTabIdByProject: normalizeActiveTabByProject(parsed?.activeTabByProject),
        showHistoryPanel: true,
      };
    }
    return { version: CONSOLE_SESSION_VERSION, savedAt, bootId, tabsByProject, ptyByTab, tabEnvByTab, windowUiStateById };
  } catch {
    return null;
  }
}

/**
 * 保存控制台会话快照。
 */
export function saveConsoleSession(session: PersistedConsoleSession): void {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    const payload: PersistedConsoleSession & { numbered: true } = {
      numbered: true,
      version: CONSOLE_SESSION_VERSION,
      savedAt: Date.now(),
      bootId: toNonEmptyString(session?.bootId),
      tabsByProject: normalizeTabsByProject(session?.tabsByProject),
      ptyByTab: normalizePtyByTab(session?.ptyByTab),
      tabEnvByTab: normalizeTabEnvByTab(session?.tabEnvByTab),
      windowUiStateById: normalizeWindowUiStateById(session?.windowUiStateById),
    };
    const text = JSON.stringify(payload);
    // 轻量保护：避免异常情况下写入过大导致卡顿（上限约 256KB）
    if (text.length > 256_000) return;
    ls.setItem(CONSOLE_SESSION_STORAGE_KEY, text);
  } catch {
    // noop
  }
}

/**
 * 清除控制台会话快照。
 */
export function clearConsoleSession(): void {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    ls.removeItem(CONSOLE_SESSION_STORAGE_KEY);
  } catch {
    // noop
  }
}
