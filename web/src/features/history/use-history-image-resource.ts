// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useCallback, useEffect, useState } from "react";

/** 仅为新历史资源选择尺寸，其他图片调用者保留原地址和加载行为。 */
export function historyImageVariant(source: string, size: "thumb" | "preview" | "original", metadata = false): string {
  if (!/^codexflow-history:\/\//i.test(source)) return source;
  const url = new URL(source); url.searchParams.set("size", size);
  if (metadata) url.searchParams.set("metadata", "1");
  return url.href;
}

/** 单图按实际可见性加载，离屏或关闭时中止请求并撤销二进制地址。 */
export function useHistoryImageResource(source: string, size: "thumb" | "preview" | "original", enabled: boolean, observe = false, recheckOnFocus = false) {
  const indexed = /^codexflow-history:\/\//i.test(source);
  const [element, setElement] = useState<HTMLImageElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<{ source: string; size: string; url: string; error: string; missing?: boolean } | null>(null);
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce((value) => value + 1), []);
  useEffect(() => {
    if (!recheckOnFocus || !indexed || !enabled || (observe && !visible)) return;
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [recheckOnFocus, indexed, enabled, observe, visible, retry]);
  useEffect(() => {
    if (!observe || !indexed || !element) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => setVisible(entries.some((entry) => entry.isIntersecting)), { rootMargin: "80px" });
    observer.observe(element);
    return () => { observer.disconnect(); setVisible(false); };
  }, [observe, indexed, element]);
  useEffect(() => {
    if (!indexed || !enabled || (observe && !visible)) { setState(null); return; }
    const controller = new AbortController();
    let objectURL = "";
    setState(null);
    void fetch(historyImageVariant(source, size), { signal: controller.signal }).then(async (response) => {
      if (!response.ok) {
        const error = (await response.text()) || "图片读取失败";
        if (!controller.signal.aborted) setState({ source, size, url: "", error, missing: response.status === 404 });
        return;
      }
      // Electron 29 直接把较大的自定义协议响应读成 Blob 会失败，先读取服务已限长的图片字节。
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      objectURL = URL.createObjectURL(new Blob([bytes], { type: response.headers.get("Content-Type") || "" }));
      setState({ source, size, url: objectURL, error: "" });
    }).catch((error) => {
      if (!controller.signal.aborted) setState({ source, size, url: "", error: String(error?.message || error) });
    });
    return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
  }, [source, size, indexed, enabled, observe, visible, nonce]);
  const current = state?.source === source && state.size === size ? state : null;
  return { src: indexed ? current?.url || undefined : source, error: current?.error || "", missing: !!current?.missing, ref: setElement, element, retry, indexed };
}
