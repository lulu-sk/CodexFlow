import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { crc32 } from "node:zlib";
import fields from "../feedback-fields.cjs";
import { issueToken } from "./github.mjs";

const { api, labels, week, parseFields } = fields;
const headers = { "Cache-Control": "no-store" };

/** 只回传状态码，避免泄露请求内容和内部错误。 */
function reject(status) {
  return new Response(null, { status, headers });
}

/** 仅保留画布截图所需的图像块，避免附带元数据或在云端解压不可信图片。 */
function screenshot(data) {
  const parts = [data.subarray(0, 33)];
  if (data[24] !== 8 || ![2, 6].includes(data[25]) || data.readUInt32BE(29) !== crc32(data.subarray(12, 29))) throw Error("header");
  let offset = 33;
  for (let count = 0; offset + 12 <= data.length && count < 4096; count++) {
    const end = offset + 12 + data.readUInt32BE(offset);
    if (end > data.length || data.readUInt32BE(end - 4) !== crc32(data.subarray(offset + 4, end - 4))) break;
    const type = data.toString("latin1", offset + 4, offset + 8);
    if (type === "IEND" && end === data.length && end === offset + 12 && parts.length > 1) return Buffer.concat([...parts, data.subarray(offset)]);
    if (type === "IDAT") parts.push(data.subarray(offset, end));
    else if (!/^[a-z]/.test(type)) break;
    offset = end;
  }
  throw Error("image");
}

export default {
  /** 先拦截无效请求和突发流量，再转交全局唯一的收件箱。 */
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP");
    if (!ip || url.search || request.headers.has("Origin")) return reject(403);
    const read = request.method === "GET" && /^\/private\/[1-9]\d{0,14}$/.test(url.pathname);
    if (!read && (request.method !== "POST" || url.pathname !== "/feedback")) return reject(404);
    if (!env.GITHUB_APP || !env.FEEDBACK_ADMIN_TOKEN || env.FEEDBACK_ADMIN_TOKEN.length < 32) return reject(503);
    if (!read) {
      if (request.headers.get("Content-Type") !== "application/json" || request.headers.has("Content-Encoding")) return reject(415);
      const size = Number(request.headers.get("Content-Length"));
      if (!Number.isSafeInteger(size) || size < 1 || size > 7 * 1024 ** 2) return reject(413);
    }
    const key = createHmac("sha256", env.FEEDBACK_ADMIN_TOKEN).update(ip).digest("hex");
    if (!(await env.BURST.limit({ key })).success) return reject(429);
    if (!read && !(await env.TOTAL.limit({ key: "feedback" })).success) return reject(429);
    if (read) {
      const actual = Buffer.from(request.headers.get("Authorization") || "");
      const expected = Buffer.from("Bearer " + env.FEEDBACK_ADMIN_TOKEN);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reject(403);
    }
    const inbox = env.INBOX.get(env.INBOX.idFromName("feedback"));
    return inbox.fetch(request, { headers: { "X-Source": key } });
  },
};

