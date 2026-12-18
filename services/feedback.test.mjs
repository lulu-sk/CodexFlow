import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import sharp from "sharp";
import { feedbackServer } from "./feedback.cjs";

it("超时后核对已有单号，通知失败不重建，私有字段仅管理员可读", async () => {
  const admin = randomUUID();
  const notice = "https://example.invalid/notify";
  const issues = [];
  const server = feedbackServer({
    database: ":memory:", admin, token: "test", notify: notice,
    request: async (url, options) => {
      if (url === notice) throw Error("offline");
      if (!options.method) return Response.json(issues);
      issues.push({ ...JSON.parse(options.body), number: 21 });
      throw Error("timeout");
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const endpoint = "http://127.0.0.1:" + server.address().port;
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
    const data = { id: randomUUID(), category: "bug", text: "steps", contact: "private", png: png.toString("base64") };
    /** 模拟客户端重试。 */
    const post = (body) => fetch(endpoint + "/feedback", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await post({ ...data, png: "invalid" })).status).toBe(400);
    expect((await post(data)).ok).toBe(false);
    for (let i = 0; i < 2; i++) expect(await (await post(data)).json()).toEqual({ id: data.id, issue: 21 });
    expect((await post({ ...data, text: "changed" })).status).toBe(409);
    expect(issues).toHaveLength(1);
    expect(JSON.stringify(issues)).not.toContain(data.contact);
    expect(JSON.stringify(issues)).not.toContain(data.png);
    const path = endpoint + "/private/21";
    expect((await fetch(path)).status).toBe(403);
    const privateData = await (await fetch(path, { headers: { authorization: "Bearer " + admin } })).json();
    expect(privateData.contact).toBe(data.contact);
    expect(await sharp(Buffer.from(privateData.png, "base64")).raw().toBuffer()).toEqual(await sharp(png).raw().toBuffer());
  } finally { server.close(); }
});

it("匿名预算限制新建，重试仍能拿到回执，直连伪造代理头无效", async () => {
  const server = feedbackServer({ database: ":memory:", admin: randomUUID(), token: "test", hourly: 1,
    request: async () => Response.json({ number: 1 }) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    /** 重发同一请求，并模拟其他来源。 */
    const post = id => fetch("http://127.0.0.1:" + server.address().port + "/feedback", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Real-IP": "untrusted" },
      body: JSON.stringify({ id, category: "bug", text: "sample", contact: "" }),
    });
    const id = randomUUID();
    expect((await post(id)).status).toBe(200);
    expect((await post(randomUUID())).status).toBe(429);
    expect(await (await post(id)).json()).toEqual({ id, issue: 1 });
  } finally { server.close(); }
});
