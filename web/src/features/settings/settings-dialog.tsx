// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { normalizeIdeOpenPrefs, type IdeOpenPrefs } from "../../../../electron/editorPreferences";
import { normalizeTerminalCapabilitySettings, type TerminalCapabilitySettings } from "../../../../electron/terminalCapabilities";
import { DEFAULT_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE, normalizeTerminalFontSize } from "../../../../electron/terminalFont";
import { CONTROL_PERMISSIONS, DEFAULT_CONTROL_AUTO_ALLOW, type ControlAutoAllow } from "../../../../electron/aiControl/permissions";
import { EditorSettingsButton } from "./editor-picker";
import { confirmAction, showNotice } from "@/lib/message-dialog";
import { useLatestRequest } from "@/lib/use-latest-request";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { SettingsRow, SettingsSelectTrigger as SelectTrigger } from "./settings-layout";
import "./settings-dialog.css";
import { Crop } from "lucide-react";
import { RecordingStorage } from "../capture/recording-settings";
import { CaptureRecords, CaptureSettingsSection } from "../capture/capture-settings";
import { TraySection } from "./tray-section";
import type { TraySettings } from "../../../../electron/trayState";
import { DEFAULT_CAPTURE, mergeCapture, type CapturePatch, type CaptureSettings } from "../../../../electron/captureSettings";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EngineFiles, loadEngineRoots, type EngineRoots } from "./engine-files";
import { cn, formatBytes } from "@/lib/utils";
import { HistoryCacheSection } from "./history-cache-section";
import { EffortAppearanceCard } from "./effort-appearance-card";
import { DEFAULT_EFFORT_APPEARANCE, type EffortAppearance } from "@/lib/effort-appearance";
import type { MessageSendShortcut } from "@/types/host";
import { listAvailableLanguages, previewAppLanguage } from "@/i18n/setup";
import { joinNativePath } from "@/lib/engine-rules";
import { AccountUsage } from "./account-usage";
import type { InstallGate } from "@/features/engine-install/use-engine-install";
import {
  Trash2,
  Power,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  Plus,
  Image as ImageIcon,
  Star,
  Settings2,
  Users,
  Cpu,
  Terminal as TerminalIcon,
  GitBranch,
  Bell,
  Globe,
  Database,
  Info,
  CheckCircle2,
  Loader2,
} from "lucide-react";
import { getBuiltInProviders, isBuiltInProviderId, isBuiltInSessionProviderId, type BuiltInSessionProviderId } from "@/lib/providers/builtins";
import { resolveProvider } from "@/lib/providers/resolve";
import { getYoloPresetStartupCmd, isYoloPresetEnabled, isYoloSupportedProviderId } from "@/lib/providers/yolo";
import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  normalizeTerminalFontFamily,
  buildTerminalFontStack,
  getTerminalTheme,
  normalizeTerminalTheme,
  TERMINAL_THEME_OPTIONS,
} from "@/lib/terminal-appearance";
import { resolveFirstAvailableFont, parseFontFamilyList } from "@/lib/font-utils";
import { resolveSystemTheme, subscribeSystemTheme, type ThemeMode, type ThemeSetting } from "@/lib/theme";
import type { TerminalThemeId } from "@/types/terminal-theme";
import type { AppSettings, EmptyHistorySessionCandidate, OrphanedCodexSubagentCandidate, ProviderEnv, ProviderItem } from "@/types/host";
import {
  CODEX_AUTO_CONTINUE_ERROR_KINDS,
  CODEX_ERROR_AUTO_CONTINUE_ATTEMPTS_MIN,
  CODEX_ERROR_AUTO_CONTINUE_DELAY_MAX_SECONDS,
  CODEX_ERROR_AUTO_CONTINUE_DELAY_MIN_SECONDS,
  normalizeCodexErrorHandlingPrefs,
  type CodexAutoContinueErrorKind,
  type CodexErrorHandlingPrefs,
} from "@/lib/codex-error-handling-settings";
import { getCodexCliErrorKindLabel } from "@/lib/codex-cli-error-classifier";

type TerminalMode = NonNullable<AppSettings["terminal"]>;
type SendMode = "write_only" | "write_and_enter";
type PathStyle = "absolute" | "relative";
const SESSION_PROVIDERS: BuiltInSessionProviderId[] = ["codex", "claude", "gemini", "antigravity", "grok"];
type NotificationPrefs = {
  badge: boolean;
  system: boolean;
  sound: boolean;
  subagent: boolean;
};
type TerminalCapabilitiesPrefs = Required<TerminalCapabilitySettings>;
type ExternalGitToolId = "rider" | "sourcetree" | "fork" | "gitkraken" | "custom";
type GitWorktreePrefs = {
  gitPath: string;
  externalGitToolId: ExternalGitToolId;
  externalGitToolCustomCommand: string;
  terminalCommand: string;
  autoCommitEnabled: boolean;
  copyRulesOnCreate: boolean;
};
type NetworkPrefs = {
  proxyEnabled: boolean;
  terminalProxyEnabled: boolean;
  proxyMode: "system" | "custom";
  proxyUrl: string;
  noProxy: string;
};
type CodexAccountPrefs = {
  recordEnabled: boolean;
};
const normalizeThemeSetting = (value: any): ThemeSetting => {
  if (value === "light" || value === "dark") return value;
  return "system";
};

/**
 * 归一化通知偏好，保证新增字段有稳定默认值。
 */
function normalizeNotificationPrefs(value: Partial<NotificationPrefs> | null | undefined): NotificationPrefs {
  return {
    badge: value?.badge ?? true,
    system: value?.system ?? true,
    sound: value?.sound ?? true,
    subagent: value?.subagent ?? false,
  };
}

export type SettingsDialogProps = {
  open: boolean;
  captureFocus?: string;
  networkFocus?: boolean;
  installGate?: React.RefObject<InstallGate | null>;
  onOpenChange: (v: boolean) => void;
  onPreviewColors?: (colors: { theme: ThemeSetting; terminalTheme: TerminalThemeId }) => void;
  values: {
    providers: {
      activeId: string;
      items: Array<{ id: string; displayName?: string; iconDataUrl?: string; iconDataUrlDark?: string; startupCmd?: string }>;
      env: Record<string, { terminal?: TerminalMode; distro?: string }>;
    };
    sendMode: SendMode;
    messageSendShortcut: MessageSendShortcut;
    locale: string;
    projectPathStyle: PathStyle;
    dragDropWarnOutsideProject: boolean;
    theme: ThemeSetting;
    effortAppearance?: EffortAppearance;
    notifications: NotificationPrefs;
    codexErrorHandling: CodexErrorHandlingPrefs;
    network?: NetworkPrefs;
    codexAccount: CodexAccountPrefs;
    defaultIde: IdeOpenPrefs;
    tray?: Partial<TraySettings>;
    capture?: CaptureSettings;
    terminalFontFamily: string;
    terminalFontSize: number;
    terminalTheme: TerminalThemeId;
    terminalCapabilities: TerminalCapabilitiesPrefs;
    claudeCodeReadAgentHistory: boolean;
    includeWslHistory: boolean;
    claudeCodeDisableNonessentialTraffic: boolean;
    defaultYoloForNewEngines?: boolean;
    /** 未确认过启动选项时不传值，首次开启需要明确确认。 */
    aiControl?: boolean;
    aiControlAutoAllow?: ControlAutoAllow;
    codexUltrafastMenu: boolean;
    multiInstanceEnabled: boolean;
    gitWorktree: GitWorktreePrefs;
  };
  onSave: (v: {
    providers: {
      activeId: string;
      items: Array<{ id: string; displayName?: string; iconDataUrl?: string; iconDataUrlDark?: string; startupCmd?: string }>;
      env: Record<string, { terminal?: TerminalMode; distro?: string }>;
    };
    sendMode: SendMode;
    messageSendShortcut: MessageSendShortcut;
    locale: string;
    projectPathStyle: PathStyle;
    dragDropWarnOutsideProject: boolean;
    theme: ThemeSetting;
    effortAppearance: EffortAppearance;
    notifications: NotificationPrefs;
    codexErrorHandling: CodexErrorHandlingPrefs;
    network: NetworkPrefs;
    codexAccount: CodexAccountPrefs;
    defaultIde: IdeOpenPrefs;
    tray?: Partial<TraySettings>;
    capture?: CapturePatch;
    terminalFontFamily: string;
    terminalFontSize: number;
    terminalTheme: TerminalThemeId;
    terminalCapabilities: TerminalCapabilitiesPrefs;
    claudeCodeReadAgentHistory: boolean;
    includeWslHistory: boolean;
    claudeCodeDisableNonessentialTraffic: boolean;
    defaultYoloForNewEngines?: boolean;
    aiControl: boolean;
    aiControlAutoAllow?: ControlAutoAllow;
    codexUltrafastMenu: boolean;
    multiInstanceEnabled: boolean;
    gitWorktree: GitWorktreePrefs;
  }) => void | Promise<void>;
};

type CleanupResult = {
  ok: number;
  notFound: number;
  failed: number;
};

type OrphanedSubagentCleanupResult = CleanupResult & {
  skipped: number;
};

type AppDataInfo = {
  path: string;
  totalBytes: number;
  dirCount: number;
  fileCount: number;
  collectedAt: number;
};

type AutoProfileDirInfo = {
  profileId: string;
  dirName: string;
  path: string;
  totalBytes: number;
  dirCount: number;
  fileCount: number;
  collectedAt: number;
  isCurrent: boolean;
};

type AutoProfilesInfo = {
  baseUserData: string;
  currentUserData: string;
  count: number;
  totalBytes: number;
  items: AutoProfileDirInfo[];
};

type WorktreeProfilesInfo = AutoProfilesInfo;

// 浏览器可以复用正式页面，只有早期方案对比才提供独立演示面板。
type AccountPreview = { Panel?: React.ComponentType<{ theme: ThemeMode }>; save(): void; cancel(): void };
const accountPreview = (import.meta as any).env.DEV && typeof window !== "undefined"
  ? (window.host as typeof window.host & { accountPreview?: AccountPreview })?.accountPreview : undefined;

type SectionKey = "basic" | "providers" | "accounts" | "gitWorktree" | "notifications" | "terminal" | "capture" | "networkAccount" | "data";

const NAV_ORDER: SectionKey[] = ["basic", "providers", "accounts", "gitWorktree", "terminal", "capture", "notifications", "networkAccount", "data"];
const ACCOUNTS_NOTICE_OPT_OUT_ID = "experimentalAccountsDontRemind";

const DEFAULT_LANGS = ["zh", "en"];
// 移除推荐逻辑：仅保留纯字母序

type ProviderEnvMap = Record<string, { terminal: TerminalMode; distro: string }>;

/**
 * 将 Provider 环境表归一化：补齐 terminal/distro，并确保内置 Provider 至少存在默认条目。
 */
function normalizeProviderEnvMap(
  input: Record<string, { terminal?: TerminalMode; distro?: string }> | undefined,
  fallback: { terminal: TerminalMode; distro: string },
): ProviderEnvMap {
  const env: ProviderEnvMap = {};
  const src = input && typeof input === "object" ? input : {};
  for (const [id, v] of Object.entries(src)) {
    const key = String(id || "").trim();
    if (!key) continue;
    const terminal: TerminalMode =
      v?.terminal === "wsl" || v?.terminal === "windows" || v?.terminal === "pwsh" || v?.terminal === "cmd"
        ? v.terminal
        : fallback.terminal;
    const distro = String(v?.distro || fallback.distro).trim() || fallback.distro;
    env[key] = { terminal, distro };
  }

  for (const builtIn of getBuiltInProviders()) {
    if (env[builtIn.id]) continue;
    env[builtIn.id] = { terminal: fallback.terminal, distro: fallback.distro };
  }

  return env;
}

/**
 * 将主进程返回的 Profile 目录统计结果归一化为设置面板可直接渲染的结构。
 */
function normalizeProfileDirsInfo(res: any): AutoProfilesInfo {
  const itemsRaw = Array.isArray(res?.items) ? (res.items as any[]) : [];
  const items: AutoProfileDirInfo[] = itemsRaw.map((item) => ({
    profileId: typeof item?.profileId === "string" ? item.profileId : String(item?.profileId || ""),
    dirName: typeof item?.dirName === "string" ? item.dirName : String(item?.dirName || ""),
    path: typeof item?.path === "string" ? item.path : String(item?.path || ""),
    totalBytes: typeof item?.totalBytes === "number" ? item.totalBytes : Number(item?.totalBytes || 0),
    dirCount: typeof item?.dirCount === "number" ? item.dirCount : Number(item?.dirCount || 0),
    fileCount: typeof item?.fileCount === "number" ? item.fileCount : Number(item?.fileCount || 0),
    collectedAt: typeof item?.collectedAt === "number" ? item.collectedAt : Date.now(),
    isCurrent: !!item?.isCurrent,
  }));
  return {
    baseUserData: typeof res?.baseUserData === "string" ? res.baseUserData : String(res?.baseUserData || ""),
    currentUserData: typeof res?.currentUserData === "string" ? res.currentUserData : String(res?.currentUserData || ""),
    count: typeof res?.count === "number" ? res.count : items.length,
    totalBytes: typeof res?.totalBytes === "number" ? res.totalBytes : Number(res?.totalBytes || 0),
    items,
  };
}

/**
 * 生成一个新的自定义 Provider id（保证尽量可读且不与现有 id 冲突）。
 */
