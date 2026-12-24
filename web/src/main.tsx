// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import '@/lib/monaco-workers';
import App from './App';
import { MessageDialogHost } from '@/components/ui/message-dialog';
import { I18nextProvider } from 'react-i18next';
import i18n, { initI18n } from '@/i18n/setup';
import ErrorBoundary from '@/components/ErrorBoundary';
import { applyTheme, getCachedThemeSetting } from '@/lib/theme';
import { installPreventReloadShortcuts } from '@/lib/preventReloadShortcuts';
import { installRendererLifecycleLogging } from '@/lib/renderer-lifecycle-log';
import { installRendererRuntimeDiagnostics } from '@/lib/runtime-diagnostics';
import { installInputFocusRecovery } from '@/lib/input-focus-recovery';
import { installQuietFocus } from '@/lib/quiet-focus';

const cachedThemeSetting = getCachedThemeSetting();
applyTheme(cachedThemeSetting ?? 'system');
// 关键：阻止 Ctrl/Cmd+R、F5 导致的渲染进程 reload（不影响 xterm 接收按键）
installPreventReloadShortcuts();
installInputFocusRecovery();
installQuietFocus();
installRendererLifecycleLogging();
installRendererRuntimeDiagnostics();

const root = createRoot(document.getElementById('root')!);

// 初始化 i18n 后再渲染，避免首次闪烁，并把关键阶段写入主进程日志
(async () => {
  let DIAG = false;
  try { DIAG = !!(globalThis as any).__cf_ui_debug_cache__ || !!((await (window as any)?.host?.debug?.get?.())?.global?.diagLog); } catch {}
  if (DIAG) { try { await (window as any)?.host?.utils?.perfLog?.('renderer:boot start'); } catch {} }
  try { await initI18n(); } catch (e) { if (DIAG) { try { await (window as any)?.host?.utils?.perfLog?.('renderer:initI18n error ' + String((e as any)?.stack || e)); } catch {} } }
  if (DIAG) { try { await (window as any)?.host?.utils?.perfLog?.('renderer:render start'); } catch {} }
  root.render(
    <React.StrictMode>
      <I18nextProvider i18n={i18n}>
        <ErrorBoundary>
          <App />
          <MessageDialogHost />
        </ErrorBoundary>
      </I18nextProvider>
    </React.StrictMode>
  );
  if (DIAG) { try { await (window as any)?.host?.utils?.perfLog?.('renderer:render done'); } catch {} }
})();
