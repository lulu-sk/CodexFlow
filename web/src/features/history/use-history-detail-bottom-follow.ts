// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { VirtualizedListHandle } from "./virtualized-list";

type HistoryDetailBottomFollowOptions = {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  virtualListRef: RefObject<VirtualizedListHandle | null>;
  viewportKey: string;
  items: readonly unknown[];
  virtualized: boolean;
};

/** 持续跟随历史末尾的内容与尺寸变化，用户离开底部后由调用方明确停止。 */
export function useHistoryDetailBottomFollow({
  scrollContainerRef, contentRef, virtualListRef, viewportKey, items, virtualized,
}: HistoryDetailBottomFollowOptions) {
  const followingRef = useRef(false);
  const frameRef = useRef(0);
  const latestRef = useRef({ itemCount: items.length, virtualized });

  /** 合并内容变化，在下一帧按最新列表和真实高度贴靠底部。 */
  const scheduleBottomFollow = useCallback(() => {
    if (!followingRef.current || frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const viewport = scrollContainerRef.current;
      if (!followingRef.current || !viewport) return;
      const latest = latestRef.current;
      if (latest.virtualized && latest.itemCount > 0)
        virtualListRef.current?.scrollToIndex(latest.itemCount - 1, { align: "end", behavior: "auto" });
      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (Math.abs(viewport.scrollTop - maxScrollTop) > 1)
        viewport.scrollTop = maxScrollTop;
      virtualListRef.current?.syncViewport();
    });
  }, [scrollContainerRef, virtualListRef]);

  /** 取消持续跟随及尚未执行的帧，避免抢回用户主动选择的阅读位置。 */
  const stopFollowingBottom = useCallback(() => {
    followingRef.current = false;
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
  }, []);

  /** 显式跳到底部时开启持续跟随，即使当前已经位于底部也生效。 */
  const startFollowingBottom = useCallback(() => {
    followingRef.current = true;
    scheduleBottomFollow();
  }, [scheduleBottomFollow]);

  useLayoutEffect(() => {
    stopFollowingBottom();
    return stopFollowingBottom;
  }, [stopFollowingBottom, viewportKey]);

  useLayoutEffect(() => {
    latestRef.current = { itemCount: items.length, virtualized };
    scheduleBottomFollow();
  }, [items, virtualized, scheduleBottomFollow]);

  useLayoutEffect(() => {
    const viewport = scrollContainerRef.current;
    const content = contentRef.current;
    if (!viewport) return;
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(scheduleBottomFollow)
      : null;
    observer?.observe(viewport);
    if (content) observer?.observe(content);
    viewport.addEventListener("load", scheduleBottomFollow, true);
    window.addEventListener("resize", scheduleBottomFollow);
    return () => {
      observer?.disconnect();
      viewport.removeEventListener("load", scheduleBottomFollow, true);
      window.removeEventListener("resize", scheduleBottomFollow);
    };
  }, [contentRef, items, scheduleBottomFollow, scrollContainerRef, viewportKey, virtualized]);

  return { startFollowingBottom, stopFollowingBottom, followingRef };
}
