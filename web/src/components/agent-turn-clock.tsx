// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useEffect, useState, type ReactNode } from "react";

/** 将计时刷新限制在可见状态栏；倒计时结束或隐藏后停止刷新。 */
export function AgentTurnClock({ active, working, scheduledAt, children }: {
  active: boolean;
  working: boolean;
  scheduledAt?: number;
  children: () => ReactNode;
}) {
  const [, tick] = useState(0);
  const running = active && (working || Number(scheduledAt || 0) > Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return children();
}
