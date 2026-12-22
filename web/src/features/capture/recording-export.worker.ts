import { render } from "./recording-media";

// 流写入有背压，每次等主进程确认后才发送下一块。
const abort = new AbortController();
let reply: ((response: { ok: boolean; value?: unknown }) => void) | undefined;
/** 只转交导出指令，工作线程不持有磁盘路径权限。 */
function call<T = void>(op: string, value?: unknown) {
  return new Promise<T>((resolve, reject) => {
    if (reply) return reject(Error("busy"));
    reply = (r) => (r.ok ? resolve(r.value as T) : reject(Error("write")));
    self.postMessage({ op, value });
  });
}
self.onmessage = ({ data }) => {
  if (data.abort) return abort.abort();
  if (data.op === "start") {
    const { url, cut, events, style, gains, solo, mixed } = data;
    void render({ call }, url, cut, events, style, gains, solo, abort.signal, (progress) =>
      self.postMessage({ progress }), "source", mixed, data.share,
    )
      .then((path) => self.postMessage({ path }))
      .catch(() => self.postMessage({ failed: true }));
    return;
  }
  const done = reply;
  reply = undefined;
  done?.(data);
};
