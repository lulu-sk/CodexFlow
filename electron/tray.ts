// SPDX-License-Identifier: Apache-2.0
import { Menu, Tray, nativeImage, nativeTheme, screen, type MenuItemConstructorOptions as Item } from "electron";
import { iconFrames, iconPlayer } from "./trayIcon";
import { recordingTray } from "./trayRecording";
import { trayLabels } from "./trayLabels";
import { matchesTask, recentSessions, taskGroups } from "./trayTasks";
import type { TrayTask, TrayCommand, TraySettings } from "./trayState";
import type { CaptureSettings } from "./captureSettings";
import type { HistorySummary } from "./history";
import { getHistoryPageCursor } from "./agentSessions/shared/sessionPagination";

type Host = {
  icon: string; profile: string; locale: string;
  open: () => void; quit: () => void; toggle: () => void;
  focus: (task: TrayTask) => boolean;
  command: (value: TrayCommand) => void;
  history: () => HistorySummary[];
  titles: () => Promise<(item: HistorySummary) => string>;
  error: (message: string) => void;
};
/** 按点击时的时钟计算，不需要后台刷新菜单。 */
function duration(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
/** 托盘仅持有当前实例的摘要，原生菜单每次按最新状态重建。 */
export function createTray(host: Host) {
  let labels = recordingTray.labels = trayLabels(host.locale);
  let icon: Tray | undefined, frames: ReturnType<typeof iconFrames>;
  let preferences: TraySettings, shortcuts: CaptureSettings["shortcuts"] | undefined;
  let reduced = true, generation = 0, scheduled: NodeJS.Timeout | undefined;
  let tasks: TrayTask[] = [], recent: ReturnType<typeof recentSessions> = [];
  let visibleHistory: (item: HistorySummary) => boolean = () => false;
  let conflicts: string[] = [];
  const player = iconPlayer((state, index) => {
    if (!available()) return;
    try { icon!.setImage(frames[state][index]); } catch { unavailable(); }
  });
  /** 丢失入口后先移交录屏，再由主进程恢复窗口。 */
  function unavailable() {
    destroy();
    host.error(labels.unavailable);
  }
  /** 图标异常时不要把主窗留在后台。 */
  function available() {
    if (icon?.isDestroyed()) unavailable();
    return !!icon;
  }
  /** 合并同一批索引失效事件，旧异步结果不覆盖较新的会话。 */
  function refreshRecent() {
    generation++;
    if (scheduled || !available()) return;
    scheduled = setTimeout(async () => {
      scheduled = undefined;
      const version = generation;
      const title = await host.titles().catch(() => (item: HistorySummary) => item.title);
      if (version === generation && available()) recent = recentSessions(host.history(), tasks, title, visibleHistory);
    }, 100);
  }
  /** 悬停只展示计数。 */
  function refresh(repaint = false) {
    if (!available()) { player.stop(); return; }
    const { pending, running, completed } = taskGroups(tasks);
    const phase = recordingTray.current?.phase();
    const recording = phase === "recording" || phase === "paused";
    const state = recording ? "recording" : pending.length ? "attention" : running.length ? "running" : "normal";
    player.update(state, preferences.trayAnimation && !reduced, repaint);
    try { icon?.setToolTip(["CodexFlow", host.profile, recording && labels[phase].split(" · ")[0],
      preferences.shortcutsDisabled && labels.disable, pending.length && labels.attention.replace("{count}", String(pending.length)),
      running.length && labels.running.replace("{count}", String(running.length)), completed.length && labels.completed.replace("{count}", String(completed.length))]
      .filter(Boolean).join(" · ").slice(0, 127)); } catch { unavailable(); }
  }
  /** 主题和显示缩放改变时重绘，播放期间只切换位图。 */
  function redraw() {
    if (!available()) return;
    frames = iconFrames(nativeImage.createFromPath(host.icon), nativeTheme.shouldUseDarkColors, screen.getPrimaryDisplay().scaleFactor);
    refresh(true);
  }
  /** 已关闭的会话只能打开历史详情。 */
  function openRecent(row: typeof recent[number]) {
    const item = host.history().find(s => getHistoryPageCursor(s).key === row.key && s.id === row.id);
    if (item && visibleHistory(item)) {
      const live = tasks.find(t => matchesTask(t, row));
      if (!live || !host.focus(live)) host.command({ action: "history", item });
    }
    else {
      recent = recent.filter(r => r.key !== row.key);
      refreshRecent();
      host.error(labels.expired);
    }
  }
  /** 菜单内的回调捕获身份，执行时重新校验窗口及轮次。 */
  function buildMenu() {
    const l = labels;
    const { pending, running, completed } = taskGroups(tasks);
    const items: Item[] = [{ label: l.open.replace("{app}", "CodexFlow"), click: host.open }];
    const divider: Item = { type: "separator" };
    const history: Item[] = recent.filter(row => !tasks.some(t => t.state !== "idle" && matchesTask(t, row))).slice(0, 5)
      .map(row => ({ label: row.providerId + " · " + row.title, click: () => openRecent(row) }));
    if (history.length) history.push(divider);
    history.push({ label: l.openHistory, click: () => host.command({ action: "history" }) });
    items.push({ label: l.recent, submenu: history });
    const rec = recordingTray.current, phase = rec?.phase();
    if (rec && (phase === "recording" || phase === "paused"))
      items.push(divider, { label: l[phase].replace("{time}", duration(rec.seconds())), enabled: false }, ...rec.menu());
    /** 任务的菜单文字不包含正文或目录。 */
    function task(row: TrayTask): Item {
      const suffix = row.state === "running" ? duration(Math.max(0, Math.floor(((row.pausedAt ?? Date.now()) - (row.clock ?? row.turn) - (row.pausedMs ?? 0)) / 1000))) : row.state === "completed" ? "" : l[row.state];
      return { label: [row.provider, row.project, row.name, suffix].filter(Boolean).join(" · "), click: () => {
        const live = tasks.find(t => t.tab === row.tab && t.turn === row.turn);
        if (!live || !host.focus(live)) { host.error(l.expired); refreshRecent(); }
      } };
    }
    if (pending.length) items.push(divider, { label: l.attention.replace("{count}", String(pending.length)), enabled: false }, ...pending.slice(0, 5).map(task));
    if (pending.length > 5) items.push({ label: l.more.replace("{count}", String(pending.length - 5)), submenu: pending.slice(5).map(task) });
    if (running.length || completed.length) items.push(divider);
    if (running.length) items.push({ label: l.running.replace("{count}", String(running.length)), submenu: running.map(task) });
    if (completed.length) items.push({ label: l.completed.replace("{count}", String(completed.length)), submenu: completed.map(task) });
    items.push(divider);
    for (const [action, text, key] of [["input", l.input, shortcuts?.insert], ["pin", l.pin, shortcuts?.pin], ["restore", l.restorePin, shortcuts?.restore]] as const) {
      const accelerator = !preferences.shortcutsDisabled && key && !conflicts.includes(key) ? key : undefined;
      items.push({ label: text, accelerator, registerAccelerator: false, click: () => host.command({ action }) });
    }
    const unavailableKeys = [...new Set([...conflicts, ...(rec?.conflicts?.() ?? [])])];
    if (!preferences.shortcutsDisabled && unavailableKeys.length)
      items.push({ label: l.conflict.replace("{keys}", unavailableKeys.join(", ")), enabled: false });
    items.push(divider, { label: preferences.shortcutsDisabled ? l.restore : l.disable, click: host.toggle },
      { label: l.settings, click: () => host.command({ action: "settings" }) }, divider, { label: l.exit.replace("{app}", "CodexFlow"), click: host.quit });
    return items;
  }
  /** 关闭应用托盘之前先恢复录屏临时入口。 */
  function destroy(exiting = false) {
    recordingTray.icon = undefined;
    if (!exiting) {
      try { recordingTray.current?.refresh(); }
      catch { if (icon && !icon.isDestroyed()) { recordingTray.icon = icon; host.error(labels.unavailable); return; } }
    }
    generation++;
    clearTimeout(scheduled);
    scheduled = undefined;
    player.stop();
    if (icon && !icon.isDestroyed()) icon.destroy();
    icon = undefined;
    nativeTheme.off("updated", redraw);
    screen.off("display-metrics-changed", redraw);
  }
  /** 创建失败时返回可见窗口模式。 */
  function configure(next: TraySettings, keys?: CaptureSettings["shortcuts"]) {
    const rebind = recordingTray.disabled !== next.shortcutsDisabled;
    recordingTray.disabled = next.shortcutsDisabled;
    preferences = next;
    shortcuts = keys;
    if (rebind) recordingTray.current?.refresh(true);
    if (!next.trayEnabled) { destroy(); return; }
    if (available()) { refresh(); return; }
    try {
      const image = nativeImage.createFromPath(host.icon);
      if (image.isEmpty()) throw Error("icon");
      icon = new Tray(image);
      icon.on("click", host.open);
      icon.on("double-click", host.open);
      icon.on("right-click", () => icon?.popUpContextMenu(Menu.buildFromTemplate(buildMenu())));
      nativeTheme.on("updated", redraw);
      screen.on("display-metrics-changed", redraw);
      redraw();
      if (!available()) return;
      recordingTray.icon = icon;
      recordingTray.current?.refresh();
      refreshRecent();
    } catch { destroy(); host.error(labels.unavailable); }
  }
  recordingTray.changed = refresh;
  return { configure, available, destroy, refreshRecent,
    /** 范围切换当下就撤下旧记录，不等异步刷新。 */
    historyScope(match?: (item: HistorySummary) => boolean) {
      visibleHistory = match ?? (() => false);
      recent = [];
      refreshRecent();
    },
    motion(value: boolean) { reduced = value; refresh(); },
    locale(value: string) { labels = recordingTray.labels = trayLabels(value); recordingTray.current?.refresh(); refresh(); },
    conflicts(value: string[]) { conflicts = value; },
    tasks(value: TrayTask[]) { tasks = value; refresh(); refreshRecent(); },
  };
}
