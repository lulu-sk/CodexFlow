const { Buffer } = require("node:buffer");
const api = "https://api.github.com/repos/lulu-sk/CodexFlow/issues";
const labels = { bug: "问题", idea: "建议", other: "反馈" };
const week = 7 * 86400000;

/** 拒绝格式错误的请求，不把服务端错误和私有字段返回给客户端。 */
function requireValid(condition, status = 400) {
  if (!condition) throw Object.assign(new Error("request"), { status });
}

/** 两种部署共用字段白名单、截图大小和尺寸上限。 */
function parseFields(body) {
  const { id, category, text, contact, diagnostics, png } = JSON.parse(body.toString());
  requireValid(typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id));
  requireValid(typeof category === "string" && Object.hasOwn(labels, category));
  requireValid(typeof text === "string" && text.trim() && text.length <= 4000);
  requireValid(typeof contact === "string" && contact.length <= 200);
  const details = { contact };
  if (diagnostics !== undefined) {
    const { version, system } = diagnostics;
    requireValid(category === "bug" && [version, system].every(v => typeof v === "string" && v.length <= 100));
    details.diagnostics = { version, system };
  }
  if (png !== undefined) {
    requireValid(typeof png === "string");
    const data = Buffer.from(png, "base64");
    requireValid(data.length <= 5 * 1024 ** 2 && data.toString("hex", 0, 8) === "89504e470d0a1a0a");
    requireValid(data.length >= 45 && data.readUInt32BE(8) === 13 && data.toString("hex", 12, 16) === "49484452");
    const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
    requireValid(width && height && Math.max(width, height) <= 16384 && width * height <= 32000000);
    return { id, category, text, details, data };
  }
  return { id, category, text, details };
}

module.exports = { api, labels, week, requireValid, parseFields };
