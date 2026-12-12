import type { UpdateLatest } from "../../../../electron/update/types";

/** 先匹配完整语言，再匹配主语言及通用原文。 */
export function localizedNotes(latest: UpdateLatest | undefined, language: string): string {
  if (!latest) return "";
  const locale = language.toLowerCase();
  const notes = Object.fromEntries(Object.entries(latest.notesLocales ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  return notes[locale] || notes[locale.split("-")[0]] || latest.notes || Object.values(notes)[0] || "";
}

/** 将纯文本拆成段落和带编号的条目，不解析其他标记。 */
export function splitReleaseNotes(text: string) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const numbered = /^(\d+)\. (.+)$/.exec(line);
    return numbered ? { number: numbered[1], text: numbered[2] } : { text: line };
  });
}

/** 使用真实更新对话框的内容布局，供预览一同复用。 */
export function ReleaseNotes({ text }: { text: string }) {
  return <div className="cf-update-notes cf-scroll-area max-h-[220px] space-y-2 overflow-y-auto pr-1 leading-relaxed">
    {splitReleaseNotes(text).map((line, index) => (
      <div key={index} className="flex min-w-0 items-start gap-2.5 break-words">
        {line.number && <span className="mt-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--cf-panel-field)] px-1 text-[11px] font-semibold tabular-nums text-[var(--cf-panel-secondary)]">{line.number}</span>}
        <p className="min-w-0">{line.text}</p>
      </div>
    ))}
  </div>;
}
