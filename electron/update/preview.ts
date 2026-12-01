import path from "node:path";
import { disk } from "./files";
import { UPDATE_VERSION, type UpdateLatest, type UpdatePreview } from "./types";

/** 校验整份草稿，错误时给出可定位的行号。 */
export function parsePreview(text: string): UpdateLatest {
  const source = text.replace(/^\uFEFF/, "");
  let value: UpdateLatest;
  try {
    value = JSON.parse(source);
  } catch (error) {
    const message = String((error as Error).message);
    const offset = /position (\d+)/.exec(message)?.[1];
    const line = /line (\d+)/.exec(message)?.[1] ?? String(source.slice(0, offset ? Number(offset) : source.length).split("\n").length);
    throw new Error(`Line ${line} · ${message}`);
  }
  const check = (key: string) => new Error(`Line ${source.slice(0, Math.max(0, source.indexOf(JSON.stringify(key)))).split("\n").length} · Invalid ${key}`);
  if (!value || typeof value.version !== "string" || !UPDATE_VERSION.test(value.version)) throw check("version");
  if (typeof value.notes !== "string") throw check("notes");
  const locales = value.notesLocales;
  if (locales !== undefined && (!locales || typeof locales !== "object" || Array.isArray(locales)
    || Object.values(locales).some((note) => typeof note !== "string"))) throw check("notesLocales");
  return { version: value.version, notes: value.notes, notesLocales: locales };
}

/** 按实际路径重读草稿，兼容编辑器改名保存并保留最后一份有效内容。 */
export function watchPreview(file: string, emit: (preview: UpdatePreview) => void): () => void {
  let latest: UpdateLatest | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const name = path.basename(file);
  /** 读入完整草稿才替换预览。 */
  function read() {
    try {
      if (disk.statSync(file).size > 256 * 1024) throw new Error("Preview exceeds 256 KB");
      latest = parsePreview(disk.readFileSync(file, "utf8"));
      emit({ name, latest });
    } catch (error) {
      emit({ name, latest, error: String((error as Error).message) });
    }
  }
  read();
  try {
    const watcher = disk.watch(path.dirname(file), (_event, filename) => {
      if (filename && filename.toLowerCase() !== name.toLowerCase()) return;
      clearTimeout(timer);
      timer = setTimeout(read, 200);
    });
    watcher.on("error", (error) => emit({ name, latest, error: error.message }));
    return () => { clearTimeout(timer); watcher.close(); };
  } catch {
    const poll = setInterval(read, 250);
    return () => clearInterval(poll);
  }
}
