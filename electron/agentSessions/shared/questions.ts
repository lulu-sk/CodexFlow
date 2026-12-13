import type { Message, MessageContent } from "../../history";

/** 兼容工具参数和答复中包裹的 JSON 字符串。 */
function decode(value: any): any {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** 只展示引擎明确标记的交互问答，不把一般工具参数或输出带入对话。 */
export class HistoryQuestions {
  private pending = new Map<string, { item: MessageContent; secret: boolean; remaining?: Set<number> }>();
  private answered = new Set<string>();

  /** 按调用编号关联多道问题，不根据相邻消息猜测回答。 */
  ask(id: unknown, name: unknown, input: unknown): Message | undefined {
    if (typeof id !== "string" || !id || typeof name !== "string"
      || !/^(AskUserQuestion|ask_user_question|ask_user|request_user_input|request_user_input_async)$/i.test(name)) return;
    const args = decode(input);
    const list = Array.isArray(args?.questions) ? args.questions : [args];
    const lines: string[] = [];
    for (const question of list) {
      const title = question?.question ?? question?.title ?? question?.prompt;
      if (typeof title !== "string" || !title.trim()) continue;
      lines.push(title);
      if (Array.isArray(question.options))
        for (const option of question.options) {
          const label = typeof option === "string" ? option : option?.label;
          if (typeof label === "string") lines.push(`- ${label}${option?.description ? " · " + option.description : ""}`);
        }
      lines.push("");
    }
    if (!lines.length) return;
    const item: MessageContent = { type: "output_text", text: lines.join("\n").trim(), interaction: "pending" };
    const remaining = name.toLowerCase() === "request_user_input_async" ? new Set<number>(list.keys()) : undefined;
    this.pending.set(id, { item, secret: list.some((q: any) => q?.isSecret || q?.is_secret), remaining });
    return { role: "assistant", content: [item] };
  }

  /** 只取答复和批注，保留自由输入与多选，保密字段不进入搜索和导出。 */
  answer(id: unknown, output: any, cancelled = false): Message | undefined {
    if (typeof id !== "string") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.item.interaction = "question";
    const part = Array.isArray(output) ? output[0] : output;
    const value = decode(part?.functionResponse?.response?.output ?? part?.text ?? part);
    const answers = value?.answers;
    const lines: string[] = [];
    if (answers && typeof answers === "object") {
      for (const [key, entry] of Object.entries<any>(answers)) {
        const answer = entry?.answers ?? entry;
        const text = Array.isArray(answer) ? answer.join("、") : String(answer ?? "");
        const note = value.annotations?.[key]?.notes;
        lines.push([key, text, note].filter(Boolean).join("\n"));
      }
    } else if (typeof value === "string") lines.push(value);
    else if (value != null) lines.push(JSON.stringify(value));
    const text = pending.secret ? "••••" : lines.join("\n\n").trim();
    const dismissed = cancelled || !lines.length || !text || /^User dismissed ask_user dialog/.test(text);
    return { role: "user", content: [{ type: "input_text", text: dismissed ? "—" : text, interaction: dismissed ? "cancelled" : "answer" }] };
  }

  /** 桌面端与终端按调用编号和题号异步作答，事件与正文可能重复记录同一次回答。 */
  private asyncReply(content: any): Message | null | undefined {
    const parts = Array.isArray(content) ? content : [content];
    const replies = [];
    for (const part of parts) {
      const text = typeof part === "string" ? part : part?.text;
      const match = typeof text === "string" && text.trim().match(/^<send_user_message_question_reply>([\s\S]+)<\/send_user_message_question_reply>$/);
      if (!match) return;
      const payload = decode(match[1]);
      for (const reply of Array.isArray(payload) ? payload : [payload]) {
        if (typeof reply?.questionItemId !== "string" || !reply.questionItemId || typeof reply.answer !== "string" || typeof reply.question !== "string") return;
        replies.push(reply);
      }
    }
    if (!replies.length) return;
    const lines: string[] = [];
    for (const reply of replies) {
      const id = reply.questionItemId;
      if (this.answered.has(id)) continue;
      this.answered.add(id);
      const key = decode(id);
      const indexed = Array.isArray(key) && key[0] === "request_user_input_async" && Number.isInteger(key[2]);
      const pending = this.pending.get(indexed ? key[1] : id);
      if (pending?.remaining) {
        if (indexed) pending.remaining.delete(key[2]);
        else pending.remaining.clear();
        if (!pending.remaining.size) pending.item.interaction = "question";
      }
      lines.push([reply.question, pending?.secret ? "••••" : reply.answer].filter(Boolean).join("\n"));
    }
    return lines.length ? { role: "user", content: [{ type: "input_text", text: lines.join("\n\n"), interaction: "answer" }] } : null;
  }

  /** 正文搜索和详情共用解析规则。null 表示已消费的回执或重复消息。 */
  codex(record: any): Message | null | undefined {
    const item = record?.type === "response_item" ? record.payload : record;
    if (record?.type === "event_msg" && record.payload?.type === "user_message")
      return this.asyncReply(record.payload.message);
    if (item?.type === "message" && item.role === "user")
      return this.asyncReply(item.content);
    if (item?.type === "function_call" || item?.type === "custom_tool_call")
      return this.ask(item.call_id, item.name, item.arguments ?? item.input);
    if (item?.type === "function_call_output" || item?.type === "custom_tool_call_output") {
      if (this.pending.get(item.call_id)?.remaining) {
        const output = Array.isArray(item.output) ? item.output[0] : item.output;
        if (decode(output?.text ?? output)?.accepted === true) return null;
        return this.answer(item.call_id, output, true);
      }
      return this.answer(item.call_id, item.output);
    }
  }
}
