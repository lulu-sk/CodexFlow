import React from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { initI18n } from "@/i18n/setup";
import { installPreventReloadShortcuts } from "@/lib/preventReloadShortcuts";
import { installQuietFocus } from "@/lib/quiet-focus";
import { applyTheme, getCachedThemeSetting } from "@/lib/theme";
import { showDesktop } from "./desktop";
import { Pinned } from "./pinned";

/** 截图和贴图只加载自己的界面与文案，避免重复启动终端和主应用。 */
async function start() {
  installPreventReloadShortcuts();
  installQuietFocus();
  applyTheme(getCachedThemeSetting() ?? "system");
  await initI18n(["common", "capture"]);
  const root = createRoot(document.getElementById("root")!);
  if (window.recorder) {
    const { Recorder }=await import("./recorder");
    root.render(<Recorder />);
  } else if (window.capturePin) root.render(<Pinned />);
  else if (window.desktopCapture) await showDesktop(root);
}

void start().catch(() => window.close());
