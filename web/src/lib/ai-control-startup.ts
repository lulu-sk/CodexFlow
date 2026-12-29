// SPDX-License-Identifier: Apache-2.0
import type { StartupCheck } from "../../../electron/aiControl/protocol";
import { confirmProjectTrust, skipProjectTrust } from "./ai-control-trust-dialog";
import type { BuiltInAgentProviderId } from "./providers/ids";
import { agentPromptReady, codexSpeedMatches, isClassicCodexPrompt, modelResponseChecks } from "./providers/model-terminal";
import { projectTrust } from "./providers/project-trust";

export type StartupHold = { pid: string; restricted: boolean; ready: boolean; decide: (send: boolean) => void };
type StartupOptions = {
  pid: string; provider: BuiltInAgentProviderId; startup: StartupCheck; label: string; t: (key: string) => string;
  valid: () => Promise<boolean>; automatic: () => boolean; remember: () => Promise<void>;
  repository?: () => Promise<string | undefined>;
  read: () => { screen?: Parameters<typeof agentPromptReady>[0] | null; state?: string; busy: boolean; manual: boolean };
  write: (keys: string) => void; hold: (item?: StartupHold) => void;
};

/** 只处理启动界面。任何接管都转为人工继续，永不重复按信任键。 */
export async function waitForStartup(options: StartupOptions) {
  const { pid, provider, startup, label, t, valid, read, hold } = options;
  const { directory, batch, total, verifySpeed } = startup;
  let manual = !!startup.manual;
  let pressed = false;
  let asked = false;
  let deadline = Date.now() + 30_000;
  let previous = "";
  let since = 0;
  let dialog: AbortController | undefined;
  let decision: { allowed: boolean; remember: boolean } | undefined;
  let shown: StartupHold | undefined;
  let repository: string | undefined;
  let resume: boolean | undefined;
  try {
    for await (const _ of modelResponseChecks(40 * 60_000)) {
      if (!await valid()) return "ended";
      if (resume === false || decision?.allowed === false) return "cancelled";
      const { screen, state, busy, manual: taken } = read();
      if (provider === "claude" && repository === undefined && screen?.lines.some(line => line.trim() === "Trust this repository?")) {
        repository = await options.repository?.().catch(() => undefined) ?? "";
        continue;
      }
      const menu = screen && projectTrust(provider, screen.lines, directory, repository);
      const trust = menu?.kind === "trust" && (provider !== "codex" || state === "trust");
      const restricted = menu?.kind === "restricted";
      const unknown = menu?.kind === "unknown";
      const ready = screen && (!menu || restricted || unknown) && state !== "trust" && state !== "blocked" && state !== "working" && state !== "error"
        && agentPromptReady(screen, provider) && (provider !== "codex" || !!state || isClassicCodexPrompt(screen))
        && (!verifySpeed || provider === "codex" && codexSpeedMatches(screen, verifySpeed));
      // 只比较当前菜单。正常输入框上方可有不断变化的状态和建议。
      const current = busy ? "" : trust ? screen!.lines.join("\n") : ready ? "ready-" + (menu?.kind ?? "") : menu?.kind ?? state ?? "";
      if (previous !== current) {
        if (dialog) manual = true;
        previous = current;
        since = Date.now();
      }
      const stable = !!current && Date.now() - since >= (provider === "gemini" ? 400 : 180);
      if (taken || !dialog && Date.now() >= deadline || stable && (restricted || unknown || menu?.kind === "manual" || !trust && (state === "blocked" || state === "error"))) manual = true;
      if (manual) {
        dialog?.abort();
        dialog = undefined;
        const canSend = stable && !!ready;
        if (resume && shown?.ready && shown.restricted === restricted && canSend) return "ready";
        resume = undefined;
        if (!shown || shown.ready !== canSend || shown.restricted !== restricted) {
          shown = { pid, ready: canSend, restricted, decide: send => { resume = send; } };
          hold(shown);
        }
        continue;
      }
      if (!stable) continue;
      if (ready) return "ready";
      if (!trust || pressed || state === "working" || state === "error" || state === "blocked") continue;
      if (!dialog && !options.automatic()) {
        asked = true;
        dialog = new AbortController();
        const { signal } = dialog;
        const scope = repository ? label + " · " + t("projects:aiControlTrustRepository") + " " + repository : label;
        void confirmProjectTrust({ label: scope, batch, total, signal, t }).then(result => { if (!signal.aborted) decision = result; });
        continue;
      }
      if (dialog && !decision) continue;
      // 上面已在授权往返后同步复核同一目录、菜单和选项。后续重启时即使旧菜单重现也不再操作。
      options.write(menu.keys);
      pressed = true;
      dialog = undefined;
      deadline = Date.now() + 30_000;
      if (decision?.remember) await options.remember();
    }
    return "ended";
  } finally {
    dialog?.abort();
    if (shown) hold();
    if (!asked) skipProjectTrust(batch, total);
  }
}
