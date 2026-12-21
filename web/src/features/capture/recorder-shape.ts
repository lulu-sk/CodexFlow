import { useLayoutEffect, useRef } from "react";

/** 使用布局坐标避开卡片入场动画的位移，右下各补一个像素覆盖取整误差。 */
function controlRect(el: HTMLElement) {
  const x = el.offsetLeft, y = el.offsetTop;
  return { x, y, width: el.offsetWidth + 1, height: el.offsetHeight + 1 };
}

/** 仅在浮条移动、尺寸或交互模式变化时同步系统窗口区域。 */
export function useRecorderShape(active: boolean, expanded: boolean, layout?: object | string, size?: object) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef("");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) {
      last.current = "";
      return;
    }
    const frames = document.querySelectorAll<HTMLElement>('[data-rec="frame"]');
    /** 空数组表示标注或编辑时接管完整窗口。 */
    function sync() {
      if (!el) return;
      const rects = expanded ? [] : [controlRect(el)];
      if (!expanded) for (const frame of frames) {
        const clip = frame.parentElement!;
        const { width, height } = controlRect(frame);
        const x = frame.offsetLeft + clip.offsetLeft, y = frame.offsetTop + clip.offsetTop;
        const edges = [{ x: x - 4, y: y - 4, width: width + 8, height: 4 },
          { x: x - 4, y: y + height - 1, width: width + 8, height: 4 },
          { x: x - 4, y, width: 4, height }, { x: x + width - 1, y, width: 4, height }];
        for (const edge of edges) {
          const left = Math.max(edge.x, clip.offsetLeft), top = Math.max(edge.y, clip.offsetTop);
          const right = Math.min(edge.x + edge.width, clip.offsetLeft + clip.offsetWidth);
          const bottom = Math.min(edge.y + edge.height, clip.offsetTop + clip.offsetHeight);
          if (right > left && bottom > top) rects.push({ x: left, y: top, width: right-left, height: bottom-top });
        }
      }
      if (!expanded) {
        // 完成卡片的复制提示只占自身区域，避免提示期间拦截整个桌面。
        const tip = frames.length ? el.querySelector<HTMLElement>(':hover > [data-rec-tip]') : el.parentElement?.querySelector('[role="status"]');
        if (tip) {
          const r = tip.getBoundingClientRect();
          if (r.width) rects.push({ x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width) + 1, height: Math.ceil(r.height) + 1 });
        }
      }
      const key = JSON.stringify(rects);
      if (key === last.current) return;
      last.current = key;
      void window.recorder!.call("shape", rects);
    }
    sync();
    if (expanded) return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    el.addEventListener("mouseover", sync);
    el.addEventListener("mouseleave", sync);
    return () => {
      observer.disconnect();
      el.removeEventListener("mouseover", sync);
      el.removeEventListener("mouseleave", sync);
    };
  }, [active, expanded, layout, size]);
  return ref;
}
