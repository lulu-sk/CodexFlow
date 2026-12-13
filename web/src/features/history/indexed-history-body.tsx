// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DetailView } from "../../../../electron/history-detail/contracts";
import { HistoryContentLoading } from "./history-content-loading";

type Listener = { resolve: (view: DetailView) => void; reject: (error: Error) => void };
type Job = { view: DetailView; listeners: Set<Listener>; requestId: string; started: boolean };

/** 有界正文窗口，合并同一消息请求，离屏时取消并释放使用关系。 */
export class HistoryBodyWindow {
  private cache = new Map<number, { view: DetailView; bytes: number }>();
  private jobs = new Map<number, Job>();
  private active = 0;
  private bytes = 0;
  private disposed = false;
  private leases = new Map<number, { count: number; bytes: number }>();
  private mountedBytes = 0;
  /** 将窗口绑定不可变查询，避免筛选或会话切换后复用错正文。 */
  constructor(private token: string, private queryId: string) {}

  /** React 严格模式重新安装订阅时恢复窗口，避免复用已清理实例后不再读取。 */
  activate(): void { this.disposed = false; this.pump(); }

  /** 订阅一条完整消息；重复挂载共享读取，卸载只移除自己的需求。 */
  acquire(view: DetailView, listener: Listener): () => void {
    const index = view.originalIndex;
    let lease = this.leases.get(index);
    if (!lease) {
      const bytes = Math.max(65536, Number(view.message.textLength || 0) * 2 + 65536);
      if (this.leases.size >= 64 || this.mountedBytes + bytes > 48 * 1024 * 1024) {
        listener.reject(new Error("当前可见正文超过窗口预算，请缩小展开范围后重试"));
        return () => {};
      }
      lease = { count: 0, bytes }; this.leases.set(index, lease); this.mountedBytes += bytes;
    }
    lease.count++;
    /** 最后一个正文使用者离开时释放预留额度。 */
    const releaseLease = () => {
      if (this.leases.get(index) !== lease) return;
      if (--lease!.count === 0) { this.leases.delete(index); this.mountedBytes -= lease!.bytes; }
    };
    const cached = this.cache.get(view.originalIndex);
    if (cached) {
      this.cache.delete(view.originalIndex); this.cache.set(view.originalIndex, cached);
      listener.resolve(cached.view);
      return releaseLease;
    }
    let job = this.jobs.get(view.originalIndex);
    if (!job) {
      job = { view, listeners: new Set(), requestId: crypto.randomUUID(), started: false };
      this.jobs.set(view.originalIndex, job);
    }
    job.listeners.add(listener);
    this.pump();
    return () => {
      releaseLease();
      job!.listeners.delete(listener);
      if (job!.listeners.size === 0 && this.jobs.get(view.originalIndex) === job) {
        this.jobs.delete(view.originalIndex);
        if (job!.started) void window.host.history.detailCancel({ requestId: job!.requestId });
      }
    };
  }

  /** 最多同时读取两页，候选只来自实际挂载的虚拟行。 */
  private pump(): void {
    if (this.disposed) return;
    for (const [index, job] of this.jobs) {
      if (this.active >= 2) break;
      if (job.started || !job.listeners.size) continue;
      job.started = true;
      this.active++;
      void window.host.history.detailPage({ token: this.token, queryId: this.queryId, indices: [index], requestId: job.requestId }).then((reply) => {
        if (!reply.ok) throw new Error(reply.error);
        const value = reply.value[0];
        if (!value) throw new Error("历史消息不存在或查询已失效");
        if (this.disposed || this.jobs.get(index) !== job || !job.listeners.size) return;
        const bytes = JSON.stringify(value).length * 2;
        if (bytes <= 24 * 1024 * 1024) {
          this.cache.set(index, { view: value, bytes }); this.bytes += bytes;
          while (this.bytes > 24 * 1024 * 1024 || this.cache.size > 64) {
            const oldest = this.cache.keys().next().value!;
            this.bytes -= this.cache.get(oldest)!.bytes; this.cache.delete(oldest);
          }
        }
        for (const listener of job.listeners) listener.resolve(value);
      }).catch((reason) => {
        if (!this.disposed && this.jobs.get(index) === job)
          for (const listener of job.listeners) listener.reject(new Error(String(reason?.message || reason)));
      }).finally(() => {
        this.active--;
        if (this.jobs.get(index) === job) this.jobs.delete(index);
        this.pump();
      });
    }
  }

  /** 关闭窗口时取消所有在途页，迟到结果不重新进入缓存或界面。 */
  dispose(): void {
    this.disposed = true;
    for (const job of this.jobs.values()) if (job.started) void window.host.history.detailCancel({ requestId: job.requestId });
    this.jobs.clear(); this.cache.clear(); this.leases.clear(); this.bytes = 0; this.mountedBytes = 0;
  }
}

const BodyContext = createContext<HistoryBodyWindow | null>(null);

/** 为当前不可变查询提供独立正文缓存，查询变化后整体释放旧窗口。 */
export function IndexedHistoryBodyProvider({ token, queryId, children }: { token: string; queryId: string; children: React.ReactNode }) {
  const bodyWindow = useMemo(() => token && queryId ? new HistoryBodyWindow(token, queryId) : null, [token, queryId]);
  useEffect(() => { bodyWindow?.activate(); return () => bodyWindow?.dispose(); }, [bodyWindow]);
  return <BodyContext.Provider value={bodyWindow}>{children}</BodyContext.Provider>;
}

/** 只在行挂载时请求完整正文，加载后继续使用原消息渲染器及操作入口。 */
export function IndexedHistoryRow({ view, render, onReady, onRetry }: { view: DetailView; render: (view: DetailView) => React.ReactNode; onReady: () => void; onRetry?: () => void }) {
  const bodyWindow = useContext(BodyContext);
  const { t } = useTranslation("history");
  const [loaded, setLoaded] = useState<{ window: HistoryBodyWindow; view: DetailView } | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useEffect(() => {
    if (!bodyWindow) return;
    let active = true;
    setError("");
    const release = bodyWindow.acquire(view, {
      resolve: (value) => { if (active) { setLoaded({ window: bodyWindow, view: { ...value, bodyVersion: view.bodyVersion } }); readyRef.current(); } },
      reject: (reason) => { if (active) setError(reason.message); },
    });
    return () => { active = false; release(); };
  }, [bodyWindow, view.originalIndex, retry]);
  if (bodyWindow && loaded && loaded.view.messageKey === view.messageKey && (loaded.window === bodyWindow ||
    (view.bodyVersion && view.bodyVersion === loaded.view.bodyVersion && !view.message.content.some((item) => item.type === "image"))))
    return <>{render(loaded.view)}</>;
  if (!error) return <HistoryContentLoading label={t("detailPageLoading")} messageKey={view.messageKey} />;
  return <div data-history-message-key={view.messageKey} data-history-body-pending className="min-h-24 p-3 text-sm text-[var(--cf-text-secondary)]" role="status">{error || t("detailPageLoading")}{error ? <button type="button" className="ml-2 underline" onClick={() => { setRetry((value) => value + 1); onRetry?.(); }}>{t("detailRetry")}</button> : null}</div>;
}
