import { expect, it, onTestFinished, vi } from "vitest";
import DatabaseSync from "better-sqlite3";
import { generateKeyPairSync, verify } from "node:crypto";
import sharp from "sharp";
import worker, { FeedbackInbox } from "./worker.mjs";

/** 用内存数据库模拟云端同步查询，外部建单全部拦截。 */
function setupInbox() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: {
      exec(query, ...args) {
        if (query.startsWith("CREATE")) return db.exec(query);
        const statement = db.prepare(query);
        if (!statement.reader) return statement.run(...args);
        const rows = statement.all(...args);
        return Object.assign(rows, { one: () => rows[0], toArray: () => rows });
      },
    },
    getAlarm: async () => null, setAlarm: vi.fn(), transactionSync: run => run(),
  };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const env = { GITHUB_APP: JSON.stringify({ app: 123, installation: 456, key }), FEEDBACK_ADMIN_TOKEN: crypto.randomUUID() };
  const inbox = new FeedbackInbox({ storage }, env);
  let number = 0;
  const publish = vi.fn(async () => Response.json({ number: ++number }));
  const tokens = vi.fn(async () => Response.json({ token: "temporary-" + number, permissions: { issues: "write" } }));
  vi.stubGlobal("fetch", (url, options) => url.endsWith("/access_tokens") ? tokens(url, options) : publish(url, options));
  const body = { id: crypto.randomUUID(), category: "bug", text: "test @someone", contact: "private" };
  /** 模拟来自不同出口的转发。 */
  const post = (value, source = "one") => inbox.fetch(new Request("https://example.org/feedback", {
    method: "POST", headers: { "X-Source": source }, body: JSON.stringify(value),
  }));
  onTestFinished(() => { vi.unstubAllGlobals(); db.close(); });
  return { db, inbox, tokens, publish, post, body, publicKey };
}

it("匿名反馈限额跨来源生效，重复提交复用单号，私有字段不公开", async () => {
  const { db, inbox, tokens, publish, post, body, publicKey } = setupInbox();
  tokens.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await post(body)).status).toBe(503);
  expect(publish).not.toHaveBeenCalled();
  expect(await (await post(body)).json()).toEqual({ id: body.id, issue: 1 });
  const [url, options] = tokens.mock.calls[1];
  expect(options.redirect).toBe("manual");
  expect(publish.mock.calls[0][1].redirect).toBe("manual");
  expect(url).toBe("https://api.github.com/app/installations/456/access_tokens");
  expect(JSON.parse(options.body)).toEqual({ repositories: ["CodexFlow"], permissions: { issues: "write" } });
  const [header, payload, signature] = options.headers.Authorization.slice(7).split(".");
  expect(verify("RSA-SHA256", Buffer.from(header + "." + payload), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(payload, "base64url").toString()).iss).toBe(123);
  expect(publish.mock.calls[0][1].headers.Authorization).toBe("Bearer temporary-0");
  expect((await post(body)).status).toBe(200);
  expect((await post({ ...body, text: "changed" })).status).toBe(409);
  expect((await post({ ...body, id: crypto.randomUUID(), text: "TEST  @someone" }, "two")).status).toBe(429);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(tokens).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls[0][1].body).not.toContain(body.contact);
  expect(JSON.parse(publish.mock.calls[0][1].body).title).not.toContain("@");
  expect((await inbox.read("/private/1").json()).contact).toBe(body.contact);
  for (let i = 1; i <= 9; i++) {
    const response = await post({ ...body, id: crypto.randomUUID(), text: String(i) }, i <= 5 ? "one" : "two");
    expect(response.status).toBe(i === 5 || i === 9 ? 429 : 200);
  }
  expect(publish.mock.calls[1][1].headers.Authorization).toBe("Bearer temporary-1");
  db.exec("UPDATE entries SET created=0");
  await inbox.alarm();
  expect(inbox.read("/private/1").status).toBe(404);
});

it.each([403, 429])("授权限流 %i 时等待上游指定的时间，回执和私密附件仍可读", async status => {
  const { db, inbox, tokens, post, body } = setupInbox();
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => vi.useRealTimers());
  const now = Date.UTC(2026, 0, 1);
  vi.setSystemTime(now);
  expect((await post(body)).status).toBe(200);
  const headers = status === 429 ? { "Retry-After": "15" } : {
    "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(now / 1000 + 15),
  };
  tokens.mockResolvedValueOnce(new Response(null, { status, headers }));
  const next = { ...body, id: crypto.randomUUID(), text: "second" };
  expect((await post(next)).status).toBe(503);
  vi.setSystemTime(now + 14999);
  expect((await post(next)).status).toBe(503);
  expect(tokens).toHaveBeenCalledTimes(2);
  expect(db.prepare("SELECT count(*) AS n FROM entries").get().n).toBe(1);
  expect(await (await post(body)).json()).toEqual({ id: body.id, issue: 1 });
  expect((await inbox.read("/private/1").json()).contact).toBe(body.contact);
  vi.setSystemTime(now + 15000);
  expect((await post(next)).status).toBe(200);
  expect(tokens).toHaveBeenCalledTimes(3);
});

it("并发新反馈共用一次授权，单号独立，损坏的截图不入库", async () => {
  const { inbox, tokens, publish, post, body } = setupInbox();
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const broken = Buffer.from(png);
  broken[broken.length - 1] ^= 1;
  expect((await post({ ...body, png: broken.toString("base64") })).status).toBe(400);
  expect(tokens).not.toHaveBeenCalled();
  const first = { ...body, png: png.toString("base64") };
  const second = { ...body, id: crypto.randomUUID(), text: "second" };
  const [a, b] = await Promise.all([post(first), post(second)]);
  const receipt = await a.json();
  expect(receipt.id).toBe(first.id);
  expect((await b.json()).issue).not.toBe(receipt.issue);
  expect(tokens).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(2);
  expect((await inbox.read("/private/" + receipt.issue).json()).png).toBeTruthy();
  expect(await (await post(first)).json()).toEqual(receipt);
  expect(publish).toHaveBeenCalledTimes(2);
});

it("未授权查询和突发流量在接触收件箱前被拒绝", async () => {
  const env = { FEEDBACK_ADMIN_TOKEN: crypto.randomUUID(), GITHUB_APP: "test", BURST: { limit: async () => ({ success: true }) } };
  const request = new Request("https://example.org/private/1", { headers: { "CF-Connecting-IP": "192.0.2.1" } });
  expect((await worker.fetch(request, env)).status).toBe(403);
  env.BURST.limit = async () => ({ success: false });
  expect((await worker.fetch(request, env)).status).toBe(429);
});
