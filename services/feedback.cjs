// 单实例反馈服务。凭据仅由服务端环境提供，客户端只能提交和查询公开单号。
const { createServer } = require("node:http");
const DatabaseSync = process.getBuiltinModule?.("node:sqlite")?.DatabaseSync ?? require("better-sqlite3");
const { isIP } = require("node:net");
const { createHmac, createHash, timingSafeEqual } = require("node:crypto");
const sharp = require("sharp");
const { api, labels, week, requireValid, parseFields } = require("./feedback-fields.cjs");

/** 限制流式请求大小，并解码检查附件后去除元数据。 */
async function parse(req) {
  requireValid(req.headers["content-type"]?.split(";")[0] === "application/json");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireValid(size <= 7 * 1024 ** 2, 413);
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const { id, category, text, details, data } = parseFields(body);
  if (data) {
    const image = sharp(data, { limitInputPixels: 32000000, failOn: "warning" });
    const meta = await image.metadata();
    requireValid(meta.format === "png" && Math.max(meta.width, meta.height) <= 16384);
    const clean = await image.png().toBuffer();
    requireValid(clean.length <= 5 * 1024 ** 2, 413);
    details.png = clean.toString("base64");
  }
  return { id, category, text, details, digest: createHash("sha256").update(body).digest("hex") };
}

/** 保存请求号后再调用外部服务，未知结果只核对，绝不自动再建。 */
function feedbackServer({ database, token, admin, notify, request = fetch, hourly = 120, daily = 1000, trustedProxy }) {
  requireValid(token && admin?.length >= 24 && database);
  const db = new DatabaseSync(database);
  db.exec("PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, digest TEXT, created INTEGER, details TEXT, issue INTEGER UNIQUE, notified INTEGER DEFAULT 0)");
  // 参照边缘信箱按匿名来源、整小时和整天记账。重启不重置配额。
  requireValid(Number.isSafeInteger(hourly) && hourly >= 0 && Number.isSafeInteger(daily) && daily >= 0);
  db.exec("CREATE TABLE IF NOT EXISTS quota (bucket TEXT PRIMARY KEY, expires INTEGER, used INTEGER)");
  const consume = db.prepare(`INSERT INTO quota VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET used=used+1
    WHERE used < ? RETURNING used`);
  /** 提交和时限计数在同一事务内占位，重复回执不消耗新建额度。 */
  function reserve(id, digest, details) {
    const now = Date.now();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [period, limit] of [[3600000, Math.min(hourly, 2048)], [86400000, Math.min(daily, 50000)]]) {
        const bucket = Math.floor(now / period);
        requireValid(limit && consume.get(period + ":" + bucket, (bucket+1)*period, limit), 429);
      }
      db.prepare("INSERT INTO feedback(id,digest,created,details) VALUES(?,?,?,?)").run(id, digest, now, JSON.stringify(details));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json", "User-Agent": "CodexFlow-Feedback" };
  /** 只通知单号，失败独立重试。 */
  async function sendNotice(issue) {
    if (!notify) return;
    try {
      const response = await request(notify, { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ issue }) });
      if (response.ok) db.prepare("UPDATE feedback SET notified=1 WHERE issue=?").run(issue);
    } catch { /* 下次维护重试 */ }
  }
  /** 清理过期私有内容，保留去重索引。 */
  function maintain() {
    db.prepare("UPDATE feedback SET details=NULL WHERE created<? AND details IS NOT NULL").run(Date.now() - week);
    db.prepare("DELETE FROM quota WHERE expires<=?").run(Date.now());
    if (notify) for (const row of db.prepare("SELECT issue FROM feedback WHERE issue IS NOT NULL AND notified=0 LIMIT 10").all()) void sendNotice(row.issue);
  }
  maintain();
  const timer = setInterval(maintain, 60000).unref();
  /** 每个请求只允许首次创建，超时后用隐藏标记找回回执。 */
  async function submit({ id, category, text, details, digest }) {
    const row = db.prepare("SELECT * FROM feedback WHERE id=?").get(id);
    const marker = "<!-- codexflow:" + id + " -->";
    let issue;
    if (row) {
      requireValid(row.digest === digest, 409);
      if (row.issue) return { id, issue: row.issue };
      const result = await request(api + "?state=all&per_page=100&sort=created&direction=desc", { headers, signal: AbortSignal.timeout(10000) });
      requireValid(result.ok, 503);
      issue = (await result.json()).find(item => !item.pull_request && item.body?.endsWith(marker))?.number;
    } else {
      reserve(id, digest, details);
      const title = "[" + labels[category] + "] " + text.split(/\r?\n/)[0].slice(0, 100);
      const response = await request(api, { headers, method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ title, body: text + "\n\n" + marker }) });
      if ([400, 401, 403, 404, 422, 429].includes(response.status)) db.prepare("DELETE FROM feedback WHERE id=? AND issue IS NULL").run(id);
      requireValid(response.ok, 503);
      issue = (await response.json()).number;
    }
    requireValid(Number.isSafeInteger(issue) && issue > 0, 503);
    if (db.prepare("UPDATE feedback SET issue=? WHERE id=? AND issue IS NULL").run(issue, id).changes) void sendNotice(issue);
    return { id, issue };
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    try {
      if (req.method === "GET" && /^\/private\/[1-9]\d*$/.test(req.url)) {
        const actual = Buffer.from(req.headers.authorization || "");
        const expected = Buffer.from("Bearer " + admin);
        requireValid(actual.length === expected.length && timingSafeEqual(actual, expected), 403);
        const row = db.prepare("SELECT details FROM feedback WHERE issue=? AND created>?").get(Number(req.url.slice(9)), Date.now() - week);
        requireValid(row?.details, 404);
        return res.end(row.details);
      }
      requireValid(req.method === "POST" && req.url === "/feedback", 404);
      // 仅信任显式配置、负责覆盖来源头的反向代理。
      const peer = req.socket.remoteAddress;
      const ip = trustedProxy && peer === trustedProxy ? req.headers["x-real-ip"] : peer;
      requireValid(typeof ip === "string" && isIP(ip));
      const minute = Math.floor(Date.now() / 60000);
      const key = createHmac("sha256", admin).update(minute + ":" + ip).digest("hex").slice(0, 24);
      requireValid(consume.get(key, (minute+1)*60000, 12), 429);
      const payload = await parse(req);
      res.end(JSON.stringify(await submit(payload)));
    } catch (error) {
      res.statusCode = error.status || 400;
      res.end("{}");
    }
  });
  server.on("close", () => { clearInterval(timer); db.close(); });
  return server;
}
module.exports = { feedbackServer };
if (require.main === module) {
  const env = process.env;
  feedbackServer({ database: env.FEEDBACK_DB, token: env.GITHUB_TOKEN, admin: env.FEEDBACK_ADMIN_TOKEN, notify: env.FEEDBACK_NOTIFY_URL,
    hourly: Number(env.FEEDBACK_HOURLY_BUDGET ?? 120), daily: Number(env.FEEDBACK_DAILY_BUDGET ?? 1000), trustedProxy: env.FEEDBACK_TRUSTED_PROXY })
    .listen(Number(env.PORT || 8787), "127.0.0.1");
}
