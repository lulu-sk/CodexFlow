// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/message-dialog";
import { useLatestRequest } from "@/lib/use-latest-request";
import type { CodexAPI } from "@/types/host";

/** 仅在登录或切换后检查一次，查询进程读到新账号不代表共享后台也已更新。 */
export function CodexDaemonNotice({ runtimeId }: { runtimeId?: string }) {
  const { t } = useTranslation("settings");
  const [state, setState] = useState<"checking" | "running" | "unknown" | "restarting" | "restarted" | "failed">("checking");
  const [service, setService] = useState<Awaited<ReturnType<CodexAPI["inspectDaemon"]>>>();
  const begin = useLatestRequest("daemon");
  useEffect(() => {
    if (state !== "checking") return;
    const current = begin();
    void Promise.resolve().then(async () => {
      if (!current()) return;
      const result = await window.host.codex.inspectDaemon(runtimeId).catch(() => null);
      if (!current()) return;
      if (result?.ok) setService(result);
      setState(result?.ok ? "running" : "unknown");
    });
  }, [begin, state, runtimeId]);

  /** 关闭面板、再次换号或取消确认，都不得重启原来的服务。 */
  async function restart() {
    if (!service?.ok || state !== "running") return;
    const current = begin();
    const confirmed = await confirmAction({
      title: t("settings:accounts.daemon.confirm"),
      message: [t("settings:accounts.daemon.impact", { runtime: service.runtime === "native"
        ? t("settings:accounts.daemon.local") : service.runtime }),
      service.terminals.length && t("settings:accounts.daemon.terminals"), ...service.terminals].filter(Boolean).join("\n"),
      confirmLabel: t("settings:accounts.daemon.restart"),
    });
    if (!confirmed || !current()) return;
    setState("restarting");
    const result = await window.host.codex.restartDaemon(service.ticket).catch(() => null);
    if (current()) setState(result?.ok ? "restarted" : "failed");
  }

  return <section className="settings-group space-y-2">
    <p role="status" className={state === "restarted" ? "" : "text-amber-700 dark:text-amber-400"}>{t("settings:accounts.daemon." + state)}</p>
    {state === "running" && <Button variant="outline" size="sm" onClick={restart}>{t("settings:accounts.daemon.restart")}</Button>}
    {(state === "unknown" || state === "failed") && <Button variant="outline" size="sm" onClick={() => setState("checking")}>{t("settings:accounts.daemon.retry")}</Button>}
  </section>;
}
