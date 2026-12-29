// SPDX-License-Identifier: Apache-2.0
import { confirmAction } from "./message-dialog";

type TrustRequest = { batch?: string; total?: number; label: string; signal: AbortSignal; t: (key: string) => string };
type Decision = { allowed: boolean; remember: boolean };
type Pending = Pick<TrustRequest, "label" | "t"> & { finish: (allowed: boolean, remember: boolean) => void };
type Batch = { arrived: number; items: Set<Pending>; timer?: ReturnType<typeof setTimeout>; dialog?: AbortController };
const batches = new Map<string, Batch>();

/** 弹窗入队前固定名单，迟到的项目另行确认。 */
async function show(batch: Batch, id?: string) {
  if (id) batches.delete(id);
  clearTimeout(batch.timer);
  const items = [...batch.items];
  if (!items.length) return;
  const { t } = items[0];
  const labels = items.map(({ label }) => "• " + label.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
  let remember = false;
  batch.dialog = new AbortController();
  const allowed = await confirmAction({
    title: t("projects:aiControlTrustTitle"),
    message: t("projects:aiControlTrustRisk") + "\n\n" + labels.join("\n"),
    confirmLabel: t("projects:aiControlTrustYes"), cancelLabel: t("projects:aiControlTrustNo"),
    checks: [{ label: t("projects:aiControlTrustRemember"), onConfirm: () => { remember = true; } }],
    signal: batch.dialog.signal,
  });
  for (const item of batch.items) item.finish(allowed, remember);
}

/** 同批有些引擎可能启动失败或等待登录，首项到达后最多等两秒。 */
function arrive(id?: string, total = 1, request?: TrustRequest & { resolve: (choice: Decision) => void }) {
  const batch: Batch = (id && batches.get(id)) || { arrived: 0, items: new Set() };
  if (request) {
    const { signal, label, t, resolve } = request;
    const item: Pending = { label, t, finish: (allowed, remember) => {
      signal.removeEventListener("abort", cancel);
      resolve({ allowed, remember });
    } };
    /** 单独撤回失效项，所有目标都失效时关闭或移除整个弹窗。 */
    const cancel = () => {
      batch.items.delete(item);
      item.finish(false, false);
      if (!batch.items.size) batch.dialog?.abort();
    };
    if (signal.aborted) cancel();
    else {
      batch.items.add(item);
      signal.addEventListener("abort", cancel, { once: true });
    }
  }
  if (!id || ++batch.arrived >= total) void show(batch, id);
  else if (!batch.timer) {
    batches.set(id, batch);
    batch.timer = setTimeout(() => void show(batch, id), 2000);
  }
}

/** 单项立即询问，批量请求按启动批次合并。 */
export function confirmProjectTrust(options: TrustRequest): Promise<Decision> {
  return new Promise(resolve => arrive(options.batch, options.total, { ...options, resolve }));
}

/** 无需询问的项目也计入总数，避免其他项目白等。 */
export function skipProjectTrust(batch?: string, total?: number): void {
  if (batch && total && total > 1) arrive(batch, total);
}