function createCustomProviderId(name: string, existingIds: Set<string>): string {
  const base = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const prefix = base && !existingIds.has(base) ? base : "custom";
  if (!existingIds.has(prefix)) return prefix;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${prefix}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `custom-${Date.now()}`;
}

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  onOpenChange,
  captureFocus,
  networkFocus,
  installGate,
  onPreviewColors,
  values,
  onSave,
}) => {
  const { t } = useTranslation(["settings", "common", "providers"]);
  const [activeSection, setActiveSection] = useState<SectionKey>("basic");
  const beginNavigation = useLatestRequest(String(open));
  const accountsEntryPending = useRef(false);
  /** 安装卡片跳转到当前设置窗口内的网络页，保留未保存的编辑。 */
  const openInstallProxy = useCallback(() => setActiveSection("networkAccount"), []);
  const [tray, setTray] = useState<Partial<TraySettings>>({});
  const [captureDraft, setCapture] = useState<CapturePatch>({});
  const [savedRecording, setSavedRecording] = useState<CaptureSettings["recording"]>();
  const capture = useMemo(() => mergeCapture(mergeCapture(values.capture ?? DEFAULT_CAPTURE, { recording: savedRecording }), captureDraft), [values.capture, savedRecording, captureDraft]);
  // 录屏面板会直接写入偏好，打开设置时读取最新值。
  useEffect(() => {
    if (!open) return;
    let active = true;
    void window.host?.settings?.get?.().then(current => { if (active) setSavedRecording(current.capture?.recording); }).catch(() => {});
    return () => { active = false; };
  }, [open]);
  const [availableLangs, setAvailableLangs] = useState<string[]>(DEFAULT_LANGS);
  const [pwshAvailable, setPwshAvailable] = useState<boolean | null | "unknown">(null);
  const [pwshPath, setPwshPath] = useState<string>("");

  const [providersActiveId, setProvidersActiveId] = useState<string>(values.providers?.activeId || "codex");
  const [providerEditingId, setProviderEditingId] = useState<string>(values.providers?.activeId || "codex");
  const iconFileInputRefLight = useRef<HTMLInputElement | null>(null);
  const iconFileInputRefDark = useRef<HTMLInputElement | null>(null);
  const [darkIconEditingId, setDarkIconEditingId] = useState("");
  const [providerItems, setProviderItems] = useState<ProviderItem[]>(
    Array.isArray(values.providers?.items) ? (values.providers.items as any) : [],
  );
  const [providerEnvMap, setProviderEnvMap] = useState<ProviderEnvMap>(() => {
    const fallback = { terminal: "wsl" as TerminalMode, distro: "Ubuntu-24.04" };
    return normalizeProviderEnvMap(values.providers?.env, fallback);
  });

  const editingEnv = useMemo(() => {
    return providerEnvMap[providerEditingId] || providerEnvMap[providersActiveId] || { terminal: "wsl" as TerminalMode, distro: "Ubuntu-24.04" };
  }, [providerEditingId, providerEnvMap, providersActiveId]);
  const editingTerminalLabel = useMemo(() => {
    if (editingEnv.terminal === "pwsh") return t("settings:terminalMode.pwsh");
    if (editingEnv.terminal === "windows") return t("settings:terminalMode.windows");
    return t("settings:terminalMode.wsl");
  }, [editingEnv.terminal, t]);
  const pwshDetectedText = useMemo(() => {
    const label = t("settings:terminalMode.pwshDetected");
    const path = pwshPath || "pwsh";
    return `${label} ${path}`;
  }, [pwshPath, t]);
  const detectPwshAvailability = useCallback(async (): Promise<boolean | "unknown"> => {
    try {
      const res = await window.host.utils.detectPwsh();
      if (res && res.ok) {
        setPwshAvailable(!!res.available);
        setPwshPath(res.path || "");
        return !!res.available;
      }
    } catch (e) { console.warn("detectPwsh failed", e); }
    setPwshAvailable("unknown");
    setPwshPath("");
    return "unknown";
  }, []);
  useEffect(() => {
    if (!open || activeSection !== "providers") return;
    void detectPwshAvailability();
  }, [open, activeSection, detectPwshAvailability]);

  /**
   * 更新指定 Provider 的运行环境（terminal/distro）。
   */
  const updateProviderEnv = useCallback((providerId: string, patch: Partial<ProviderEnv>) => {
    const id = String(providerId || "").trim();
    if (!id) return;
    setProviderEnvMap((prev) => {
      const cur = prev[id] || prev[providersActiveId] || { terminal: "wsl" as TerminalMode, distro: "Ubuntu-24.04" };
      const next: ProviderEnvMap = { ...prev };
      next[id] = {
        terminal: (patch.terminal === "wsl" || patch.terminal === "windows" || patch.terminal === "pwsh" || patch.terminal === "cmd") ? patch.terminal : cur.terminal,
        distro: typeof patch.distro === "string" && patch.distro.trim().length > 0 ? patch.distro.trim() : cur.distro,
      };
      return next;
    });
  }, [providersActiveId]);

  /**
   * 更新指定 Provider 的 item 字段（启动命令、图标、展示名）。
   */
  const updateProviderItem = useCallback((providerId: string, patch: Partial<ProviderItem>) => {
    const id = String(providerId || "").trim();
    if (!id) return;
    setProviderItems((prev) => {
      const idx = prev.findIndex((x) => x.id === id);
      if (idx < 0) return [...prev, { id, ...patch }];
      const next = prev.slice();
      next[idx] = { ...next[idx], ...patch, id };
      return next;
    });
  }, []);

  /**
   * 读取指定 Provider 的 item（不存在则返回最小占位对象）。
   */
  const getProviderItem = useCallback((providerId: string): ProviderItem => {
    const id = String(providerId || "").trim();
    return providerItems.find((x) => x.id === id) || { id };
  }, [providerItems]);

  /**
   * 保存前清理 Provider items：
   * - Terminal：强制清空启动命令（始终仅打开 shell）
   * - 内置代理引擎：若识别到 YOLO 预设，则规范化为固定命令字符串
   */
  const sanitizeProviderItemsForSave = useCallback((items: ProviderItem[]): ProviderItem[] => {
    const out: ProviderItem[] = [];
    for (const it of Array.isArray(items) ? items : []) {
      const id = String(it?.id || "").trim();
      if (!id) continue;
      const next: ProviderItem = { ...it, id };

      if (id === "terminal") {
        // 中文说明：Terminal 不允许配置启动命令，避免误执行或与“只开 shell”的预期冲突。
        try { delete (next as any).startupCmd; } catch { (next as any).startupCmd = undefined; }
      }

      if (isYoloSupportedProviderId(id) && isYoloPresetEnabled(id, next.startupCmd)) {
        const preset = getYoloPresetStartupCmd(id);
        if (preset) next.startupCmd = preset;
      }

      out.push(next);
    }
    return out;
  }, []);

  /**
   * 处理“终端类型”切换（对 pwsh 做可用性检测）。
   */
  const handleTerminalChange = useCallback(async (next: TerminalMode) => {
    if (next === "pwsh") {
      const ok = (pwshAvailable === true) || await detectPwshAvailability();
      if (ok === false) {
        showNotice(t("settings:terminalMode.pwshUnavailable"));
        updateProviderEnv(providerEditingId, { terminal: "windows" });
        return;
      }
    }
    updateProviderEnv(providerEditingId, { terminal: next });
  }, [detectPwshAvailability, pwshAvailable, providerEditingId, t, updateProviderEnv]);

  /**
   * Provider 列表：内置优先，其余按字母序展示。
   */
  const orderedProviders = useMemo(() => {
    const builtInOrder = getBuiltInProviders().map((x) => x.id);
    const builtInSet = new Set(builtInOrder);
    const byId = new Map<string, ProviderItem>();
    for (const it of providerItems || []) {
      const id = String(it?.id || "").trim();
      if (!id || byId.has(id)) continue;
      byId.set(id, it);
    }
    const builtIns = builtInOrder.map((id) => byId.get(id) || { id });
    const customs = Array.from(byId.values())
      .filter((x) => x.id && !builtInSet.has(x.id as any))
      .sort((a, b) => String(a.id).toLowerCase().localeCompare(String(b.id).toLowerCase()));
    return [...builtIns, ...customs];
  }, [providerItems]);

  /**
   * 设置某个 Provider 为默认（仅更新对话框内状态，最终由“保存”落盘）。
   */
  const setActiveProvider = useCallback((providerId: string) => {
    const id = String(providerId || "").trim();
    if (!id) return;
    setProvidersActiveId(id);
    if (!providerEditingId) setProviderEditingId(id);
  }, [providerEditingId]);

  /**
   * 新增一个自定义 Provider，并自动切换到编辑状态。
   */
  const addCustomProvider = useCallback(() => {
    const existing = new Set<string>((providerItems || []).map((x) => String(x?.id || "").trim()).filter(Boolean));
    const id = createCustomProviderId("custom", existing);
    const defaultName = String(t("settings:providers.defaultName", "自定义引擎") || "").trim() || "自定义引擎";
    setProviderItems((prev) => [...prev, { id, displayName: defaultName, startupCmd: "" }]);
    setProviderEnvMap((prev) => ({ ...prev, [id]: prev[providersActiveId] || { terminal: "wsl", distro: "Ubuntu-24.04" } }));
    setProviderEditingId(id);
  }, [providerItems, providersActiveId, t]);

  /**
   * 触发亮色图标选择器（隐藏 input 的 click），用于统一按钮风格。
   */
  const triggerLightIconPicker = useCallback(() => {
    try { iconFileInputRefLight.current?.click(); } catch { }
  }, []);

  /**
   * 触发暗色图标选择器（隐藏 input 的 click），用于统一按钮风格。
   */
  const triggerDarkIconPicker = useCallback(() => {
    try { iconFileInputRefDark.current?.click(); } catch { }
  }, []);

  /**
   * 删除自定义 Provider（内置 Provider 不允许删除）。
   */
  const removeCustomProvider = useCallback((providerId: string) => {
    const id = String(providerId || "").trim();
    if (!id || isBuiltInProviderId(id)) return;
    setProviderItems((prev) => prev.filter((x) => x.id !== id));
    setProviderEnvMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (providersActiveId === id) {
      setProvidersActiveId("codex");
      setProviderEditingId("codex");
    } else if (providerEditingId === id) {
      setProviderEditingId(providersActiveId || "codex");
    }
  }, [providerEditingId, providersActiveId]);

  /**
   * 读取文件并转为 DataURL（用于保存到 settings.json 作为 Provider 图标）。
   */
  const readFileAsDataUrl = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      try {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("read icon failed"));
        reader.readAsDataURL(file);
      } catch (e) {
        reject(e);
      }
    });
  }, []);

  /**
   * 处理亮色图标选择：读取为 DataURL 并写入当前 Provider。
   */
  const handleLightIconFileChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      updateProviderItem(providerEditingId, { iconDataUrl: dataUrl });
    } catch {
    } finally {
      try { input.value = ""; } catch { }
    }
  }, [providerEditingId, readFileAsDataUrl, updateProviderItem]);

  /**
   * 处理暗色图标选择：读取为 DataURL 并写入当前 Provider。
   */
  const handleDarkIconFileChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      updateProviderItem(providerEditingId, { iconDataUrlDark: dataUrl });
    } catch {
    } finally {
      try { input.value = ""; } catch { }
    }
  }, [providerEditingId, readFileAsDataUrl, updateProviderItem]);

  const [sendMode, setSendMode] = useState<SendMode>(values.sendMode);
  const [messageSendShortcut, setMessageSendShortcut] = useState(values.messageSendShortcut);
  const [pathStyle, setPathStyle] = useState<PathStyle>(values.projectPathStyle || "absolute");
  const [dragDropWarnOutsideProject, setDragDropWarnOutsideProject] = useState<boolean>(values.dragDropWarnOutsideProject ?? true);
  const [notifications, setNotifications] = useState<NotificationPrefs>(() => normalizeNotificationPrefs(values.notifications));
  const [codexErrorHandling, setCodexErrorHandling] = useState<CodexErrorHandlingPrefs>(() => normalizeCodexErrorHandlingPrefs(values.codexErrorHandling));
  const [network, setNetwork] = useState<NetworkPrefs>({
    proxyEnabled: values.network?.proxyEnabled ?? true,
    terminalProxyEnabled: values.network?.terminalProxyEnabled ?? true,
    proxyMode: values.network?.proxyMode ?? "system",
    proxyUrl: values.network?.proxyUrl ?? "",
    noProxy: values.network?.noProxy ?? "",
  });
  const [codexAccount, setCodexAccount] = useState<CodexAccountPrefs>(() => ({
    recordEnabled: !!values.codexAccount?.recordEnabled,
  }));
  const [defaultIde, setDefaultIde] = useState<IdeOpenPrefs>(() => normalizeIdeOpenPrefs(values.defaultIde));
  const [claudeCodeReadAgentHistory, setClaudeCodeReadAgentHistory] = useState<boolean>(!!values.claudeCodeReadAgentHistory);
  const [includeWslHistory, setIncludeWslHistory] = useState(!!values.includeWslHistory);
  const [claudeCodeDisableNonessentialTraffic, setClaudeCodeDisableNonessentialTraffic] = useState(values.claudeCodeDisableNonessentialTraffic);
  const [defaultYoloForNewEngines, setDefaultYoloForNewEngines] = useState(values.defaultYoloForNewEngines);
  const [aiControl, setAiControl] = useState(values.aiControl === true);
  // 仅提交用户改动的项，保留弹窗和其他窗口刚记住的选择。
  const [approvalChanges, setApprovalChanges] = useState<ControlAutoAllow>({});
  const [codexUltrafastMenu, setCodexUltrafastMenu] = useState(values.codexUltrafastMenu);
  const [preparingUltrafast, setPreparingUltrafast] = useState(false);
  const [gitWorktreeGitPath, setGitWorktreeGitPath] = useState<string>(String(values.gitWorktree?.gitPath || ""));
  const [gitWorktreeExternalGitToolId, setGitWorktreeExternalGitToolId] = useState<ExternalGitToolId>(
    (values.gitWorktree?.externalGitToolId as ExternalGitToolId) || "rider",
  );
  const [gitWorktreeExternalGitToolCustomCommand, setGitWorktreeExternalGitToolCustomCommand] = useState<string>(
    String(values.gitWorktree?.externalGitToolCustomCommand || ""),
  );
  const [gitWorktreeTerminalCommand, setGitWorktreeTerminalCommand] = useState<string>(String(values.gitWorktree?.terminalCommand || ""));
  const [gitWorktreeAutoCommitEnabled, setGitWorktreeAutoCommitEnabled] = useState<boolean>(values.gitWorktree?.autoCommitEnabled !== false);
  const [gitWorktreeCopyRulesOnCreate, setGitWorktreeCopyRulesOnCreate] = useState<boolean>(values.gitWorktree?.copyRulesOnCreate !== false);
  const [gitWorktreeDetectingPaths, setGitWorktreeDetectingPaths] = useState<boolean>(false);
  const [gitWorktreeDetectedGitPath, setGitWorktreeDetectedGitPath] = useState<string>("");
  const [gitWorktreeDetectedGitBashPath, setGitWorktreeDetectedGitBashPath] = useState<string>("");
  const [engineRoots, setEngineRoots] = useState<Partial<Record<BuiltInSessionProviderId, EngineRoots>>>({});
  const requestedRoots = useRef(new Set<BuiltInSessionProviderId>());
  const [lang, setLang] = useState<string>(values.locale || "en");
  const [theme, setTheme] = useState<ThemeSetting>(normalizeThemeSetting(values.theme));
  const [effortAppearance, setEffortAppearance] = useState(values.effortAppearance ?? DEFAULT_EFFORT_APPEARANCE);
  const [multiInstanceEnabled, setMultiInstanceEnabled] = useState<boolean>(!!values.multiInstanceEnabled);
  const [terminalTheme, setTerminalTheme] = useState<TerminalThemeId>(values.terminalTheme);
  const [terminalCapabilities, setTerminalCapabilities] = useState<TerminalCapabilitiesPrefs>(normalizeTerminalCapabilitySettings(values.terminalCapabilities));
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(() => resolveSystemTheme());
  const [availableDistros, setAvailableDistros] = useState<string[]>([]);
  const [terminalFontFamily, setTerminalFontFamily] = useState<string>(normalizeTerminalFontFamily(values.terminalFontFamily));
  // 保留编辑中的空值和首位数字，避免输入 18 时把 1 立即改成最小字号。
  const [fontSizeInput, setFontSizeInput] = useState(() => String(normalizeTerminalFontSize(values.terminalFontSize)));
  const terminalFontSize = normalizeTerminalFontSize(fontSizeInput ? Number(fontSizeInput) : values.terminalFontSize);
  const [installedFonts, setInstalledFonts] = useState<string[]>([]);
  const [installedLoading, setInstalledLoading] = useState<boolean>(false);
  const [monospaceFonts, setMonospaceFonts] = useState<string[]>([]);
  const [showAllFonts, setShowAllFonts] = useState<boolean>(false);
  const fontsLoadedRef = useRef<boolean>(false);
  const resolvedPreviewFont = useMemo(() => {
    return resolveFirstAvailableFont(terminalFontFamily || DEFAULT_TERMINAL_FONT_FAMILY);
  }, [terminalFontFamily]);
  const currentPrimaryFont = useMemo(() => {
    const list = parseFontFamilyList(terminalFontFamily);
    return list[0] || "";
  }, [terminalFontFamily]);
  const sortedInstalledFonts = useMemo(() => {
    return installedFonts.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }, [installedFonts]);
  const sortedMonospaceFonts = useMemo(() => {
    return monospaceFonts.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }, [monospaceFonts]);
  const visibleFontList = useMemo(() => {
    return showAllFonts ? sortedInstalledFonts : sortedMonospaceFonts;
  }, [showAllFonts, sortedInstalledFonts, sortedMonospaceFonts]);
  const currentFontIndex = useMemo(() => {
    if (visibleFontList.length === 0) return -1;
    const current = (currentPrimaryFont || "").toLowerCase();
    return visibleFontList.findIndex((name) => name.toLowerCase() === current);
  }, [visibleFontList, currentPrimaryFont]);
  const previewTheme = useMemo(() => getTerminalTheme(terminalTheme), [terminalTheme]);
  const themeLabel = useCallback((mode: ThemeSetting) => {
    if (mode === "dark") return t("settings:appearance.theme.dark") as string;
    if (mode === "light") return t("settings:appearance.theme.light") as string;
    return t("settings:appearance.theme.system") as string;
  }, [t]);
  const systemThemeLabel = useMemo(() => {
    return t(`settings:appearance.theme.current.${systemTheme}`) as string;
  }, [systemTheme, t]);
  const [cleanupScanning, setCleanupScanning] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupList, setCleanupList] = useState<EmptyHistorySessionCandidate[]>([]);
  const [cleanupNetworkIncomplete, setCleanupNetworkIncomplete] = useState(false);
  const [cleanupRunning, setCleanupRunning] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<CleanupResult | null>(null);
  const [cleanupWarningOpen, setCleanupWarningOpen] = useState(false);
  const [cleanupFeedback, setCleanupFeedback] = useState<{ open: boolean; message: string; isError: boolean }>({ open: false, message: "", isError: false });
  const [orphanedSubagentScanning, setOrphanedSubagentScanning] = useState(false);
  const [orphanedSubagentOpen, setOrphanedSubagentOpen] = useState(false);
  const [orphanedSubagentList, setOrphanedSubagentList] = useState<OrphanedCodexSubagentCandidate[]>([]);
  const [orphanedSubagentSelectedPaths, setOrphanedSubagentSelectedPaths] = useState<Set<string>>(() => new Set());
  const [orphanedSubagentRunning, setOrphanedSubagentRunning] = useState(false);
  const [orphanedSubagentWarningOpen, setOrphanedSubagentWarningOpen] = useState(false);
  const [orphanedSubagentResult, setOrphanedSubagentResult] = useState<OrphanedSubagentCleanupResult | null>(null);
  const [orphanedSubagentFeedback, setOrphanedSubagentFeedback] = useState<{ open: boolean; message: string; isError: boolean }>({ open: false, message: "", isError: false });
  const [storageInfo, setStorageInfo] = useState<AppDataInfo | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageClearing, setStorageClearing] = useState(false);
  const [storagePurging, setStoragePurging] = useState(false);
  const [storageConfirmOpen, setStorageConfirmOpen] = useState(false);
  const [storagePreserveSettings, setStoragePreserveSettings] = useState(true);
  const [storagePurgeConfirmOpen, setStoragePurgeConfirmOpen] = useState(false);
  const [storageFeedback, setStorageFeedback] = useState<{ open: boolean; message: string; isError: boolean }>({ open: false, message: "", isError: false });
  const [storageError, setStorageError] = useState<string | null>(null);
  const [autoProfilesInfo, setAutoProfilesInfo] = useState<AutoProfilesInfo | null>(null);
  const [autoProfilesLoading, setAutoProfilesLoading] = useState(false);
  const [autoProfilesCleaning, setAutoProfilesCleaning] = useState(false);
  const [autoProfilesConfirmOpen, setAutoProfilesConfirmOpen] = useState(false);
  const [autoProfilesFeedback, setAutoProfilesFeedback] = useState<{ open: boolean; message: string; isError: boolean }>({ open: false, message: "", isError: false });
  const [autoProfilesError, setAutoProfilesError] = useState<string | null>(null);
  const [worktreeProfilesInfo, setWorktreeProfilesInfo] = useState<WorktreeProfilesInfo | null>(null);
  const [worktreeProfilesLoading, setWorktreeProfilesLoading] = useState(false);
  const [worktreeProfilesCleaning, setWorktreeProfilesCleaning] = useState(false);
  const [worktreeProfilesConfirmOpen, setWorktreeProfilesConfirmOpen] = useState(false);
  const [worktreeProfilesFeedback, setWorktreeProfilesFeedback] = useState<{ open: boolean; message: string; isError: boolean }>({ open: false, message: "", isError: false });
  const [worktreeProfilesError, setWorktreeProfilesError] = useState<string | null>(null);
  const dataSectionLoadedRef = useRef(false);
  const initFromValuesOnceRef = useRef(false);

  const labelOf = useCallback((lng: string) => {
    const map: Record<string, string> = { zh: "简体中文", en: "English" };
    if (map[lng]) return map[lng];
    try {
      const DisplayNames: any = (Intl as any).DisplayNames;
      if (!DisplayNames) return lng;
      const dn = new DisplayNames([lng, "en"], { type: "language" });
      const name = dn?.of?.(lng);
      return name || lng;
    } catch {
      return lng;
    }
  }, []);

  /**
   * 仅在“打开设置对话框”的瞬间用外部 values 初始化一次内部状态。
   *
   * 注意：父组件每次渲染都会创建新的 values 对象；若将 values 放进依赖数组，会导致对话框打开期间被反复重置，
   * 从而出现“新增自定义引擎后，选择图标/任意操作导致自定义引擎消失（未保存内容被覆盖）”的现象。
   */
  useEffect(() => {
    if (!open) {
      initFromValuesOnceRef.current = false;
      return;
    }
    if (initFromValuesOnceRef.current) return;
    initFromValuesOnceRef.current = true;
    setTray({});
    setCapture({});
    if (captureFocus) setActiveSection("capture");
    else if (networkFocus) setActiveSection("networkAccount");
    else if (accountPreview) setActiveSection("accounts");

    const activeId = String(values.providers?.activeId || "codex").trim() || "codex";
    setProvidersActiveId(activeId);
    setProviderEditingId(activeId);
    setProviderItems(Array.isArray(values.providers?.items) ? (values.providers.items as any) : []);
    setProviderEnvMap(normalizeProviderEnvMap(values.providers?.env, { terminal: "wsl", distro: "Ubuntu-24.04" }));
    setDarkIconEditingId("");

    setSendMode(values.sendMode || "write_and_enter");
    setMessageSendShortcut(values.messageSendShortcut);
    setPathStyle(values.projectPathStyle || "absolute");
    setDragDropWarnOutsideProject(values.dragDropWarnOutsideProject ?? true);
    setLang(values.locale || "en");
    setTheme(normalizeThemeSetting(values.theme));
    setEffortAppearance(values.effortAppearance ?? DEFAULT_EFFORT_APPEARANCE);
    setMultiInstanceEnabled(!!values.multiInstanceEnabled);
    setNotifications(normalizeNotificationPrefs(values.notifications));
    setCodexErrorHandling(normalizeCodexErrorHandlingPrefs(values.codexErrorHandling));
    setNetwork({
      proxyEnabled: values.network?.proxyEnabled ?? true,
      terminalProxyEnabled: values.network?.terminalProxyEnabled ?? true,
      proxyMode: values.network?.proxyMode ?? "system",
      proxyUrl: values.network?.proxyUrl ?? "",
      noProxy: values.network?.noProxy ?? "",
    });
    setCodexAccount({ recordEnabled: !!values.codexAccount?.recordEnabled });
    setDefaultIde(normalizeIdeOpenPrefs(values.defaultIde));
    setClaudeCodeReadAgentHistory(!!values.claudeCodeReadAgentHistory);
    setIncludeWslHistory(!!values.includeWslHistory);
    setClaudeCodeDisableNonessentialTraffic(values.claudeCodeDisableNonessentialTraffic);
    setDefaultYoloForNewEngines(values.defaultYoloForNewEngines);
    setApprovalChanges({});
    setGitWorktreeGitPath(String(values.gitWorktree?.gitPath || ""));
    setGitWorktreeExternalGitToolId((values.gitWorktree?.externalGitToolId as ExternalGitToolId) || "rider");
    setGitWorktreeExternalGitToolCustomCommand(String(values.gitWorktree?.externalGitToolCustomCommand || ""));
    setGitWorktreeTerminalCommand(String(values.gitWorktree?.terminalCommand || ""));
    setGitWorktreeAutoCommitEnabled(values.gitWorktree?.autoCommitEnabled !== false);
    setGitWorktreeCopyRulesOnCreate(values.gitWorktree?.copyRulesOnCreate !== false);
    setTerminalFontFamily(normalizeTerminalFontFamily(values.terminalFontFamily));
    setFontSizeInput(String(normalizeTerminalFontSize(values.terminalFontSize)));
    setTerminalTheme(normalizeTerminalTheme(values.terminalTheme));
    setTerminalCapabilities(normalizeTerminalCapabilitySettings(values.terminalCapabilities));
  }, [open]);

  useEffect(() => {
    if (open) setAiControl(values.aiControl === true);
  }, [open, values.aiControl]);

  useEffect(() => {
    if (open) setCodexUltrafastMenu(values.codexUltrafastMenu);
  }, [open, values.codexUltrafastMenu]);

  /**
   * 探测 Windows 下常见 Git / Git Bash 安装路径（仅用于设置面板展示“自动探测”的结果）。
   */
  const detectGitWorktreePaths = useCallback(async () => {
    if (!open) return;
    setGitWorktreeDetectingPaths(true);
    try {
      let userProfile = "";
      try {
        const res: any = await window.host.utils.getHomeDir();
        const raw = res && res.ok ? String(res.homeDir || "") : "";
        const winPath = raw.replace(/\//g, "\\").trim();
        if (/^[a-zA-Z]:\\/.test(winPath)) userProfile = winPath;
      } catch {}

      const gitCandidates = [
        "C:\\Program Files\\Git\\cmd\\git.exe",
        "C:\\Program Files\\Git\\bin\\git.exe",
        "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
        "C:\\Program Files (x86)\\Git\\bin\\git.exe",
        userProfile ? `${userProfile}\\AppData\\Local\\Programs\\Git\\cmd\\git.exe` : "",
        userProfile ? `${userProfile}\\AppData\\Local\\Programs\\Git\\bin\\git.exe` : "",
      ].filter(Boolean);
      let detectedGit = "";
      for (const p of gitCandidates) {
        try {
          const res = await window.host.utils.pathExists(p);
          if (res && res.ok && res.exists && res.isFile) { detectedGit = p; break; }
        } catch { }
      }
      setGitWorktreeDetectedGitPath(detectedGit);

      const gitBashCandidates = [
        "C:\\Program Files\\Git\\git-bash.exe",
        "C:\\Program Files (x86)\\Git\\git-bash.exe",
        userProfile ? `${userProfile}\\AppData\\Local\\Programs\\Git\\git-bash.exe` : "",
      ].filter(Boolean);
      let detectedGitBash = "";
      for (const p of gitBashCandidates) {
        try {
          const res = await window.host.utils.pathExists(p);
          if (res && res.ok && res.exists && res.isFile) { detectedGitBash = p; break; }
        } catch { }
      }
      setGitWorktreeDetectedGitBashPath(detectedGitBash);
    } finally {
      setGitWorktreeDetectingPaths(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || activeSection !== "gitWorktree") return;
    void detectGitWorktreePaths();
  }, [open, activeSection, detectGitWorktreePaths]);

  // 引擎页只探测当前选择。数据页复用结果，关闭设置后丢弃旧请求；上次结果留作重新打开时的占位，避免版面跳动。
  useEffect(() => {
    if (!open) {
      requestedRoots.current = new Set();
      return;
    }
    const providers = activeSection === "data" ? SESSION_PROVIDERS
      : activeSection === "providers" && isBuiltInSessionProviderId(providerEditingId) ? [providerEditingId] : [];
    const requested = requestedRoots.current;
    for (const id of providers) {
      if (requested.has(id)) continue;
      requested.add(id);
      void loadEngineRoots(id).then((roots) => {
        if (requested === requestedRoots.current)
          setEngineRoots((previous) => ({ ...previous, [id]: roots }));
      });
    }
  }, [open, activeSection, providerEditingId]);

  /** Gemini 和 Antigravity 可共用一份规则，创建后同步更新两个入口。 */
  const handleRuleCreated = useCallback((file: string) => {
    setEngineRoots((current) => {
      const updated = { ...current };
      for (const id of SESSION_PROVIDERS) {
        const roots = current[id];
        if (roots?.missingRules.includes(file))
          updated[id] = { ...roots, missingRoot: undefined, missingRules: roots.missingRules.filter((rule) => rule !== file) };
      }
      return updated;
    });
  }, []);

  /** 在系统文件管理器中打开给定路径，失败时给出统一提示。 */
  const openPathInSystem = useCallback(async (targetPath: string) => {
    const p = String(targetPath || "").trim();
    if (!p) return false;
    try {
      const res: any = await window.host.utils.openPath(p);
      if (!(res && res.ok)) throw new Error(res?.error || "failed");
      return true;
    } catch {
      showNotice(String(t("common:files.cannotOpenPath")));
      return false;
    }
  }, [t]);

  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const langs = await listAvailableLanguages();
        if (Array.isArray(langs) && langs.length > 0) {
          setAvailableLangs(langs);
        }
      } catch {
        setAvailableLangs(DEFAULT_LANGS);
      }
    })();
  }, [open]);

  useEffect(() => {
    const unwatch = subscribeSystemTheme((mode) => {
      try {
        setSystemTheme(mode);
      } catch { }
    });
    return () => {
      try {
        unwatch?.();
      } catch { }
    };
  }, []);

  // 从主进程拉取详细字体并生成等宽列表（基于字体表元数据）
  // 延迟到进入“终端”分区再拉取；并在会话期缓存，避免重复阻塞
  useEffect(() => {
    if (!open) return;
    if (activeSection !== "terminal") return;
    if (fontsLoadedRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        setInstalledLoading(true);
        const detailed = await (window as any).host?.utils?.listFontsDetailed?.();
        if (!cancelled && Array.isArray(detailed)) {
          const names = detailed.map((d: any) => String(d?.name || "")).filter(Boolean);
          const monos = detailed
            .filter((d: any) => !!d?.monospace)
            .map((d: any) => String(d?.name || ""))
            .filter(Boolean);
          setInstalledFonts(names);
          setMonospaceFonts(monos);
          fontsLoadedRef.current = true;
        }
      } catch {
        if (!cancelled) {
          setInstalledFonts([]);
          setMonospaceFonts([]);
        }
      } finally {
        if (!cancelled) setInstalledLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, activeSection]);

  // 默认优先选择 Cascadia Mono（存在时），否则 Cascadia Code；仅在首次打开且未自定义时应用
  const autoPickRef = useRef(false);
  useEffect(() => {
    if (!open) return;
    if (autoPickRef.current) return;
    if (installedFonts.length === 0) return;
    const configured = String(values.terminalFontFamily || "").trim();
    const installedSet = new Set(installedFonts.map((n) => n.toLowerCase()));
    const cur = (currentPrimaryFont || "").toLowerCase();
    const isDefaultStack = configured === DEFAULT_TERMINAL_FONT_FAMILY;
    if (!configured || isDefaultStack || (cur && !installedSet.has(cur))) {
      const want = installedSet.has("cascadia mono") ? "Cascadia Mono" : (installedSet.has("cascadia code") ? "Cascadia Code" : "");
      if (want) setTerminalFontFamily(buildTerminalFontStack(want));
    }
    autoPickRef.current = true;
  }, [open, installedFonts, currentPrimaryFont, values.terminalFontFamily]);

  useEffect(() => {
    if (!open || activeSection !== "providers" || editingEnv.terminal !== "wsl") return;
    (async () => {
      try {
        const result: any = await (window.host as any).wsl?.listDistros?.();
        if (result && result.ok && Array.isArray(result.distros) && result.distros.length > 0) {
          const names = (result.distros as any[])
            .map((item) => {
              if (typeof item === "string") return item;
              if (item && typeof item.name === "string") return item.name;
              return null;
            })
            .filter((item): item is string => !!item);
          setAvailableDistros(names);
        }
      } catch {
        setAvailableDistros([]);
      }
    })();
  }, [open, activeSection, editingEnv.terminal]);

  // 旧的纯名称枚举逻辑已移除（改为使用系统级元数据）

  useEffect(() => {
    if (!cleanupOpen) {
      setCleanupWarningOpen(false);
    }
  }, [cleanupOpen]);

  useEffect(() => {
    if (!orphanedSubagentOpen) setOrphanedSubagentWarningOpen(false);
  }, [orphanedSubagentOpen]);

  const handleCleanupExecute = useCallback(async () => {
    if (cleanupList.length === 0) {
      setCleanupWarningOpen(false);
      return;
    }
    setCleanupRunning(true);
    setCleanupWarningOpen(false);
    setCleanupOpen(false);
    try {
      const filePaths = cleanupList.map((item) => item.filePath);
      const res = await window.host.history.trashMany({ filePaths, scope: "empty" });
      if (!(res && res.ok)) {
        const message = res && res.error ? String(res.error) : String(t("settings:cleanupConfirm.batchDeleteFailed"));
        setCleanupFeedback({ open: true, message, isError: true });
      } else {
        const summary: CleanupResult =
          res && res.summary
            ? (res.summary as CleanupResult)
            : { ok: 0, notFound: 0, failed: 0 };
        setCleanupResult(summary);
        setCleanupList([]);
        setCleanupFeedback({
          open: true,
          message: String(
            t("settings:historyCleanup.result", {
              ok: summary.ok,
              notFound: summary.notFound,
              failed: summary.failed,
            }),
          ),
          isError: false,
        });
      }
    } catch {
      setCleanupFeedback({
        open: true,
        message: String(t("settings:cleanupConfirm.batchDeleteFailed")),
        isError: true,
      });
    } finally {
      setCleanupRunning(false);
      setCleanupWarningOpen(false);
    }
  }, [cleanupList, t]);

  /**
   * 扫描父会话已不存在的 Codex 子代理，并默认选中全部安全候选。
   */
  const handleScanOrphanedSubagents = useCallback(async () => {
    setOrphanedSubagentScanning(true);
    setOrphanedSubagentResult(null);
    try {
      const response = await window.host.history.findOrphanedCodexSubagents();
      if (!response?.ok) throw new Error(response?.error || "scan failed");
      const candidates = Array.isArray(response.candidates) ? response.candidates : [];
      setOrphanedSubagentList(candidates);
      setOrphanedSubagentSelectedPaths(new Set(candidates.map((item) => item.filePath)));
      setOrphanedSubagentOpen(true);
    } catch {
      setOrphanedSubagentFeedback({
        open: true,
        message: String(t("settings:orphanedSubagents.scanFailed")),
        isError: true,
      });
    } finally {
      setOrphanedSubagentScanning(false);
    }
  }, [t]);

  /**
   * 删除用户选中的孤立子代理；主进程会再次扫描并跳过关系已恢复的会话。
   */
  const handleDeleteOrphanedSubagents = useCallback(async () => {
    const filePaths = Array.from(orphanedSubagentSelectedPaths);
    if (filePaths.length === 0) {
      setOrphanedSubagentWarningOpen(false);
      return;
    }
    setOrphanedSubagentRunning(true);
    setOrphanedSubagentWarningOpen(false);
    setOrphanedSubagentOpen(false);
    try {
      const versions = Object.fromEntries(orphanedSubagentList.flatMap((item) =>
        item.deleteVersion ? [[item.filePath, item.deleteVersion]] : []));
      const response = await window.host.history.deleteOrphanedCodexSubagents({ filePaths, versions });
      if (!response?.ok) throw new Error(response?.error || "delete failed");
      const summary: OrphanedSubagentCleanupResult = response.summary || { ok: 0, notFound: 0, failed: 0, skipped: 0 };
      setOrphanedSubagentResult(summary);
      setOrphanedSubagentList([]);
      setOrphanedSubagentSelectedPaths(new Set());
      setOrphanedSubagentFeedback({
        open: true,
        message: String(t("settings:orphanedSubagents.result", summary)),
        isError: false,
      });
    } catch {
      setOrphanedSubagentFeedback({
        open: true,
        message: String(t("settings:orphanedSubagents.deleteFailed")),
        isError: true,
      });
    } finally {
      setOrphanedSubagentRunning(false);
    }
  }, [orphanedSubagentList, orphanedSubagentSelectedPaths, t]);

  const refreshAppDataInfo = useCallback(async () => {
    const api = (window as any).host?.storage?.getAppDataInfo;
    if (!api) {
      setStorageInfo(null);
      setStorageError(t("settings:appData.notSupported") as string);
      return;
    }
    setStorageLoading(true);
    setStorageError(null);
    try {
      const res: any = await api();
      if (res && res.ok) {
        setStorageInfo({
          path: typeof res.path === "string" ? res.path : "",
          totalBytes: typeof res.totalBytes === "number" ? res.totalBytes : Number(res.totalBytes || 0),
          dirCount: typeof res.dirCount === "number" ? res.dirCount : Number(res.dirCount || 0),
          fileCount: typeof res.fileCount === "number" ? res.fileCount : Number(res.fileCount || 0),
          collectedAt: typeof res.collectedAt === "number" ? res.collectedAt : Date.now(),
        });
      } else {
        const message = res && res.error ? String(res.error) : (t("settings:appData.loadFailed") as string);
        setStorageInfo(null);
        setStorageError(message);
      }
    } catch (error: any) {
      setStorageInfo(null);
      setStorageError(error instanceof Error ? error.message : String(error));
    } finally {
      setStorageLoading(false);
    }
  }, [t]);

  const handleClearAppData = useCallback(async () => {
    setStorageConfirmOpen(false);
    const api = (window as any).host?.storage?.clearAppData;
    if (!api) {
      setStorageFeedback({ open: true, message: t("settings:appData.cleanFailed") as string, isError: true });
      return;
    }
    setStorageClearing(true);
    try {
      const res: any = await api({ preserveSettings: storagePreserveSettings });
      if (res && res.ok) {
        const freedRaw =
          typeof res.bytesFreed === "number"
            ? res.bytesFreed
            : Math.max(
              0,
              Number(res.bytesBefore || 0) - Number(res.bytesAfter || 0),
            );
        await refreshAppDataInfo();
        const note =
          res && typeof res.note === "string" && res.note.trim().length > 0
            ? String(res.note).trim()
            : "";
        setStorageFeedback({
          open: true,
          message: [
            String(t("settings:appData.cleanSuccess", { freed: formatBytes(freedRaw) })),
            note,
          ]
            .filter(Boolean)
            .join("\n"),
          isError: false,
        });
      } else {
        const note =
          res && typeof res.note === "string" && res.note.trim().length > 0
            ? String(res.note).trim()
            : "";
        const messageBase = res && res.error ? String(res.error) : (t("settings:appData.cleanFailed") as string);
        const message = [messageBase, note].filter(Boolean).join("\n");
        setStorageFeedback({ open: true, message, isError: true });
      }
    } catch {
      setStorageFeedback({ open: true, message: t("settings:appData.cleanFailed") as string, isError: true });
    } finally {
      setStorageClearing(false);
    }
  }, [refreshAppDataInfo, storagePreserveSettings, t]);

  const handlePurgeAppData = useCallback(async () => {
    setStoragePurgeConfirmOpen(false);
    const api = (window as any).host?.storage?.purgeAppDataAndQuit;
    if (!api) {
      setStorageFeedback({ open: true, message: t("settings:appData.purgeFailed") as string, isError: true });
      return;
    }
    setStoragePurging(true);
    try {
      const res: any = await api();
      if (!(res && res.ok)) {
        const message = res && res.error ? String(res.error) : (t("settings:appData.purgeFailed") as string);
        setStorageFeedback({ open: true, message, isError: true });
      } else if (res && typeof res.note === "string" && res.note.trim().length > 0) {
        setStorageFeedback({ open: true, message: String(res.note).trim(), isError: false });
      }
    } catch {
      setStorageFeedback({ open: true, message: t("settings:appData.purgeFailed") as string, isError: true });
    } finally {
      setStoragePurging(false);
    }
  }, [t]);

  /**
   * 刷新自动实例（auto-* Profile）用户数据目录列表。
   */
  const refreshAutoProfilesInfo = useCallback(async () => {
    const api = (window as any).host?.storage?.listAutoProfiles;
    if (!api) {
      setAutoProfilesInfo(null);
      setAutoProfilesError(t("settings:autoProfiles.notSupported") as string);
      return;
    }
    setAutoProfilesLoading(true);
    setAutoProfilesError(null);
    try {
      const res: any = await api();
      if (res && res.ok) {
        setAutoProfilesInfo(normalizeProfileDirsInfo(res));
      } else {
        const message = res && res.error ? String(res.error) : (t("settings:autoProfiles.loadFailed") as string);
        setAutoProfilesInfo(null);
        setAutoProfilesError(message);
      }
    } catch (error: any) {
      setAutoProfilesInfo(null);
      setAutoProfilesError(error instanceof Error ? error.message : String(error));
    } finally {
      setAutoProfilesLoading(false);
    }
  }, [t]);

  /**
   * 一键回收所有自动实例（auto-* Profile）用户数据目录（默认跳过当前实例与占用目录）。
   */
  const handlePurgeAutoProfiles = useCallback(async () => {
    setAutoProfilesConfirmOpen(false);
    const api = (window as any).host?.storage?.purgeAutoProfiles;
    if (!api) {
      setAutoProfilesFeedback({ open: true, message: t("settings:autoProfiles.cleanupFailed") as string, isError: true });
      return;
    }
    setAutoProfilesCleaning(true);
    try {
      const res: any = await api({ includeCurrent: false });
      if (res && res.ok) {
        await refreshAutoProfilesInfo();
        const removed = typeof res.removed === "number" ? res.removed : Number(res.removed || 0);
        const skipped = typeof res.skipped === "number" ? res.skipped : Number(res.skipped || 0);
        const busy = typeof res.busy === "number" ? res.busy : Number(res.busy || 0);
        const notFound = typeof res.notFound === "number" ? res.notFound : Number(res.notFound || 0);
        const freedRaw = typeof res.bytesFreed === "number" ? res.bytesFreed : Number(res.bytesFreed || 0);
        setAutoProfilesFeedback({
          open: true,
          message: String(
            t("settings:autoProfiles.cleanupSuccess", {
              removed,
              skipped,
              busy,
              notFound,
              freed: formatBytes(freedRaw),
            }),
          ),
          isError: false,
        });
      } else {
        const message = res && res.error ? String(res.error) : (t("settings:autoProfiles.cleanupFailed") as string);
        setAutoProfilesFeedback({ open: true, message, isError: true });
      }
    } catch {
      setAutoProfilesFeedback({ open: true, message: t("settings:autoProfiles.cleanupFailed") as string, isError: true });
    } finally {
      setAutoProfilesCleaning(false);
    }
  }, [refreshAutoProfilesInfo, t]);

  /**
   * 刷新 worktree 实例（wt-* Profile）用户数据目录列表。
   */
  const refreshWorktreeProfilesInfo = useCallback(async () => {
    const api = (window as any).host?.storage?.listWorktreeProfiles;
    if (!api) {
      setWorktreeProfilesInfo(null);
      setWorktreeProfilesError(t("settings:worktreeProfiles.notSupported") as string);
      return;
    }
    setWorktreeProfilesLoading(true);
    setWorktreeProfilesError(null);
    try {
      const res: any = await api();
      if (res && res.ok) {
        setWorktreeProfilesInfo(normalizeProfileDirsInfo(res));
      } else {
        const message = res && res.error ? String(res.error) : (t("settings:worktreeProfiles.loadFailed") as string);
        setWorktreeProfilesInfo(null);
        setWorktreeProfilesError(message);
      }
    } catch (error: any) {
      setWorktreeProfilesInfo(null);
      setWorktreeProfilesError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorktreeProfilesLoading(false);
    }
  }, [t]);

  /**
   * 一键回收所有 worktree 实例（wt-* Profile）用户数据目录（默认跳过当前实例与占用目录）。
   */
  const handlePurgeWorktreeProfiles = useCallback(async () => {
    setWorktreeProfilesConfirmOpen(false);
    const api = (window as any).host?.storage?.purgeWorktreeProfiles;
    if (!api) {
      setWorktreeProfilesFeedback({ open: true, message: t("settings:worktreeProfiles.cleanupFailed") as string, isError: true });
      return;
    }
    setWorktreeProfilesCleaning(true);
    try {
      const res: any = await api({ includeCurrent: false });
      if (res && res.ok) {
        await refreshWorktreeProfilesInfo();
        const removed = typeof res.removed === "number" ? res.removed : Number(res.removed || 0);
        const skipped = typeof res.skipped === "number" ? res.skipped : Number(res.skipped || 0);
        const busy = typeof res.busy === "number" ? res.busy : Number(res.busy || 0);
        const notFound = typeof res.notFound === "number" ? res.notFound : Number(res.notFound || 0);
        const freedRaw = typeof res.bytesFreed === "number" ? res.bytesFreed : Number(res.bytesFreed || 0);
        setWorktreeProfilesFeedback({
          open: true,
          message: String(
            t("settings:worktreeProfiles.cleanupSuccess", {
              removed,
              skipped,
              busy,
              notFound,
              freed: formatBytes(freedRaw),
            }),
          ),
          isError: false,
        });
      } else {
        const message = res && res.error ? String(res.error) : (t("settings:worktreeProfiles.cleanupFailed") as string);
        setWorktreeProfilesFeedback({ open: true, message, isError: true });
      }
    } catch {
      setWorktreeProfilesFeedback({ open: true, message: t("settings:worktreeProfiles.cleanupFailed") as string, isError: true });
    } finally {
      setWorktreeProfilesCleaning(false);
    }
  }, [refreshWorktreeProfilesInfo, t]);

  useEffect(() => {
    if (!open) {
      dataSectionLoadedRef.current = false;
      setStorageInfo(null);
      setStorageError(null);
      setAutoProfilesInfo(null);
      setAutoProfilesError(null);
      setWorktreeProfilesInfo(null);
      setWorktreeProfilesError(null);
      return;
    }
    // 目录统计会遍历磁盘，只在本次打开设置后首次进入「数据与存储」时启动。
    if (activeSection !== "data" || dataSectionLoadedRef.current) return;
    dataSectionLoadedRef.current = true;
    void refreshAppDataInfo();
    void refreshAutoProfilesInfo();
    void refreshWorktreeProfilesInfo();
  }, [open, activeSection, refreshAppDataInfo, refreshAutoProfilesInfo, refreshWorktreeProfilesInfo]);

  const sections = useMemo(() => {
    return NAV_ORDER.map((key) => {
      if (key === "basic") {
        return {
          key,
          title: t("settings:sections.basic.title"),
          description: t("settings:sections.basic.desc"),
          content: (
            <div className="space-y-3">
              <section className="settings-group">
                <SettingsRow label={t("settings:language.label")} help={t("settings:language.help")}>
                  <Select
                    value={lang}
                    onValueChange={(code) => {
                      setLang(code);
                      void previewAppLanguage(code);
                    }}
                  >
                    <SelectTrigger aria-label={t("settings:language.label")}>
                      <span className="truncate text-left">
                        {labelOf(lang) || (t("settings:language.placeholder") as string)}
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      {availableLangs.map((code) => (
                        <SelectItem key={code} value={code}>
                          {labelOf(code)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsRow>
                <SettingsRow label={t("settings:appearance.theme.label")} help={t("settings:appearance.theme.help", { mode: systemThemeLabel })}>
                  <Select value={theme} onValueChange={(value) => {
                    const next = normalizeThemeSetting(value);
                    setTheme(next);
                    onPreviewColors?.({ theme: next, terminalTheme });
                  }}>
                    <SelectTrigger aria-label={t("settings:appearance.theme.label")}>
                      <span className="truncate text-left">{themeLabel(theme)}</span>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="system">{t("settings:appearance.theme.system")}</SelectItem>
                      <SelectItem value="light">{t("settings:appearance.theme.light")}</SelectItem>
                      <SelectItem value="dark">{t("settings:appearance.theme.dark")}</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingsRow>
                <EffortAppearanceCard value={effortAppearance} onChange={setEffortAppearance}/>
                <SettingsRow label={t("settings:ideOpen.label")} help={t("settings:ideOpen.help")}>
                  <EditorSettingsButton value={defaultIde} onChange={setDefaultIde} />
                </SettingsRow>
              </section>
              <TraySection current={values.tray} changes={tray} change={setTray} open={open}/>
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:experimental.title")}</h3>
                <div className="settings-body">
                  <p className="text-sm text-slate-500 dark:text-[var(--cf-text-secondary)]">
                    {t("settings:experimental.desc")}
                  </p>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={multiInstanceEnabled}
                      onChange={(event) => setMultiInstanceEnabled(event.target.checked)}
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:experimental.multiInstance.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:experimental.multiInstance.desc")}
                      </p>
                    </div>
                  </label>
                  <details className="settings-details">
                    <summary>{t("settings:experimental.multiInstance.howToTitle")} · {t("settings:experimental.multiInstance.warningsTitle")}</summary>
                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                      <div>
                        <div className="text-xs font-medium text-slate-700 dark:text-[var(--cf-text-primary)]">
                          {t("settings:experimental.multiInstance.howToTitle")}
                        </div>
                        <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                          <li>{t("settings:experimental.multiInstance.howTo1")}</li>
                          <li>{t("settings:experimental.multiInstance.howTo2")}</li>
                        </ul>
                      </div>
                      <div>
                        <div className="text-xs font-medium text-slate-700 dark:text-[var(--cf-text-primary)]">
                          {t("settings:experimental.multiInstance.warningsTitle")}
                        </div>
                        <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                          <li>{t("settings:experimental.multiInstance.warning1")}</li>
                          <li>{t("settings:experimental.multiInstance.warning2")}</li>
                        </ul>
                      </div>
                    </div>
                  </details>
                </div>
              </section>
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:codexErrorHandling.title")}</h3>
                <div className="settings-body">
                  <p className="text-sm text-slate-500 dark:text-[var(--cf-text-secondary)]">
                    {t("settings:codexErrorHandling.help")}
                  </p>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={codexErrorHandling.detectionEnabled}
                      onChange={(event) => {
                        setCodexErrorHandling((prev) => normalizeCodexErrorHandlingPrefs({ ...prev, detectionEnabled: event.target.checked }));
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:codexErrorHandling.detection.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:codexErrorHandling.detection.desc")}
                      </p>
                    </div>
                  </label>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={codexErrorHandling.notifyReconnectErrors}
                      disabled={!codexErrorHandling.detectionEnabled}
                      onChange={(event) => {
                        setCodexErrorHandling((prev) => normalizeCodexErrorHandlingPrefs({ ...prev, notifyReconnectErrors: event.target.checked }));
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:codexErrorHandling.reconnectNotification.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:codexErrorHandling.reconnectNotification.desc")}
                      </p>
                    </div>
                  </label>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={codexErrorHandling.autoContinueEnabled}
                      disabled={!codexErrorHandling.detectionEnabled}
                      onChange={(event) => {
                        setCodexErrorHandling((prev) => normalizeCodexErrorHandlingPrefs({ ...prev, autoContinueEnabled: event.target.checked }));
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:codexErrorHandling.autoContinue.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:codexErrorHandling.autoContinue.desc")}
                      </p>
                    </div>
                  </label>
                  {codexErrorHandling.detectionEnabled && codexErrorHandling.autoContinueEnabled ? (
                    <>
                      <div className="settings-inset px-3 py-3">
                        <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                          {t("settings:codexErrorHandling.errorTypes.label")}
                        </div>
                        <div className="mt-3 grid gap-2 sm:grid-cols-2">
                          {CODEX_AUTO_CONTINUE_ERROR_KINDS.map((kind) => {
                            const checked = codexErrorHandling.autoContinueErrorKinds.includes(kind);
                            return (
                              <label key={kind} className="flex cursor-pointer items-center gap-2 py-0.5 text-xs">
                                <input
                                  type="checkbox"
                                  className="h-3.5 w-3.5"
                                  checked={checked}
                                  onChange={(event) => {
                                    setCodexErrorHandling((prev) => {
                                      const selected = new Set<CodexAutoContinueErrorKind>(prev.autoContinueErrorKinds);
                                      if (event.target.checked) selected.add(kind);
                                      else selected.delete(kind);
                                      return normalizeCodexErrorHandlingPrefs({
                                        ...prev,
                                        autoContinueErrorKinds: CODEX_AUTO_CONTINUE_ERROR_KINDS.filter((item) => selected.has(item)),
                                      });
                                    });
                                  }}
                                />
                                <span>{getCodexCliErrorKindLabel(kind)}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="codex-error-auto-continue-delay">
                            {t("settings:codexErrorHandling.delay.label")}
                          </Label>
                          <Input
                            id="codex-error-auto-continue-delay"
                            type="number"
                            min={CODEX_ERROR_AUTO_CONTINUE_DELAY_MIN_SECONDS}
                            max={CODEX_ERROR_AUTO_CONTINUE_DELAY_MAX_SECONDS}
                            step={5}
                            value={codexErrorHandling.autoContinueDelaySeconds}
                            onChange={(event) => {
                              setCodexErrorHandling((prev) => normalizeCodexErrorHandlingPrefs({ ...prev, autoContinueDelaySeconds: event.target.value }));
                            }}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="codex-error-auto-continue-attempts">
                            {t("settings:codexErrorHandling.attempts.label")}
                          </Label>
                          <Input
                            id="codex-error-auto-continue-attempts"
                            type="number"
                            min={CODEX_ERROR_AUTO_CONTINUE_ATTEMPTS_MIN}
                            step={1}
                            value={codexErrorHandling.autoContinueMaxAttempts}
                            onChange={(event) => {
                              setCodexErrorHandling((prev) => normalizeCodexErrorHandlingPrefs({ ...prev, autoContinueMaxAttempts: event.target.value }));
                            }}
                          />
                        </div>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:codexErrorHandling.scope")}
                      </p>
                    </>
                  ) : null}
                </div>
              </section>
            </div>
          ),
        };
      }
      if (key === "providers") {
        const builtInMeta = new Map(getBuiltInProviders().map((x) => [x.id, x]));
        const effectiveThemeMode: ThemeMode = theme === "system" ? systemTheme : theme;
        const editingItem = getProviderItem(providerEditingId);
        const editingBuiltIn = builtInMeta.get(providerEditingId as any);
        const effectiveIcon = resolveProvider(editingItem, { themeMode: "light" }).iconSrc || "";
        const effectiveIconDarkPreview = resolveProvider(editingItem, { themeMode: "dark" }).iconSrc || "";
        const hasLightOverride = typeof editingItem.iconDataUrl === "string" && editingItem.iconDataUrl.trim().length > 0;
        const darkOverrideEnabled = providerEditingId === "codex" || !!editingItem.iconDataUrlDark || darkIconEditingId === providerEditingId;
        /** 关闭单独设置或恢复默认时，只清除当前引擎的暗色图标。 */
        const clearDarkIcon = () => {
          setDarkIconEditingId("");
          updateProviderItem(providerEditingId, { iconDataUrlDark: "" });
        };
        const defaultStartupCmd = editingBuiltIn?.defaultStartupCmd || "";
        const yoloSupported = isYoloSupportedProviderId(providerEditingId);
        const yoloPresetCmd = yoloSupported ? getYoloPresetStartupCmd(providerEditingId) : null;
        const yoloEnabled = yoloSupported ? isYoloPresetEnabled(providerEditingId, editingItem.startupCmd) : false;
        const startupCmdLocked = providerEditingId === "terminal";
        const startupCmdValue = providerEditingId === "terminal"
          ? ""
          : (editingItem.startupCmd || "");
        const effectiveLabel = isBuiltInProviderId(providerEditingId)
          ? (t(`providers:items.${providerEditingId}`) as string)
          : (String(editingItem.displayName || "").trim() || String(t("settings:providers.defaultName", "自定义引擎") || "").trim() || "自定义引擎");

        return {
          key,
          title: t("settings:sections.providers.title"),
          description: t("settings:sections.providers.desc"),
          content: (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t("settings:providers.listTitle")}</h3>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={defaultYoloForNewEngines === true}
                    title={t("settings:providers.defaultYolo.detail") as string}
                    onClick={() => setDefaultYoloForNewEngines(defaultYoloForNewEngines !== true)}
                    className="flex items-center gap-2 text-xs text-[var(--cf-text-secondary)]"
                  >
                    {t("settings:providers.defaultYolo.label")}
                    <span className="settings-switch" />
                  </button>
                  <Button variant="outline" size="sm" onClick={addCustomProvider}>
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    {t("settings:providers.add")}
                  </Button>
                </div>
              </div>
              <button type="button" role="switch" aria-checked={aiControl} onClick={() => setAiControl(!aiControl)}
                className="flex w-full items-center justify-between gap-5 text-left text-sm">
                <span>{t("settings:startupOptions.aiControl.label")} · {t("settings:startupOptions.recommended")}
                  <span className="mt-1 block text-xs text-[var(--cf-text-secondary)]">{t("settings:startupOptions.aiControl.detail")}</span>
                </span>
                <span className="settings-switch shrink-0" />
              </button>
              {aiControl && <details className="settings-details rounded-lg border border-[var(--cf-border)] px-3 py-2">
                <summary className="text-sm font-medium text-[var(--cf-text-primary)]">{t("settings:controlPermissions.title")}</summary>
                <p>{t("settings:controlPermissions.detail")}</p>
                <div className="my-3 grid gap-x-4 gap-y-2 sm:grid-cols-2">
                  {CONTROL_PERMISSIONS.map(key => (
                    <label key={key} className="flex cursor-pointer items-start gap-2 text-[var(--cf-text-primary)]">
                      <input type="checkbox" className="mt-0.5 shrink-0"
                        checked={approvalChanges[key] ?? values.aiControlAutoAllow?.[key] ?? DEFAULT_CONTROL_AUTO_ALLOW[key]}
                        onChange={event => setApprovalChanges({ ...approvalChanges, [key]: event.target.checked })} />
                      {t(`settings:controlPermissions.items.${key}`)}
                    </label>
                  ))}
                </div>
                <p>{t("settings:controlPermissions.scope")}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button type="button" size="xs" variant="outline" onClick={() => setApprovalChanges(Object.fromEntries(CONTROL_PERMISSIONS.map(key => [key, false])))}>
                    {t("settings:controlPermissions.askAll")}
                  </Button>
                  <Button type="button" size="xs" variant="outline" onClick={() => setApprovalChanges(DEFAULT_CONTROL_AUTO_ALLOW)}>
                    {t("settings:controlPermissions.reset")}
                  </Button>
                </div>
              </details>}
              <div className="settings-engines">
	                  {orderedProviders.map((p) => {
	                    const isActive = p.id === providersActiveId;
	                    const isEditing = p.id === providerEditingId;
	                    const label = isBuiltInProviderId(p.id)
	                      ? (t(`providers:items.${p.id}`) as string)
	                      : (String(p.displayName || "").trim() || (t("settings:providers.defaultName") as string));
	                    const iconSrc = resolveProvider(p, { themeMode: effectiveThemeMode }).iconSrc;

	                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setProviderEditingId(p.id)}
                        title={label}
                        aria-pressed={isEditing}
                      >
                        {iconSrc ? <img src={iconSrc} className="h-5 w-5 shrink-0 object-contain" alt="" /> : <Cpu className="h-5 w-5" />}
                        <span className="truncate">{label}</span>
                        {isActive && <span className="settings-default-dot" aria-label={t("settings:providers.active.label")} />}
                      </button>
                    );
                  })}
              </div>

              <div className="settings-group">
                <div className="flex items-center justify-between gap-2 pb-2">
                  <h3 className="truncate text-sm font-semibold" title={providerEditingId}>{effectiveLabel}</h3>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => setActiveProvider(providerEditingId)}
                      disabled={providersActiveId === providerEditingId}
                      className="settings-default-action"
                    >
                      {providersActiveId === providerEditingId ? <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" /> : <Star className="mr-1.5 h-3.5 w-3.5" />}
                      {t(providersActiveId === providerEditingId ? "settings:providers.active.label" : "settings:providers.setActive")}
                    </Button>
                    {!isBuiltInProviderId(providerEditingId) && (
                    <Button aria-label={t("settings:providers.remove")} variant="ghost" size="icon-sm" onClick={() => removeCustomProvider(providerEditingId)} className="text-red-500">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>

                {isBuiltInSessionProviderId(providerEditingId) && (
                  <EngineFiles providerId={providerEditingId} roots={engineRoots[providerEditingId]} onOpenRoot={openPathInSystem} onRuleCreated={handleRuleCreated} />
                )}

                <div className="settings-engine-fields mt-3 grid gap-3">
                  {!isBuiltInProviderId(providerEditingId) && (
                    <div className="space-y-1.5">
                      <Label htmlFor="engine-name">{t("settings:providers.fields.name")}</Label>
                      <Input
                        id="engine-name"
                        value={editingItem.displayName || ""}
                        onChange={(e: any) => updateProviderItem(providerEditingId, { displayName: String(e?.target?.value || "") })}
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="engine-command">{t("settings:providers.fields.startupCmd")}</Label>
                    <Input
                      id="engine-command"
                      value={startupCmdValue}
                      disabled={startupCmdLocked}
                      placeholder={providerEditingId === "terminal"
                        ? (t("settings:providers.fields.startupCmdTerminalPlaceholder") as string)
                        : (defaultStartupCmd || (t("settings:providers.fields.startupCmdPlaceholder") as string))}
                      onChange={(e: any) => updateProviderItem(providerEditingId, { startupCmd: String(e?.target?.value || "") })}
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t("settings:providers.fields.envTerminal")}</Label>
                    <Select value={editingEnv.terminal} onValueChange={(v) => handleTerminalChange(v as TerminalMode)}>
                      <SelectTrigger aria-label={t("settings:providers.fields.envTerminal")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="wsl">{t("settings:terminalMode.wsl")}</SelectItem>
                        <SelectItem value="pwsh" disabled={pwshAvailable === false}>{t("settings:terminalMode.pwsh")}</SelectItem>
                        <SelectItem value="windows">{t("settings:terminalMode.windows")}</SelectItem>
                        <SelectItem value="cmd">{t("settings:terminalMode.cmd")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {editingEnv.terminal === "wsl" && (
                    <div className="flex flex-col gap-1.5">
                      <Label>{t("settings:providers.fields.envDistro")}</Label>
                      <Select value={editingEnv.distro} onValueChange={(v) => updateProviderEnv(providerEditingId, { distro: v })}>
                        <SelectTrigger aria-label={t("settings:providers.fields.envDistro")}>
                          <SelectValue placeholder={t("settings:terminalPlaceholder")} />
                        </SelectTrigger>
                        <SelectContent>
                        {availableDistros.length > 0 ? (
                          availableDistros.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)
                        ) : (
                          <SelectItem value={editingEnv.distro || ""}>{editingEnv.distro || t("settings:providers.fields.envDistroNoDistros")}</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-xs text-[var(--cf-text-secondary)]">
                  <Info className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate" title={pwshAvailable === true ? pwshDetectedText : undefined}>{pwshAvailable === null ? t("settings:terminalMode.pwshDetecting")
                    : pwshAvailable === "unknown" ? t("settings:terminalMode.pwshUnknown")
                    : pwshAvailable ? pwshDetectedText : t("settings:terminalMode.pwshUnavailable")}</span>
                </div>
                {yoloSupported && (
                  <div className="settings-toggle mt-3 border-t border-[var(--cf-border)] pt-3">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={t("settings:providers.fields.yolo")}
                      aria-describedby="settings-yolo-help"
                      checked={yoloEnabled}
                      onChange={(event) => {
                        if (!event.target.checked) updateProviderItem(providerEditingId, { startupCmd: undefined });
                        else if (yoloPresetCmd) updateProviderItem(providerEditingId, { startupCmd: yoloPresetCmd });
                      }}
                    />
                    <div>
                      <span className="font-medium">{t("settings:providers.fields.yolo")}</span>
                      <p id="settings-yolo-help">{t("settings:providers.fields.yoloHelp")}</p>
                    </div>
                  </div>
                )}
                <details className="settings-details mt-3 border-t border-[var(--cf-border)] pt-3">
                  <summary>{t("settings:providers.fields.icon")}</summary>
                  <div className="mt-3 flex flex-wrap gap-4">
                    {/* Light/Default Icon */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-lg border border-slate-100 dark:border-white/10 bg-slate-50 dark:bg-black/20 flex items-center justify-center">
                          {effectiveIcon ? <img src={effectiveIcon} className="h-6 w-6 object-contain" alt="" /> : <ImageIcon className="h-5 w-5 text-slate-300" />}
                        </div>
                        <div className="flex flex-col gap-1">
                              <span className="text-xs font-medium">{t("settings:providers.fields.iconLight")}</span>
                              <div className="flex gap-2">
                                <input
                                  ref={iconFileInputRefLight}
                                  type="file"
                                  className="hidden"
                                  accept="image/*,.svg"
                                  onChange={handleLightIconFileChange}
                                />
                                <Button variant="outline" size="xs" onClick={triggerLightIconPicker} className="h-7 text-xs px-2 dark:border-white/10 dark:hover:bg-white/5">
                                  {t("settings:providers.fields.iconUpload")}
                                </Button>
                                {hasLightOverride && (
                                  <Button variant="ghost" size="xs" onClick={() => updateProviderItem(providerEditingId, { iconDataUrl: "" })} className="h-7 text-xs px-2 text-red-500">
                                {t("settings:providers.fields.iconClear")}
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Dark Mode Icon Option */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-lg border border-white/5 bg-black/40 flex items-center justify-center">
                          {effectiveIconDarkPreview ? <img src={effectiveIconDarkPreview} className="h-6 w-6 object-contain" alt="" /> : <ImageIcon className="h-5 w-5 text-white/5" />}
                        </div>
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium">{t("settings:providers.fields.iconDark")}</span>
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label={t("settings:providers.fields.iconDarkEnable")}
                            disabled={providerEditingId === "codex"}
                            checked={darkOverrideEnabled}
                            onChange={(event) => event.target.checked ? setDarkIconEditingId(providerEditingId) : clearDarkIcon()}
                          />
                              </div>
                              <div className="flex gap-2">
                                <input
                                  ref={iconFileInputRefDark}
                                  type="file"
                                  className="hidden"
                                  accept="image/*,.svg"
                                  disabled={!darkOverrideEnabled}
                                  onChange={handleDarkIconFileChange}
                                />
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={triggerDarkIconPicker}
                              disabled={!darkOverrideEnabled}
                              className="h-7 text-xs px-2 dark:border-white/10 dark:hover:bg-white/5"
                            >
                              {t("settings:providers.fields.iconUpload")}
                            </Button>
                            {editingItem.iconDataUrlDark && (
                              <Button variant="ghost" size="xs" onClick={clearDarkIcon}>
                                {t("settings:providers.fields.iconClear")}
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </details>
              </div>

              {providerEditingId === "codex" && (
                <div className="settings-group">
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={codexUltrafastMenu}
                      onChange={(e) => setCodexUltrafastMenu(e.target.checked)}
                    />
                    <span>
                      <span className="block text-sm font-bold">{t("settings:providers.codexUltrafast.label")}</span>
                      <span className="mt-1 block text-xs leading-relaxed">{t("settings:providers.codexUltrafast.desc")}</span>
                    </span>
                  </label>
                </div>
              )}

              {providerEditingId === "claude" && (
                <div className="settings-group">
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={claudeCodeDisableNonessentialTraffic}
                      onChange={(e) => setClaudeCodeDisableNonessentialTraffic(e.target.checked)}
                    />
                    <span>
                      <span className="block text-sm font-bold">{t("settings:providers.claudeCode.disableNonessentialTraffic.label")}</span>
                      <span className="mt-1 block text-xs leading-relaxed">{t("settings:providers.claudeCode.disableNonessentialTraffic.desc")}</span>
                    </span>
                  </label>
                  <label className="settings-toggle">
                    <input type="checkbox" role="switch" checked={claudeCodeReadAgentHistory} onChange={(event) => setClaudeCodeReadAgentHistory(event.target.checked)} />
                    <div>
                      <h4 className="text-sm font-medium">{t("settings:providers.claudeCode.readAgentHistory.label")}</h4>
                      <p>{t("settings:providers.claudeCode.readAgentHistory.desc")}</p>
                    </div>
                  </label>
                </div>
              )}
            </div>
          ),
        };
      }
      if (key === "gitWorktree") {
        return {
          key,
          title: t("settings:sections.gitWorktree.title"),
          description: t("settings:sections.gitWorktree.desc"),
          content: (
            <div className="space-y-3">
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:gitWorktree.tools.title")}</h3>
                <div className="settings-body settings-tools">
                  <SettingsRow label={t("settings:gitWorktree.gitPath.label")} help={t("settings:gitWorktree.gitPath.help")}>
                    <Input
                      aria-label={t("settings:gitWorktree.gitPath.label")}
                      value={gitWorktreeGitPath}
                      onChange={(event) => setGitWorktreeGitPath(event.target.value)}
                      title={gitWorktreeGitPath || gitWorktreeDetectedGitPath}
                      placeholder={gitWorktreeDetectingPaths ? t("settings:gitWorktree.gitPath.detecting")
                        : gitWorktreeDetectedGitPath || t("settings:gitWorktree.gitPath.notDetected")}
                      className="font-mono"
                    />
                  </SettingsRow>
                  <SettingsRow
                    label={t("settings:gitWorktree.externalGitTool.label")}
                    help={t("settings:gitWorktree.externalGitTool.help", { path: "{path}" })}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <Select
                        value={gitWorktreeExternalGitToolId}
                        onValueChange={(v) => setGitWorktreeExternalGitToolId(v as ExternalGitToolId)}
                      >
                        <SelectTrigger aria-label={t("settings:gitWorktree.externalGitTool.label")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="rider">Rider</SelectItem>
                          <SelectItem value="sourcetree">SourceTree</SelectItem>
                          <SelectItem value="fork">Fork</SelectItem>
                          <SelectItem value="gitkraken">GitKraken</SelectItem>
                          <SelectItem value="custom">{t("settings:gitWorktree.externalGitTool.custom")}</SelectItem>
                        </SelectContent>
                      </Select>
                      {gitWorktreeExternalGitToolId === "custom" && (
                        <Input
                          aria-label={t("settings:gitWorktree.externalGitTool.custom")}
                          value={gitWorktreeExternalGitToolCustomCommand}
                          onChange={(event) => setGitWorktreeExternalGitToolCustomCommand(event.target.value)}
                          title={gitWorktreeExternalGitToolCustomCommand}
                          placeholder={t("settings:gitWorktree.externalGitTool.customPlaceholder", { path: "{path}" })}
                          className="font-mono"
                        />
                      )}
                    </div>
                  </SettingsRow>
                  <SettingsRow
                    label={t("settings:gitWorktree.terminalCommand.label")}
                    help={t("settings:gitWorktree.terminalCommand.help", { path: "{path}" })}
                  >
                    <Input
                      aria-label={t("settings:gitWorktree.terminalCommand.label")}
                      value={gitWorktreeTerminalCommand}
                      onChange={(event) => setGitWorktreeTerminalCommand(event.target.value)}
                      title={gitWorktreeTerminalCommand || gitWorktreeDetectedGitBashPath}
                      placeholder={gitWorktreeDetectingPaths ? t("settings:gitWorktree.terminalCommand.detecting")
                        : gitWorktreeDetectedGitBashPath || t("settings:gitWorktree.terminalCommand.notDetectedGitBash")}
                      className="font-mono"
                    />
                  </SettingsRow>
                </div>
              </section>
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:gitWorktree.behavior.title")}</h3>
                <div className="settings-body">
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={gitWorktreeAutoCommitEnabled}
                      onChange={(event) => setGitWorktreeAutoCommitEnabled(event.target.checked)}
                    />
                    <div className="min-w-0">
                      <div className="font-medium">{t("settings:gitWorktree.autoCommit.label")}</div>
                      <p>{t("settings:gitWorktree.autoCommit.desc")}</p>
	                    </div>
	                  </label>

                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={gitWorktreeCopyRulesOnCreate}
                      onChange={(event) => setGitWorktreeCopyRulesOnCreate(event.target.checked)}
                    />
                    <div className="min-w-0">
                      <div className="font-medium">{t("settings:gitWorktree.copyRules.label")}</div>
                      <p>{t("settings:gitWorktree.copyRules.desc")}</p>
                    </div>
                  </label>
                </div>
              </section>
              <details className="settings-details">
                <summary>{t("settings:gitWorktree.intro.title")}</summary>
                <p className="whitespace-pre-line">{t("settings:gitWorktree.intro.desc")}</p>
              </details>
            </div>
          ),
        };
      }
      if (key === "notifications") {
        return {
          key,
          title: t("settings:sections.notifications.title"),
          description: t("settings:sections.notifications.desc"),
          content: (
            <div className="space-y-3">
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:notifications.label")}</h3>
                <div className="settings-body">
                  <p className="text-sm text-slate-500 dark:text-[var(--cf-text-secondary)]">{t("settings:notifications.help")}</p>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={notifications.badge}
                      onChange={(event) => {
                        const next = { ...notifications, badge: event.target.checked };
                        setNotifications(next);
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:notifications.badge.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:notifications.badge.desc")}
                      </p>
                    </div>
                  </label>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={notifications.system}
                      onChange={(event) => {
                        const next = { ...notifications, system: event.target.checked };
                        setNotifications(next);
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:notifications.system.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:notifications.system.desc")}
                      </p>
                    </div>
                  </label>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={notifications.sound}
                      onChange={(event) => {
                        const next = { ...notifications, sound: event.target.checked };
                        setNotifications(next);
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:notifications.sound.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:notifications.sound.desc")}
                      </p>
                    </div>
                  </label>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={notifications.subagent}
                      onChange={(event) => {
                        const next = { ...notifications, subagent: event.target.checked };
                        setNotifications(next);
                      }}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:notifications.subagent.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:notifications.subagent.desc")}
                      </p>
                    </div>
                  </label>
                </div>
              </section>
            </div>
          ),
        };
      }
      if (key === "capture") return {
        key,
        title: t("capture:settingsTitle"),
        description: t("capture:settings"),
        content: <CaptureSettingsSection focus={captureFocus} value={capture} onChange={patch => setCapture(prev => mergeCapture(prev, patch))} />,
      };
      if (key === "terminal") {
        return {
          key,
          title: t("settings:sections.terminal.title"),
          description: t("settings:sections.terminal.desc"),
          content: (
            <div className="space-y-3">
              <section className="settings-group">
                <SettingsRow label={t("settings:messageSendShortcut.label")} help={t("settings:messageSendShortcut.help")}>
                  <Select value={messageSendShortcut} onValueChange={(value) => setMessageSendShortcut(value === "enter" ? "enter" : "ctrl_enter")}>
                    <SelectTrigger aria-label={t("settings:messageSendShortcut.label")}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ctrl_enter">{t("settings:messageSendShortcut.ctrl_enter")}</SelectItem>
                      <SelectItem value="enter">{t("settings:messageSendShortcut.enter")}</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingsRow>
                <SettingsRow label={t("settings:sendMode.label")} help={t("settings:sendMode.help")}>
                  <Select value={sendMode} onValueChange={(v) => setSendMode(v as SendMode)}>
                    <SelectTrigger aria-label={t("settings:sendMode.label")}>
                      <span className="truncate text-left">
                        {sendMode === "write_and_enter"
                          ? t("settings:sendMode.write_and_enter")
                          : t("settings:sendMode.write_only")}
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="write_only">{t("settings:sendMode.write_only")}</SelectItem>
                      <SelectItem value="write_and_enter">{t("settings:sendMode.write_and_enter")}</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingsRow>
                <SettingsRow label={t("settings:projectPathStyle.label")} help={t("settings:projectPathStyle.help")}>
                  <Select value={pathStyle} onValueChange={(v) => setPathStyle(v as PathStyle)}>
                    <SelectTrigger aria-label={t("settings:projectPathStyle.label")}>
                      <span className="truncate text-left">
                        {pathStyle === "absolute"
                          ? t("settings:projectPathStyle.absolute")
                          : t("settings:projectPathStyle.relative")}
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="absolute">{t("settings:projectPathStyle.absolute")}</SelectItem>
                      <SelectItem value="relative">{t("settings:projectPathStyle.relative")}</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingsRow>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={dragDropWarnOutsideProject}
                      onChange={(event) => setDragDropWarnOutsideProject(event.target.checked)}
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                        {t("settings:dragDrop.warnOutsideProject.label")}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                        {t("settings:dragDrop.warnOutsideProject.desc")}
                      </p>
                    </div>
                  </label>
              </section>
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:terminalTheme.label")}</h3>
                <div className="settings-body">
                  <p className="text-sm text-slate-500">{t("settings:terminalTheme.help")}</p>
                  <div className="settings-palettes">
                    {TERMINAL_THEME_OPTIONS.map((option) => {
                      const isActive = option.id === terminalTheme;
                      const palette = option.palette;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => {
                            setTerminalTheme(option.id);
                            onPreviewColors?.({ theme, terminalTheme: option.id });
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className="shrink-0 rounded border border-[var(--cf-border)] px-2 py-1 font-mono"
                            style={{
                              backgroundColor: palette.background,
                              color: palette.foreground,
                            }}
                          >
                            Aa
                          </span>
                          {t(`settings:terminalTheme.options.${option.id}`)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>
              <section className="settings-group">
                <h3 className="settings-heading">{t("settings:terminalFont.label")}</h3>
                <div className="settings-body">
                  <p className="pb-1 text-sm text-slate-500">{t("settings:terminalFont.help")}</p>
                  <SettingsRow
                    label={t("settings:terminalFont.installedLabel")}
                    help={t(`settings:terminalFont.${resolvedPreviewFont.isFallback ? "fallback" : "effective"}`, { name: resolvedPreviewFont.name })}
                  >
                    {installedFonts.length > 0 ? (
                      <div className="flex min-w-0 items-stretch gap-2">
                        <Select
                          value={currentPrimaryFont || ""}
                          onValueChange={(name) => {
                            const stack = buildTerminalFontStack(name);
                            setTerminalFontFamily(stack);
                          }}
                        >
                          <SelectTrigger className="flex-1" aria-label={t("settings:terminalFont.installedLabel")}>
                            <span className="truncate text-left">{currentPrimaryFont || (t("settings:terminalFont.installedPlaceholder") as string)}</span>
                          </SelectTrigger>
                          <SelectContent fitContent>
                            {visibleFontList.map((name) => (
                              <SelectItem key={name} value={name}>{name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <div className="settings-stepper">
                          <button
                            type="button"
                            aria-label={t('settings:terminalFont.prev') as string}
                            title={t('settings:terminalFont.prev') as string}
                            disabled={visibleFontList.length === 0 || currentFontIndex <= 0}
                            onClick={() => {
                              try {
                                const list = visibleFontList;
                                if (list.length === 0) return;
                                const curIdx = currentFontIndex >= 0 ? currentFontIndex : 0;
                                if (curIdx <= 0) return;
                                const next = list[curIdx - 1];
                                if (next) setTerminalFontFamily(buildTerminalFontStack(next));
                              } catch { }
                            }}
                          >
                            <ChevronUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={t('settings:terminalFont.next') as string}
                            title={t('settings:terminalFont.next') as string}
                            disabled={
                              visibleFontList.length === 0 ||
                              (currentFontIndex !== -1 && currentFontIndex >= visibleFontList.length - 1)
                            }
                            onClick={() => {
                              try {
                                const list = visibleFontList;
                                if (list.length === 0) return;
                                const curIdx = currentFontIndex;
                                if (curIdx === -1) {
                                  const first = list[0];
                                  if (first) setTerminalFontFamily(buildTerminalFontStack(first));
                                  return;
                                }
                                if (curIdx >= list.length - 1) return;
                                const next = list[curIdx + 1];
                                if (next) setTerminalFontFamily(buildTerminalFontStack(next));
                              } catch { }
                            }}
                          >
                            <ChevronDown className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p>{installedLoading ? t("settings:loading") : t("settings:terminalFont.installedNone")}</p>
                    )}
                  </SettingsRow>
                  {installedFonts.length > 0 && (
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={showAllFonts}
                        onChange={(e) => setShowAllFonts(e.target.checked)}
                      />
                      <div>
                        <div className="text-sm font-medium">{t("settings:terminalFont.showAll")}</div>
                        <p>{t("settings:terminalFont.showAllHint")}</p>
                      </div>
                    </label>
                  )}
                  <SettingsRow
                    label={t("settings:terminalFont.size")}
                    help={t("settings:terminalFont.sizeRange", { min: MIN_TERMINAL_FONT_SIZE, max: MAX_TERMINAL_FONT_SIZE })}
                  >
                    <div className="flex min-w-0 items-stretch gap-2">
                      <div className="relative min-w-0 flex-1">
                        <Input
                          type="number"
                          aria-label={t("settings:terminalFont.size")}
                          className="!pr-8 tabular-nums"
                          min={MIN_TERMINAL_FONT_SIZE}
                          max={MAX_TERMINAL_FONT_SIZE}
                          step={1}
                          value={fontSizeInput}
                          onChange={(event) => setFontSizeInput(event.target.value)}
                          onBlur={() => setFontSizeInput(String(terminalFontSize))}
                        />
                        <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-[var(--cf-panel-secondary)]">px</span>
                      </div>
                      <div className="settings-stepper">
                        {/* 与上方两个字体切换按钮等宽，让两行输入框左右对齐 */}
                        <button
                          type="button"
                          className="!w-[60px]"
                          aria-label={t("settings:terminalFont.resetSize", { size: DEFAULT_TERMINAL_FONT_SIZE })}
                          title={t("settings:terminalFont.resetSize", { size: DEFAULT_TERMINAL_FONT_SIZE })}
                          disabled={fontSizeInput === String(DEFAULT_TERMINAL_FONT_SIZE)}
                          onClick={() => setFontSizeInput(String(DEFAULT_TERMINAL_FONT_SIZE))}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </SettingsRow>

                  <div className="pt-1">
                    <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4">
                      <div className="font-medium">{t("settings:terminalFont.previewTitle")}</div>
                      <p>{t("settings:terminalTheme.previewNote", { theme: t(`settings:terminalTheme.options.${terminalTheme}`) })}</p>
                    </div>
                    <div
                      className="rounded-[7px] border border-[var(--cf-border)] px-4 py-3 font-mono whitespace-nowrap overflow-x-auto"
                      style={{
                        fontFamily: terminalFontFamily || DEFAULT_TERMINAL_FONT_FAMILY,
                        fontSize: terminalFontSize,
                        backgroundColor: previewTheme.palette.background,
                        color: previewTheme.palette.foreground,
                      }}
                    >
                      {t("settings:terminalFont.preview")}
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-group">
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cf-accent)] [&::-webkit-details-marker]:hidden">
                    <div className="min-w-0">
                      <h3 className="settings-subtitle">{t("settings:terminalCapabilities.label")}</h3>
                      <p className="mt-0.5 font-normal">
                        {t("settings:terminalCapabilities.help")}
                      </p>
                    </div>
                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" />
                  </summary>
                  <div className="settings-body mt-3">
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={terminalCapabilities.normalizeTerm}
                        onChange={(event) => setTerminalCapabilities((current) => ({ ...current, normalizeTerm: event.target.checked }))}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                          {t("settings:terminalCapabilities.normalizeTerm.label")}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                          {t("settings:terminalCapabilities.normalizeTerm.desc")}
                        </p>
                      </div>
                    </label>
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={terminalCapabilities.trueColor}
                        onChange={(event) => setTerminalCapabilities((current) => ({ ...current, trueColor: event.target.checked }))}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                          {t("settings:terminalCapabilities.trueColor.label")}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                          {t("settings:terminalCapabilities.trueColor.desc")}
                        </p>
                      </div>
                    </label>
                    <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                      {t("settings:terminalCapabilities.note")}
                    </p>
                  </div>
                </details>
              </section>

              {/^win/i.test(navigator.platform) && (
                <section className="settings-group" role="radiogroup" aria-labelledby="settings-terminal-channel">
                  <h3 id="settings-terminal-channel" className="settings-subtitle">{t("settings:terminalChannel.label")}</h3>
                  <p className="mt-0.5">{t("settings:terminalChannel.help")}</p>
                  <div className="settings-body mt-3">
                    {([[1, "one"], [4, "four"], [0, "all"]] as const).map(([value, key]) => (
                      <label key={key} className="settings-toggle">
                        <input
                          type="radio"
                          name="settings-terminal-channel"
                          className="h-4 w-4 shrink-0"
                          checked={terminalCapabilities.terminalsPerChannel === value}
                          onChange={() => setTerminalCapabilities((current) => ({ ...current, terminalsPerChannel: value }))}
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                            {t(`settings:terminalChannel.${key}.label`)}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                            {t(`settings:terminalChannel.${key}.desc`)}
                          </p>
                        </div>
                      </label>
                    ))}
                    <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">
                      {t("settings:terminalChannel.note")}
                    </p>
                  </div>
                </section>
              )}

            </div>
          ),
        };
      }
      if (key === "accounts") {
        return {
          key,
          title: t("settings:sections.accounts.title"),
          description: t(accountPreview ? "settings:accountPreview.description" : "settings:sections.accounts.desc"),
          content: accountPreview?.Panel ? <accountPreview.Panel theme={theme === "system" ? systemTheme : theme} /> : (
            <AccountUsage
              initialProvider={values.providers?.activeId || "codex"}
              environments={values.providers?.env ?? {}}
              installGate={installGate}
              openProxy={openInstallProxy}
              theme={theme === "system" ? systemTheme : theme}
              recordEnabled={codexAccount.recordEnabled}
              onRecordEnabledChange={(recordEnabled) => setCodexAccount({ recordEnabled })}
            />
          ),
        };
      }
      if (key === "networkAccount") {
        return {
          key,
          title: t("settings:network.label"),
          description: t("settings:network.desc"),
          content: (
            <div className="space-y-3">
              <section className="settings-group">
                <div className="settings-body">
                  <p className="text-sm text-slate-500 dark:text-[var(--cf-text-secondary)]">{t("settings:network.desc")}</p>
                  <div className="settings-tools">
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={network.proxyEnabled}
                        onChange={(e) => setNetwork((v) => ({ ...v, proxyEnabled: e.target.checked }))}
                      />
                      <div>
                        <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">{t("settings:network.enable")}</div>
                        <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">{t("settings:network.enableDesc")}</p>
                      </div>
                    </label>
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={network.terminalProxyEnabled}
                        onChange={(e) => setNetwork((v) => ({ ...v, terminalProxyEnabled: e.target.checked }))}
                      />
                      <div>
                        <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">{t("settings:network.terminalEnable")}</div>
                        <p className="text-xs text-slate-500 dark:text-[var(--cf-text-secondary)]">{t("settings:network.terminalEnableDesc")}</p>
                      </div>
                    </label>
                    <div className="settings-row">
                      <div className="font-medium">{t("settings:network.mode")}</div>
                      <div>
                        <Select
                          value={network.proxyMode}
                          onValueChange={(v) => setNetwork((s) => ({ ...s, proxyMode: v as any }))}
                        >
                          <SelectTrigger disabled={!network.proxyEnabled}>
                            <span className="truncate text-left">
                              {network.proxyMode === "system"
                                ? t("settings:network.modeSystem")
                                : t("settings:network.modeCustom")}
                            </span>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="system">{t("settings:network.modeSystem")}</SelectItem>
                            <SelectItem value="custom">{t("settings:network.modeCustom")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="settings-row">
                      <div className="font-medium">{t("settings:network.customUrl")}</div>
                      <Input
                        disabled={!network.proxyEnabled || network.proxyMode !== "custom"}
                        value={network.proxyUrl}
                        onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setNetwork((s) => ({ ...s, proxyUrl: (e.target as any).value }))}
                        placeholder="http://127.0.0.1:7890"
                      />
                    </div>
                    <div className="settings-row">
                      <div className="font-medium">{t("settings:network.noProxy")}</div>
                      <Input
                        disabled={!network.proxyEnabled}
                        value={network.noProxy}
                        onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setNetwork((s) => ({ ...s, noProxy: (e.target as any).value }))}
                        placeholder="localhost,127.0.0.1,.corp,.local"
                      />
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ),
        };
      }
      return {
        key,
        title: t("settings:sections.data.title"),
        description: t("settings:sections.data.desc"),
        content: (
            <div className="space-y-3">
              <section className="settings-group" role="region" aria-labelledby="settings-storage-sessions">
                <h3 id="settings-storage-sessions" className="settings-heading">{t("settings:dataStorage.sessionFiles")}</h3>
                <div className="settings-body">
                {/^win/i.test(navigator.platform) && (
                  <label className="settings-toggle">
                    <input type="checkbox" role="switch" checked={includeWslHistory} onChange={(event) => setIncludeWslHistory(event.target.checked)} />
                    <span>
                      <span className="block font-medium">{t("settings:historyCleanup.includeWsl")}</span>
                      <span className="text-[var(--cf-text-secondary)]">{t("settings:historyCleanup.includeWslDesc")}</span>
                    </span>
                  </label>
                )}
                <div className="settings-action">
                  <div className="min-w-0 flex-1 basis-64">
                    <h4 className="text-sm font-medium">{t("settings:historyCleanup.label")}</h4>
                    <p className="text-sm text-[var(--cf-text-secondary)]">{t("settings:historyCleanup.desc")}</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={cleanupScanning || cleanupRunning}
                    onClick={async () => {
                      try {
                        setCleanupScanning(true);
                        setCleanupResult(null);
                        const res = await window.host?.history?.findEmptySessions?.();
                        if (!res?.ok) throw new Error(res?.error);
                        setCleanupList(res.candidates ?? []);
                        setCleanupNetworkIncomplete(res.networkIncomplete === true);
                        setCleanupOpen(true);
                      } catch {
                        setCleanupFeedback({
                          open: true,
                          message: t("settings:historyCleanup.scanFailed") as string,
                          isError: true,
                        });
                      } finally {
                        setCleanupScanning(false);
                      }
                    }}
                  >
                    {cleanupScanning ? t("settings:historyCleanup.scanning") : t("settings:historyCleanup.scan")}
                  </Button>
                  {cleanupResult && (
                    <span className="w-full text-xs text-[var(--cf-text-secondary)]">
                      {t("settings:historyCleanup.result", {
                        ok: cleanupResult.ok,
                        notFound: cleanupResult.notFound,
                        failed: cleanupResult.failed,
                      })}
                    </span>
                  )}
                </div>
                <div className="settings-action">
                  <div className="min-w-0 flex-1 basis-64">
                    <h4 className="text-sm font-medium">{t("settings:orphanedSubagents.label")}</h4>
                    <p className="text-sm text-[var(--cf-text-secondary)]">{t("settings:orphanedSubagents.desc")}</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={orphanedSubagentScanning || orphanedSubagentRunning}
                    onClick={() => { void handleScanOrphanedSubagents(); }}
                  >
                    {orphanedSubagentScanning
                      ? t("settings:orphanedSubagents.scanning")
                      : t("settings:orphanedSubagents.scan")}
                  </Button>
                  {orphanedSubagentResult && (
                    <span className="w-full text-xs text-[var(--cf-text-secondary)]">
                      {t("settings:orphanedSubagents.result", orphanedSubagentResult)}
                    </span>
                  )}
                </div>
                <details className="settings-details">
                  <summary>{t("settings:dataStorage.sessionRoots")}</summary>
                  <div className="space-y-3 text-[var(--cf-text-primary)]">
                    {SESSION_PROVIDERS.map((provider) => (
                      <section key={provider} className="space-y-1">
                        <h4 className="text-sm font-medium">{t(`providers:items.${provider}`)}</h4>
                        <EngineFiles providerId={provider} roots={engineRoots[provider]} onOpenRoot={openPathInSystem} onRuleCreated={handleRuleCreated} storage />
                      </section>
                    ))}
                  </div>
                </details>
              </div>
            </section>
              <section className="settings-group" role="region" aria-labelledby="settings-storage-cache">
                <h3 id="settings-storage-cache" className="settings-heading">{t("settings:appData.label")}</h3>
                <div className="settings-body">
                <div className="settings-inset space-y-3 p-3 text-xs">
                  <div>
                    <span className="text-[var(--cf-text-secondary)]">{t("settings:appData.pathLabel")}</span>
                    <div className="mt-1 break-all select-all font-mono text-xs">
                      {storageInfo?.path || (t("settings:appData.pathUnknown") as string)}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <div className="text-[var(--cf-text-secondary)]">{t("settings:appData.sizeLabel")}</div>
                      <div className="mt-1 text-sm font-medium">
                        {storageInfo ? formatBytes(storageInfo.totalBytes) : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--cf-text-secondary)]">{t("settings:appData.dirLabel")}</div>
                      <div className="mt-1 text-sm font-medium">
                        {storageInfo ? storageInfo.dirCount : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--cf-text-secondary)]">{t("settings:appData.fileLabel")}</div>
                      <div className="mt-1 text-sm font-medium">
                        {storageInfo ? storageInfo.fileCount : "—"}
                      </div>
                    </div>
                  </div>
                  <div className="text-xs text-[var(--cf-text-secondary)]" aria-live="polite">
                    {storageInfo
                      ? t("settings:appData.updatedAt", {
                        value: new Date(storageInfo.collectedAt).toLocaleString(),
                      })
                      : storageLoading
                        ? (t("settings:appData.loading") as string)
                        : storageError ? null : t("settings:appData.awaitingRefresh")}
                  </div>
                </div>
                <p className="text-sm text-[var(--cf-text-secondary)]">{t("settings:appData.desc")}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={storageLoading || storageClearing || storagePurging}
                    onClick={refreshAppDataInfo}
                  >
                    {storageLoading ? t("settings:appData.refreshing") : t("settings:appData.refresh")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={storageLoading || storageClearing || storagePurging}
                    onClick={() => {
                      setStoragePreserveSettings(true);
                      setStorageConfirmOpen(true);
                    }}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />{" "}
                    {storageClearing ? t("settings:appData.cleaning") : t("settings:appData.clean")}
                  </Button>
                </div>
                {storageError && <div role="alert" className="text-sm text-red-600 dark:text-[var(--cf-red)]">{storageError}</div>}
                <HistoryCacheSection disabled={storageClearing || storagePurging} />
              </div>
            </section>
              <RecordingStorage />
              <section className="settings-group" role="region" aria-label={t("capture:instanceHistory")}>
                <CaptureRecords />
              </section>
              <section className="settings-group" role="region" aria-labelledby="settings-storage-instances">
                <h3 id="settings-storage-instances" className="settings-heading">{t("settings:dataStorage.instances")}</h3>
                <div className="settings-body">
                {([
                  {
                    key: "autoProfiles", info: autoProfilesInfo, loading: autoProfilesLoading,
                    cleaning: autoProfilesCleaning, error: autoProfilesError,
                    refresh: refreshAutoProfilesInfo, confirm: setAutoProfilesConfirmOpen,
                  },
                  {
                    key: "worktreeProfiles", info: worktreeProfilesInfo, loading: worktreeProfilesLoading,
                    cleaning: worktreeProfilesCleaning, error: worktreeProfilesError,
                    refresh: refreshWorktreeProfilesInfo, confirm: setWorktreeProfilesConfirmOpen,
                  },
                ] as const).map(({ key: profileKey, info, loading, cleaning, error, refresh, confirm: setConfirmOpen }, index) => (
                  <section key={profileKey} className={cn("space-y-3", index > 0 && "border-t border-[var(--cf-border)] pt-4")}>
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold">{t(`settings:${profileKey}.label`)}</h4>
                      <p className="text-sm text-[var(--cf-text-secondary)]">{t(`settings:${profileKey}.desc`)}</p>
                    </div>
                    <div className="settings-inset space-y-2 p-3 text-xs">
                      <dl className="grid grid-cols-2 gap-2">
                        <div>
                          <dt className="text-[var(--cf-text-secondary)]">{t(`settings:${profileKey}.countLabel`)}</dt>
                          <dd className="mt-1 text-sm font-medium">{info ? info.count : "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--cf-text-secondary)]">{t(`settings:${profileKey}.sizeLabel`)}</dt>
                          <dd className="mt-1 text-sm font-medium">{info ? formatBytes(info.totalBytes) : "—"}</dd>
                        </div>
                      </dl>
                      {!!info?.items.length && (
                        <ul className="max-h-48 divide-y divide-[var(--cf-border)] overflow-auto">
                          {info.items.map((item) => (
                            <li key={item.path} className="flex items-center gap-2 py-1.5">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="truncate font-medium" title={item.profileId}>{item.profileId}</span>
                                  {item.isCurrent && (
                                    <span className="shrink-0 text-[var(--cf-text-secondary)]">{t(`settings:${profileKey}.current`)}</span>
                                  )}
                                </div>
                                <div className="truncate select-all font-mono text-[var(--cf-text-secondary)]" title={item.path}>{item.path}</div>
                              </div>
                              <span className="shrink-0 text-[var(--cf-text-secondary)]">{formatBytes(item.totalBytes)}</span>
                              <Button size="xs" variant="ghost" onClick={() => openPathInSystem(item.path)}>{t("common:open")}</Button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {!info?.items.length && !error && (
                        <p className="text-[var(--cf-text-secondary)]">
                          {t(`settings:${profileKey}.${loading ? "loading" : "empty"}`)}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={loading || cleaning}
                        onClick={refresh}
                      >
                        {t(`settings:${profileKey}.${loading ? "refreshing" : "refresh"}`)}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={loading || cleaning || !info?.items.some((item) => !item.isCurrent)}
                        onClick={() => setConfirmOpen(true)}
                      >
                        {t(`settings:${profileKey}.${cleaning ? "cleaning" : "cleanup"}`)}
                      </Button>
                    </div>
                    {error && <p role="alert" className="text-sm text-red-600 dark:text-[var(--cf-red)]">{error}</p>}
                  </section>
                ))}
              </div>
            </section>
              <section className="settings-group">
              <details>
                <summary className="settings-subtitle cursor-pointer">
                  {t("settings:dataStorage.advanced")}
                </summary>
                <div className="settings-body mt-3 space-y-3">
                  <h4 className="text-sm font-semibold">{t("settings:debug.label")}</h4>
                  <p className="text-sm text-[var(--cf-text-secondary)]">{t("settings:debug.help")}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      disabled={!storageInfo?.path}
                      onClick={() => storageInfo?.path && void openPathInSystem(joinNativePath(storageInfo.path, "debug.config.jsonc"))}
                    >
                      {t("settings:debug.open")}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        try {
                          const result = await window.host.debug?.reset?.();
                          showNotice(t(result?.ok ? "settings:debug.resetDone" : "settings:debug.resetFailed"));
                        } catch {
                          showNotice(t("settings:debug.resetFailed"));
                        }
                      }}
                    >
                      {t("settings:debug.reset")}
                    </Button>
                  </div>
                  <div className="space-y-2 border-t border-[var(--cf-border)] pt-3">
                    <p className="text-sm text-[var(--cf-text-secondary)]">{t("settings:dataStorage.purgeDescription")}</p>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={storagePurging || storageClearing}
                      onClick={() => setStoragePurgeConfirmOpen(true)}
                    >
                      <Power className="mr-2 h-4 w-4" />
                      {storagePurging ? t("settings:appData.fullPurging") : t("settings:appData.fullPurge")}
                    </Button>
                  </div>
                </div>
              </details>
            </section>
          </div>
        ),
      };
    });
  }, [
    open,
    onPreviewColors,
    availableDistros,
    availableLangs,
    cleanupResult,
    cleanupRunning,
    cleanupScanning,
    orphanedSubagentResult,
    orphanedSubagentRunning,
    orphanedSubagentScanning,
    engineRoots,
    handleRuleCreated,
    openPathInSystem,
    // 字体与显示相关依赖，确保“显示所有字体”等交互即时生效
    installedFonts,
    monospaceFonts,
    installedLoading,
    showAllFonts,
    labelOf,
    lang,
    theme,
    effortAppearance,
    multiInstanceEnabled,
    systemTheme,
    pathStyle,
    dragDropWarnOutsideProject,
    notifications,
    codexErrorHandling,
    network,
    codexAccount,
    defaultIde,
    sendMode,
    messageSendShortcut,
    darkIconEditingId,
    storageInfo,
    storageLoading,
    storageClearing,
    storagePurging,
    storageError,
    autoProfilesInfo,
    autoProfilesLoading,
    autoProfilesCleaning,
    autoProfilesError,
    worktreeProfilesInfo,
    worktreeProfilesLoading,
    worktreeProfilesCleaning,
    worktreeProfilesError,
    refreshAppDataInfo,
    refreshAutoProfilesInfo,
    refreshWorktreeProfilesInfo,
    handleScanOrphanedSubagents,
    t,
    tray, values.tray, open,
    capture,
    captureFocus,
    installGate,
    openInstallProxy,
    values.providers?.activeId,
    values.providers?.env,
    terminalFontFamily,
    fontSizeInput,
    terminalFontSize,
    terminalTheme,
    terminalCapabilities,
    themeLabel,
    systemThemeLabel,
    providersActiveId,
    providerEditingId,
    providerItems,
    providerEnvMap,
    orderedProviders,
    addCustomProvider,
    removeCustomProvider,
    setActiveProvider,
    updateProviderItem,
    updateProviderEnv,
    handleTerminalChange,
    editingEnv,
    editingTerminalLabel,
	    pwshAvailable,
	    pwshDetectedText,
	    readFileAsDataUrl,
	    handleLightIconFileChange,
	    handleDarkIconFileChange,
	    triggerLightIconPicker,
	    triggerDarkIconPicker,
	    getProviderItem,
	    claudeCodeReadAgentHistory,
	    includeWslHistory,
      claudeCodeDisableNonessentialTraffic,
      defaultYoloForNewEngines,
      aiControl,
      approvalChanges,
      values.aiControlAutoAllow,
      codexUltrafastMenu,
      gitWorktreeDetectingPaths,
      gitWorktreeDetectedGitPath,
      gitWorktreeDetectedGitBashPath,
      gitWorktreeGitPath,
      gitWorktreeExternalGitToolId,
      gitWorktreeExternalGitToolCustomCommand,
      gitWorktreeTerminalCommand,
      gitWorktreeAutoCommitEnabled,
      gitWorktreeCopyRulesOnCreate,
	  ]);

  useEffect(() => {
    if (!open) {
      setActiveSection("basic");
      return;
    }
    if (!NAV_ORDER.includes(activeSection)) {
      setActiveSection("basic");
    }
  }, [activeSection, open]);

  /** 首次进入账号页前先确认风险。取消时保留原栏目和未保存的设置。 */
  async function selectSection(section: SectionKey) {
    if (section !== "accounts" || accountPreview) {
      beginNavigation();
      setActiveSection(section);
      return;
    }
    if (activeSection === "accounts" || accountsEntryPending.current) return;
    const isCurrent = beginNavigation();
    accountsEntryPending.current = true;
    try {
      const settings = window.host?.settings;
      const saved = await settings?.get?.().catch(() => undefined);
      if (!isCurrent()) return;
      if (!saved?.confirmedStartupOptions?.includes(ACCOUNTS_NOTICE_OPT_OUT_ID)) {
        let remember = false;
        const accepted = await confirmAction({
          title: t("settings:accounts.experimentalTitle"),
          message: t("settings:accounts.experimentalNotice"),
          confirmLabel: t("settings:accounts.experimentalConfirm"),
          confirmDelaySeconds: 3,
          checks: [{
            label: t("settings:accounts.experimentalDontRemind"),
            // 共用弹窗仅在勾选且确认时调用。
            onConfirm: () => { remember = true; },
          }],
        });
        if (!accepted || !isCurrent()) return;
        if (remember) await settings?.update?.({ confirmedStartupOptions: [ACCOUNTS_NOTICE_OPT_OUT_ID] }).catch(() => undefined);
      }
      if (isCurrent()) setActiveSection("accounts");
    } finally {
      accountsEntryPending.current = false;
    }
  }

  /** 侧栏只保留栏目名称，完整说明通过悬停提示提供。 */
  const renderNavigation = () => {
    const sectionIcons: Record<SectionKey, React.ReactNode> = {
      basic: <Settings2 />,
      providers: <Cpu />,
      accounts: <Users />,
      gitWorktree: <GitBranch />,
      terminal: <TerminalIcon />,
      capture: <Crop />,
      notifications: <Bell />,
      networkAccount: <Globe />,
      data: <Database />,
    };

    return (
      <nav aria-label={t("settings:title")} className="space-y-1">
        {sections.map((section) => (
          <button
            key={section.key}
            type="button"
            title={section.description}
            aria-current={activeSection === section.key ? "page" : undefined}
            onClick={() => void selectSection(section.key)}
          >
            {sectionIcons[section.key as SectionKey]}
            {section.title}
          </button>
        ))}
      </nav>
    );
  };

  const active = sections.find((section) => section.key === activeSection) ?? sections[0];
  /** 取消、点击遮罩和按 Esc 都撤销本窗口的语言预览。 */
  const cancelSettings = () => {
    accountPreview?.cancel();
    if (lang !== values.locale) void previewAppLanguage(values.locale);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={cancelSettings}>
      <DialogContent backdropBlur={false} className="cf-panel cf-settings w-[calc(100vw-3rem)] max-w-[1000px] p-0">
        <div className="flex h-full">
          <aside className="cf-scroll-area shrink-0 overflow-auto">
            <DialogTitle className="settings-title">{t("settings:title")}</DialogTitle>
            {renderNavigation()}
          </aside>
          <main className="flex min-w-0 flex-1 flex-col">
            <ScrollArea key={active.key} className="settings-scroll min-h-0 flex-1">
              <h2 className="settings-title">{active.title}</h2>
              {active.content}
            </ScrollArea>
            <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-[var(--cf-border)] px-5 py-2.5">
                <div className="flex items-center gap-2 text-xs text-[var(--cf-text-secondary)]">
                  <Info className="h-3.5 w-3.5 shrink-0" />
                  {t(activeSection !== "accounts" ? "settings:footer.note" : accountPreview ? "settings:accountPreview.footer" : "settings:accounts.footer")}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="outline"
                    className="min-w-20"
                    disabled={preparingUltrafast}
                    onClick={cancelSettings}
                  >
                    {t("common:cancel")}
                  </Button>
                  <Button
                    className="min-w-20"
                    disabled={preparingUltrafast}
                    onClick={async () => {
                      // 可能在启动提示出现前先打开了设置。只有首次主动开启时需要补问。
                      if (aiControl && values.aiControl === undefined && !await confirmAction({
                        title: t("settings:startupOptions.aiControl.label"),
                        message: t("settings:startupOptions.aiControl.detail"),
                        confirmLabel: t("settings:startupOptions.aiControl.enable"),
                      })) return;
                      const enabling = codexUltrafastMenu && !values.codexUltrafastMenu;
                      if (enabling) setPreparingUltrafast(true);
                      accountPreview?.save();
	                      const saved = onSave({
	                        providers: {
	                          activeId: providersActiveId,
	                          items: sanitizeProviderItemsForSave(providerItems),
	                          env: providerEnvMap,
	                        },
	                        sendMode,
	                        messageSendShortcut,
	                        locale: lang,
	                        projectPathStyle: pathStyle,
	                        dragDropWarnOutsideProject,
	                        theme,
	                        effortAppearance,
	                        multiInstanceEnabled,
	                        notifications,
	                        codexErrorHandling: normalizeCodexErrorHandlingPrefs(codexErrorHandling),
	                        network,
	                        codexAccount,
                          defaultIde,
                          gitWorktree: {
                            gitPath: gitWorktreeGitPath,
                            externalGitToolId: gitWorktreeExternalGitToolId,
                            externalGitToolCustomCommand: gitWorktreeExternalGitToolCustomCommand,
                            terminalCommand: gitWorktreeTerminalCommand,
                            autoCommitEnabled: gitWorktreeAutoCommitEnabled,
                            copyRulesOnCreate: gitWorktreeCopyRulesOnCreate,
                          },
                          tray, ...(Object.keys(captureDraft).length ? { capture: captureDraft } : {}),
	                        terminalFontFamily: normalizeTerminalFontFamily(terminalFontFamily),
	                        terminalFontSize,
	                        terminalTheme,
                          terminalCapabilities,
	                        claudeCodeReadAgentHistory,
	                        includeWslHistory,
                          claudeCodeDisableNonessentialTraffic,
                          defaultYoloForNewEngines,
                          aiControl,
                          ...(aiControl && Object.keys(approvalChanges).length ? { aiControlAutoAllow: approvalChanges } : {}),
                          codexUltrafastMenu,
	                      });
                      if (enabling) {
                        try { await saved; } finally { setPreparingUltrafast(false); }
                      }
                      onOpenChange(false);
                    }}
                  >
                    {preparingUltrafast ? t("settings:providers.codexUltrafast.preparing") : t("common:save")}
                  </Button>
                </div>
            </footer>
          </main>
        </div>
      </DialogContent>
      <Dialog open={storageConfirmOpen} onOpenChange={setStorageConfirmOpen}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("settings:appData.cleanConfirmTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            {t("settings:appData.cleanConfirmDesc", { path: storageInfo?.path || "" })}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {t("settings:appData.cleanConfirmNote")}
          </p>
          <label className="mt-3 flex items-start gap-3 rounded-lg border border-slate-200/70 bg-white/60 px-3 py-3 shadow-sm dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-primary)]">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={storagePreserveSettings}
              onChange={(event) => setStoragePreserveSettings(event.target.checked)}
            />
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-800 dark:text-[var(--cf-text-primary)]">
                {t("settings:appData.preserveSettings.label")}
              </div>
              <p className={cn("text-xs dark:text-[var(--cf-text-secondary)]", storagePreserveSettings ? "text-slate-500" : "text-red-600 dark:text-[var(--cf-red)]")}>
                {t("settings:appData.preserveSettings.desc")}
              </p>
            </div>
          </label>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setStorageConfirmOpen(false)} disabled={storageClearing}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="secondary"
              className="border border-amber-200 text-amber-600 hover:bg-amber-50 dark:border-[var(--cf-yellow-light)] dark:text-[var(--cf-yellow)] dark:hover:bg-[var(--cf-yellow-light)]"
              disabled={storageClearing}
              onClick={handleClearAppData}
            >
              <Trash2 className="mr-2 h-4 w-4" />{" "}
              {storageClearing ? t("settings:appData.cleaning") : t("settings:appData.cleanConfirmAction")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={storagePurgeConfirmOpen} onOpenChange={setStoragePurgeConfirmOpen}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("settings:appData.fullConfirmTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            {t("settings:appData.fullConfirmDesc", { path: storageInfo?.path || "" })}
          </p>
          <p className="mt-3 text-xs text-red-600">
            {t("settings:appData.fullConfirmNote")}
          </p>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setStoragePurgeConfirmOpen(false)} disabled={storagePurging}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={storagePurging}
              onClick={handlePurgeAppData}
            >
              <Power className="mr-2 h-4 w-4" />{" "}
              {storagePurging ? t("settings:appData.fullPurging") : t("settings:appData.fullConfirmAction")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={storageFeedback.open} onOpenChange={(openState) => setStorageFeedback((prev) => ({ ...prev, open: openState }))}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {storageFeedback.isError
                ? t("settings:appData.feedbackErrorTitle")
                : t("settings:appData.feedbackSuccessTitle")}
            </DialogTitle>
          </DialogHeader>
          {storageFeedback.message && (
            <p className={cn("text-sm", storageFeedback.isError ? "text-red-600" : "text-slate-600")}>
              {storageFeedback.message}
            </p>
          )}
          <div className="flex justify-end pt-4">
            <Button onClick={() => setStorageFeedback((prev) => ({ ...prev, open: false }))}>
              {t("common:ok")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={autoProfilesConfirmOpen} onOpenChange={setAutoProfilesConfirmOpen}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("settings:autoProfiles.cleanupConfirmTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            {t("settings:autoProfiles.cleanupConfirmDesc")}
          </p>
          <p className="mt-3 text-xs text-red-600">
            {t("settings:autoProfiles.cleanupConfirmNote")}
          </p>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setAutoProfilesConfirmOpen(false)} disabled={autoProfilesCleaning}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={autoProfilesCleaning}
              onClick={handlePurgeAutoProfiles}
            >
              <Trash2 className="mr-2 h-4 w-4" />{" "}
              {autoProfilesCleaning ? t("settings:autoProfiles.cleaning") : t("settings:autoProfiles.cleanupConfirmAction")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={autoProfilesFeedback.open} onOpenChange={(openState) => setAutoProfilesFeedback((prev) => ({ ...prev, open: openState }))}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {autoProfilesFeedback.isError
                ? t("settings:autoProfiles.feedbackErrorTitle")
                : t("settings:autoProfiles.feedbackSuccessTitle")}
            </DialogTitle>
          </DialogHeader>
          {autoProfilesFeedback.message && (
            <p className={cn("text-sm", autoProfilesFeedback.isError ? "text-red-600" : "text-slate-600")}>
              {autoProfilesFeedback.message}
            </p>
          )}
          <div className="flex justify-end pt-4">
            <Button onClick={() => setAutoProfilesFeedback((prev) => ({ ...prev, open: false }))}>
              {t("common:ok")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={worktreeProfilesConfirmOpen} onOpenChange={setWorktreeProfilesConfirmOpen}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("settings:worktreeProfiles.cleanupConfirmTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            {t("settings:worktreeProfiles.cleanupConfirmDesc")}
          </p>
          <p className="mt-3 text-xs text-red-600">
            {t("settings:worktreeProfiles.cleanupConfirmNote")}
          </p>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setWorktreeProfilesConfirmOpen(false)} disabled={worktreeProfilesCleaning}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={worktreeProfilesCleaning}
              onClick={handlePurgeWorktreeProfiles}
            >
              <Trash2 className="mr-2 h-4 w-4" />{" "}
              {worktreeProfilesCleaning ? t("settings:worktreeProfiles.cleaning") : t("settings:worktreeProfiles.cleanupConfirmAction")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={worktreeProfilesFeedback.open} onOpenChange={(openState) => setWorktreeProfilesFeedback((prev) => ({ ...prev, open: openState }))}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {worktreeProfilesFeedback.isError
                ? t("settings:worktreeProfiles.feedbackErrorTitle")
                : t("settings:worktreeProfiles.feedbackSuccessTitle")}
            </DialogTitle>
          </DialogHeader>
          {worktreeProfilesFeedback.message && (
            <p className={cn("text-sm", worktreeProfilesFeedback.isError ? "text-red-600" : "text-slate-600")}>
              {worktreeProfilesFeedback.message}
            </p>
          )}
          <div className="flex justify-end pt-4">
            <Button onClick={() => setWorktreeProfilesFeedback((prev) => ({ ...prev, open: false }))}>
              {t("common:ok")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={cleanupOpen} onOpenChange={setCleanupOpen}>
        <DialogContent
          className="cf-panel w-[min(90vw,56rem)]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-empty-sessions-title"
          data-cf-dialog-enter-auto-confirm="false"
        >
          <DialogHeader>
            <DialogTitle id="settings-empty-sessions-title">{t("settings:cleanupConfirm.title")}</DialogTitle>
          </DialogHeader>
          <p className="mb-2 text-sm text-[var(--cf-text-secondary)]">
            {t("settings:cleanupConfirm.desc", { count: cleanupList.length })}
          </p>
          {cleanupNetworkIncomplete && (
            <p className="mb-2 text-sm text-[var(--cf-text-secondary)]" role="status">
              {t("settings:cleanupConfirm.networkIncomplete")}
            </p>
          )}
          <div className="max-h-[60vh] overflow-auto rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] text-xs">
            {cleanupList.length > 0 ? (
              <div>
                {cleanupList.length === 200 && (
                  <p className="px-3 pt-2 text-[var(--cf-text-secondary)]">
                    {t("settings:cleanupConfirm.showFirst", { count: 200 })}
                  </p>
                )}
                <ul className="divide-y divide-[var(--cf-border)]">
                  {cleanupList.map((item) => (
                    <li key={item.filePath} className="flex items-start gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="truncate text-sm font-medium" title={item.title}>{item.title}</div>
                        <div className="flex flex-wrap gap-x-2 text-[var(--cf-text-secondary)]">
                          {item.providerId && <span>{t(`providers:items.${item.providerId}`)}</span>}
                          {item.rawDate && <span>{item.rawDate}</span>}
                        </div>
                        <div className="truncate text-[var(--cf-text-secondary)]" title={item.filePath}>{item.filePath}</div>
                      </div>
                      <span className="shrink-0 text-[var(--cf-text-secondary)]">
                        {typeof item.sizeKB === "number" ? `${item.sizeKB} KB` : "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="p-4 text-[var(--cf-text-secondary)]">{t("settings:cleanupConfirm.empty")}</div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setCleanupOpen(false)} disabled={cleanupRunning}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="secondary"
              className="border border-red-200 text-red-600 hover:bg-red-50 dark:border-[var(--cf-red-light)] dark:text-[var(--cf-red)] dark:hover:bg-[var(--cf-red-light)]"
              disabled={cleanupList.length === 0 || cleanupRunning}
              onClick={() => {
                if (cleanupList.length === 0 || cleanupRunning) return;
                setCleanupWarningOpen(true);
              }}
            >
              <Trash2 className="mr-2 h-4 w-4" /> {t("settings:cleanupConfirm.confirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={cleanupWarningOpen} onOpenChange={setCleanupWarningOpen}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("settings:cleanupConfirm.warningTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            {t("settings:cleanupConfirm.warningDesc", { count: cleanupList.length })}
          </p>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setCleanupWarningOpen(false)} disabled={cleanupRunning}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="secondary"
              className="border border-red-200 text-red-600 hover:bg-red-50 dark:border-[var(--cf-red-light)] dark:text-[var(--cf-red)] dark:hover:bg-[var(--cf-red-light)]"
              disabled={cleanupRunning}
              onClick={handleCleanupExecute}
            >
              <Trash2 className="mr-2 h-4 w-4" /> {t("settings:cleanupConfirm.warningConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={cleanupFeedback.open} onOpenChange={(openState) => setCleanupFeedback((prev) => ({ ...prev, open: openState }))}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {cleanupFeedback.isError
                ? t("settings:historyCleanup.failureTitle")
                : t("settings:historyCleanup.resultTitle")}
            </DialogTitle>
          </DialogHeader>
          {cleanupFeedback.message && (
            <p className={cn("text-sm", cleanupFeedback.isError ? "text-red-600" : "text-slate-600")}>
              {cleanupFeedback.message}
            </p>
          )}
          <div className="flex justify-end pt-4">
            <Button onClick={() => setCleanupFeedback((prev) => ({ ...prev, open: false }))}>
              {t("common:ok")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={orphanedSubagentOpen} onOpenChange={setOrphanedSubagentOpen}>
        <DialogContent className="cf-panel w-[80vw] max-w-4xl">
          <DialogHeader>
            <DialogTitle>{t("settings:orphanedSubagents.dialogTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t("settings:orphanedSubagents.dialogDesc", {
              count: orphanedSubagentList.length,
              selected: orphanedSubagentSelectedPaths.size,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={orphanedSubagentList.length === 0 || orphanedSubagentRunning}
              onClick={() => setOrphanedSubagentSelectedPaths(new Set(orphanedSubagentList.map((item) => item.filePath)))}
            >
              {t("settings:orphanedSubagents.selectAll")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={orphanedSubagentSelectedPaths.size === 0 || orphanedSubagentRunning}
              onClick={() => setOrphanedSubagentSelectedPaths(new Set())}
            >
              {t("settings:orphanedSubagents.clearSelection")}
            </Button>
          </div>
          <div className="max-h-[56vh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 text-xs dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
            {orphanedSubagentList.length > 0 ? (
              <div className="divide-y divide-slate-200 dark:divide-slate-700">
                {orphanedSubagentList.map((item) => {
                  const checked = orphanedSubagentSelectedPaths.has(item.filePath);
                  const agentLabel = [item.agentRole, item.agentNickname].filter(Boolean).join(" · ")
                    || t("settings:orphanedSubagents.unknownAgent");
                  const parentTail = item.parentThreadId.slice(-8);
                  return (
                    <label
                      key={item.filePath}
                      className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-white dark:hover:bg-slate-800/70"
                    >
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4"
                        checked={checked}
                        disabled={orphanedSubagentRunning}
                        onChange={(event) => {
                          setOrphanedSubagentSelectedPaths((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(item.filePath);
                            else next.delete(item.filePath);
                            return next;
                          });
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100" title={item.title}>
                          {item.title}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-slate-600 dark:text-slate-400">
                          {item.providerId} · {agentLabel} · {t("settings:orphanedSubagents.parentId", { id: `…${parentTail}` })}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[10px] text-slate-500" title={item.filePath}>
                          {new Date(item.date).toLocaleString()} · {typeof item.sizeKB === "number" ? `${item.sizeKB} KB` : "—"} · {item.filePath}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="p-5 text-center text-slate-500">{t("settings:orphanedSubagents.empty")}</div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" disabled={orphanedSubagentRunning} onClick={() => setOrphanedSubagentOpen(false)}>
              {t("common:cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={orphanedSubagentSelectedPaths.size === 0 || orphanedSubagentRunning}
              onClick={() => setOrphanedSubagentWarningOpen(true)}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              {t("settings:orphanedSubagents.deleteSelected", { count: orphanedSubagentSelectedPaths.size })}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={orphanedSubagentWarningOpen} onOpenChange={setOrphanedSubagentWarningOpen}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("settings:orphanedSubagents.warningTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t("settings:orphanedSubagents.warningDesc", { count: orphanedSubagentSelectedPaths.size })}
          </p>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" disabled={orphanedSubagentRunning} onClick={() => setOrphanedSubagentWarningOpen(false)}>
              {t("common:cancel")}
            </Button>
            <Button variant="danger" disabled={orphanedSubagentRunning} onClick={() => { void handleDeleteOrphanedSubagents(); }}>
              {orphanedSubagentRunning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              {orphanedSubagentRunning
                ? t("settings:orphanedSubagents.deleting")
                : t("settings:orphanedSubagents.warningConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={orphanedSubagentFeedback.open} onOpenChange={(openState) => setOrphanedSubagentFeedback((prev) => ({ ...prev, open: openState }))}>
        <DialogContent className="cf-panel max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {orphanedSubagentFeedback.isError
                ? t("settings:orphanedSubagents.feedbackErrorTitle")
                : t("settings:orphanedSubagents.feedbackSuccessTitle")}
            </DialogTitle>
          </DialogHeader>
          <p className={cn("text-sm", orphanedSubagentFeedback.isError ? "text-red-600" : "text-slate-600 dark:text-slate-400")}>
            {orphanedSubagentFeedback.message}
          </p>
          <div className="flex justify-end pt-4">
            <Button onClick={() => setOrphanedSubagentFeedback((prev) => ({ ...prev, open: false }))}>
              {t("common:ok")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
};

export default SettingsDialog;
