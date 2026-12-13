// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useEffect, useRef, useState } from "react";
import type { DetailProvider, DetailSnapshot, DetailQueryResult, DetailQuery, DetailView } from "../../../../electron/history-detail/contracts";

/** 管理详情来源；刷新同一来源时保留已读内容，过期请求不能写回新会话。 */
export function useIndexedHistorySource(enabled: boolean, filePath: string, fingerprint: string, providerId?: DetailProvider) {
  const [snapshot, setSnapshot] = useState<DetailSnapshot | null>(null);
  const [snapshotSource, setSnapshotSource] = useState("");
  const [preview, setPreview] = useState<{ source: string; views: DetailView[] } | null>(null);
  const source = `${providerId ?? "codex"}:${filePath}`;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const currentToken = useRef("");
  const displayedToken = useRef("");
  /** 新目录提交后才释放旧正文和图片的读取权限。 */
  const commit = (token: string) => {
    const previous = displayedToken.current;
    displayedToken.current = token;
    if (previous && previous !== token && previous !== currentToken.current)
      void window.host.history.detailClose({ token: previous });
  };
  const latestFingerprint = useRef(fingerprint);
  latestFingerprint.current = fingerprint;
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    setSnapshot(null); setPreview(null); setError("");
    return () => {
      const token = currentToken.current;
      commit("");
      currentToken.current = "";
      if (token) void window.host.history.detailClose({ token });
    };
  }, [enabled, source]);

  useEffect(() => {
    if (!enabled || !filePath) return;
    let active = true;
    let running = false;
    let requestId = "";
    let completedFingerprint: string | null = null;
    /** 同源追加合并为串行刷新，保留当前索引进度，不让高频通知反复取消冷扫描。 */
    const refresh = () => {
      if (!active || running || completedFingerprint === latestFingerprint.current) return;
      running = true; setLoading(true); setError("");
      void (async () => {
        while (active) {
          const wanted = latestFingerprint.current;
          requestId = crypto.randomUUID();
          try {
            const reply = await window.host.history.detailOpen({ filePath, requestId, ...(providerId === "claude" ? { providerId } : {}) });
            if (!reply.ok) throw new Error(reply.error);
            if (!active) { void window.host.history.detailClose({ token: reply.value.token }); return; }
            const previous = currentToken.current;
            currentToken.current = reply.value.token;
            setSnapshotSource(source); setSnapshot(reply.value); setPreview(null);
            if (previous && previous !== displayedToken.current && previous !== reply.value.token) void window.host.history.detailClose({ token: previous });
            completedFingerprint = wanted;
          } catch (reason) {
            if (active && wanted === latestFingerprint.current) {
              setError(String((reason as Error)?.message || reason));
              if (!currentToken.current) {
                try {
                  const result = await window.host.history.detailPreview({ filePath, providerId });
                  if (active && wanted === latestFingerprint.current && result.ok) setPreview({ source, views: result.value });
                } catch {}
              }
              if (wanted === latestFingerprint.current) break;
            }
          }
          if (wanted === latestFingerprint.current) break;
        }
      })().finally(() => { running = false; if (active) setLoading(false); });
    };
    refreshRef.current = refresh;
    refresh();
    return () => { active = false; if (refreshRef.current === refresh) refreshRef.current = () => {}; if (requestId) void window.host.history.detailCancel({ requestId }); };
  }, [enabled, source, retryNonce]);

  useEffect(() => { refreshRef.current(); }, [fingerprint]);

  return { commit, snapshot: enabled && snapshotSource === source ? snapshot : null, preview: enabled && preview?.source === source ? preview.views : [], error, loading, retry: () => setRetryNonce((value) => value + 1) };
}

/** 查询全历史的筛选、命中和图片绑定目录，正文仍通过独立页面接口按需取得。 */
export function useIndexedHistoryQuery(snapshot: DetailSnapshot | null, query: DetailQuery) {
  const [state, setState] = useState<{ snapshot: DetailSnapshot; key: string; result: DetailQueryResult } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const queryKey = JSON.stringify(query);
  useEffect(() => {
    if (!snapshot) { setState(null); setError(""); return; }
    let active = true;
    setLoading(true); setError("");
    const requestId = crypto.randomUUID();
    void window.host.history.detailQuery({ token: snapshot.token, requestId, query: JSON.parse(queryKey) }).then((reply) => {
      if (!reply.ok) throw new Error(reply.error);
      if (active) setState({ snapshot, key: queryKey, result: reply.value });
    }).catch((reason) => { if (active) setError(String(reason?.message || reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; void window.host.history.detailCancel({ requestId }); };
  }, [snapshot?.token, snapshot?.version, queryKey]);
  // 同一会话追加时维持可读目录。切换来源或修改搜索条件不复用旧结果。
  const display = state && snapshot && state.snapshot.id === snapshot.id
    && (state.key === queryKey || (state.snapshot.token !== snapshot.token && JSON.parse(state.key).search === query.search))
    ? state : null;
  return { result: display?.result ?? null, snapshot: display?.snapshot, error, loading };
}