/** 所有地区共享一份限额和回执，附件只保留七天。 */
export class FeedbackInbox {
  /** 截图分块存放，避免超过单行大小上限。 */
  constructor(ctx, env) {
    this.env = env;
    this.retryAt = 0;
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY, issue INTEGER UNIQUE, digest TEXT, content TEXT, source TEXT, created INTEGER, checked INTEGER, details TEXT);
      CREATE TABLE IF NOT EXISTS images (id TEXT REFERENCES entries(id) ON DELETE CASCADE, part INTEGER, data BLOB, PRIMARY KEY(id,part));`);
  }

  /** 定时删除过期记录和关联截图，无新提交时也能清理。 */
  async alarm() {
    this.sql.exec("DELETE FROM entries WHERE created<=?", Date.now() - week);
    const { next } = this.sql.exec("SELECT min(created) AS next FROM entries").one();
    if (next) await this.storage.setAlarm(next + week);
  }

  /** 先检查回执再扣额度，同一请求重发不会重复入库。 */
  async fetch(request) {
    if (request.method === "GET") return this.read(new URL(request.url).pathname);
    const source = request.headers.get("X-Source");
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > 7 * 1024 ** 2) return reject(413);
    let payload;
    try { payload = parseFields(body); } catch { return reject(400); }
    const { id, category, text, details } = payload;
    const digest = createHash("sha256").update(body).digest("hex");
    if (await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now() + week);
    const now = Date.now();
    const [previous] = this.sql.exec("SELECT issue,digest,checked,created FROM entries WHERE id=?", id);
    if (previous && previous.digest !== digest) return reject(409);
    if (previous?.issue) return Response.json({ id, issue: previous.issue }, { headers });
    if (now < this.retryAt) return reject(503);
    if (previous) {
      if (now - previous.checked < 30000 || now - previous.created > 300000) return reject(429);
      this.sql.exec("UPDATE entries SET checked=? WHERE id=?", now, id);
      return this.publish(id, category, text, true);
    }
    const content = createHash("sha256").update(text.normalize("NFKC").toLowerCase().replace(/\s+/g, "")).digest("hex");
    const counts = this.sql.exec(
      `SELECT count(*) AS daily, count(*) FILTER (WHERE created>?) AS hourly, count(*) FILTER (WHERE source=?) AS personal,
        count(*) FILTER (WHERE content=? AND created>?) AS duplicate FROM entries WHERE created>?`,
      now - 3600000, source, content, now - 3600000, now - 86400000
    ).one();
    if (counts.duplicate || counts.personal >= 5 || counts.hourly >= 8 || counts.daily >= 20) return reject(429);
    // 只有允许新增的反馈才需要逐块校验和清理截图。
    let data;
    try { if (payload.data) data = screenshot(payload.data); } catch { return reject(400); }
    this.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO entries(id,digest,content,source,created,checked,details) VALUES(?,?,?,?,?,?,?)",
        id, digest, content, source, now, now, JSON.stringify(details));
      const chunk = 1024 ** 2;
      for (let offset = 0; data && offset < data.length; offset += chunk) {
        this.sql.exec("INSERT INTO images VALUES(?,?,?)", id, offset, data.subarray(offset, offset + chunk));
      }
    });
    return this.publish(id, category, text, false);
  }

  /** 匿名内容只作为纯文本发布，超时后仅查单，避免重复创建。 */
  async publish(id, category, text, retry) {
    const marker = "<!-- codexflow:" + createHmac("sha256", this.env.FEEDBACK_ADMIN_TOKEN).update(id).digest("hex") + " -->";
    let token;
    try {
      // 同一收件箱的并发提交只申请一次授权，不持久保存令牌。
      this.authorizing ??= issueToken(JSON.parse(this.env.GITHUB_APP)).finally(() => { this.authorizing = undefined; });
      token = await this.authorizing;
    } catch (error) {
      if (error.retryAt > this.retryAt) this.retryAt = error.retryAt;
      // 尚未请求建单，可以安全释放本次占位，允许原样重试。
      if (!retry) this.sql.exec("DELETE FROM entries WHERE id=? AND issue IS NULL", id);
      return reject(503);
    }
    const options = {
      headers: { Authorization: "Bearer " + token, "User-Agent": "CodexFlow-Feedback", "Content-Type": "application/json" },
      redirect: "manual", signal: AbortSignal.timeout(15000),
    };
    let issue;
    try {
      if (retry) {
        const result = await fetch(api + "?state=all&per_page=100&sort=created&direction=desc", options);
        if (!result.ok) return reject(503);
        issue = (await result.json()).find(item => !item.pull_request && item.body?.endsWith(marker))?.number;
      } else {
        const summary = text.replace(/[^\p{L}\p{N} ]/gu, " ").trim().slice(0, 80);
        const title = "[应用内" + labels[category] + "] " + summary;
        const body = "来自应用内匿名反馈\n\n    " + text.replace(/\r\n?|\n/g, "\n    ") + "\n\n" + marker;
        const result = await fetch(api, { ...options, method: "POST", body: JSON.stringify({ title, body }) });
        if (!result.ok) return reject(503);
        issue = (await result.json()).number;
      }
    } catch { return reject(503); }
    if (!Number.isSafeInteger(issue) || issue < 1) return reject(503);
    this.sql.exec("UPDATE entries SET issue=? WHERE id=?", issue, id);
    return Response.json({ id, issue }, { headers });
  }

  /** 私有附件只能按已确认的公开单号读取。 */
  read(path) {
    const after = Date.now() - week;
    const [row] = this.sql.exec("SELECT id,details FROM entries WHERE issue=? AND created>?", Number(path.slice(9)), after);
    if (!row) return reject(404);
    const details = JSON.parse(row.details);
    const parts = this.sql.exec("SELECT data FROM images WHERE id=? ORDER BY part", row.id).toArray();
    if (parts.length) details.png = Buffer.concat(parts.map(p => Buffer.from(p.data))).toString("base64");
    return Response.json(details, { headers });
  }
}
