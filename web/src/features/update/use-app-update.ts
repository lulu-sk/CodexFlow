import { useCallback, useEffect, useRef, useState } from "react";
import { checkForUpdate } from "@/lib/about";
import { UPDATE_VERSION, updateReleaseUrl, type UpdateLatest, type UpdateSnapshot } from "../../../../electron/update/types";

const PROMPTED_VERSION = "CF_UPDATE_PROMPTED_VERSION";
const EMPTY: UpdateSnapshot = { edition: "unsupported", phase: "idle" };

/** 订阅主进程进度，将检测结果、首次提示和手动检查合并成一份界面状态。 */
export function useAppUpdate(detached: boolean) {
  const [state, setState] = useState(EMPTY);
  const [latest, setLatest] = useState<UpdateLatest>();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<UpdateSnapshot["error"]>();
  const [sessions, setSessions] = useState<number>();
  const [restarting, setRestarting] = useState(false);
  const skip = useRef("");
  const stopped = useRef(false);
  const preferred = state.phase !== "idle" ? state.version : undefined;
  const display = preferred && preferred !== latest?.version ? { version: preferred } : latest;
  const dialogState = { ...state, error: error ?? state.error };

  useEffect(() => {
    stopped.current = false;
    let received = false;
    const off = window.host?.update?.onState((next) => { received = true; setState(next); });
    void window.host?.update?.getState().then((next) => { if (!received && !stopped.current) setState(next); }).catch(() => {});
    return () => { stopped.current = true; off?.(); };
  }, []);

  /** 启动只排队一次，定期检查只刷新胶囊。 */
  const check = useCallback(async (current: string, startup: boolean) => {
    if (detached) return;
    const snapshot = await window.host?.update?.getState().catch(() => undefined);
    if (snapshot?.preview || stopped.current) return;
    const [result, config] = await Promise.all([
      checkForUpdate(current, { force: false }),
      window.host?.debug?.get().catch(() => undefined),
    ]);
    if (stopped.current) return;
    skip.current = String(config?.updates?.skipVersion ?? "");
    if (result.status === "update" && result.latest && UPDATE_VERSION.test(result.latest.version) && result.latest.version !== skip.current) {
      setLatest(result.latest);
      if (startup && window.localStorage.getItem(PROMPTED_VERSION) !== result.latest.version) setPending(result.latest.version);
    } else if (result.status === "no-update") {
      setLatest(undefined);
    }
  }, [detached]);

  /** 在应用已有启动提示让出位置后显示首次更新提示。 */
  const showPending = useCallback(() => {
    if (!pending) return;
    window.localStorage.setItem(PROMPTED_VERSION, pending);
    setPending(undefined);
    setOpen(true);
  }, [pending]);

  /** 关于面板可以重新打开被跳过版本的更新对话框。 */
  function showManual(value: UpdateLatest) {
    setPending(undefined);
    setLatest(value);
    setOpen(true);
  }

  /** 仅在用户明确选择跳过时写入原有配置。 */
  async function skipVersion() {
    if (!display || state.preview) return;
    const result = await window.host?.debug?.update({ updates: { skipVersion: display.version } });
    if (result?.ok) {
      skip.current = display.version;
      setLatest(undefined);
      setPending(undefined);
      setOpen(false);
    }
  }

  /** 保留就绪任务并单独展示本次重启检查失败的原因。 */
  async function restart() {
    if (restarting || state.preview) return;
    setRestarting(true);
    setError(undefined);
    try {
      const reply = await window.host.update.restart({ confirmedSessions: sessions });
      setSessions(reply.activeSessions);
      setError(reply.error);
    } catch {
      setError({ code: "busy" });
    } finally {
      setRestarting(false);
    }
  }

  /** 发起下载或从已有残片重试。 */
  async function download() {
    if (!display || state.preview) return;
    setError(undefined);
    try {
      const reply = await window.host.update.download({ version: display.version });
      setError(reply.error);
    } catch {
      setError({ code: "network" });
    }
  }

  /** 任何浏览器跳转都从已验证版本构造官方 tag 地址。 */
  function release() {
    if (display && !state.preview) void window.host.utils.openExternalUrl(updateReleaseUrl(display.version));
  }

  /** 关闭界面会清除会话确认，下载继续保留。 */
  function setDialogOpen(value: boolean) {
    setOpen(value);
    if (!value) {
      setSessions(undefined);
      setError(undefined);
    }
  }

  return {
    state: dialogState, latest: display, pending, open, sessions, restarting,
    check, showPending, showManual, setDialogOpen, download, restart, skipVersion, release,
    cancel: () => state.preview ? undefined : window.host.update.cancel(),
  };
}
