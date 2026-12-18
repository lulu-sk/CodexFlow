import { Buffer } from "node:buffer";

/** 只用应用私钥签名，私钥不会随请求发往 GitHub。 */
export async function appJwt({ app, key }) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iss: app, iat: now - 60, exp: now + 540 })).toString("base64url");
  const input = header + "." + payload;
  const signingKey = await crypto.subtle.importKey("pkcs8", Buffer.from(key, "base64"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, Buffer.from(input));
  return input + "." + Buffer.from(signature).toString("base64url");
}

/** 仅在通过限额检查后按需签发，限定为本仓库的议题权限。 */
export async function issueToken(config) {
  const result = await fetch("https://api.github.com/app/installations/" + config.installation + "/access_tokens", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(7000),
    headers: { Authorization: "Bearer " + await appJwt(config), "User-Agent": "CodexFlow-Feedback", "Content-Type": "application/json" },
    body: JSON.stringify({ repositories: ["CodexFlow"], permissions: { issues: "write" } }),
  });
  if (!result.ok) {
    const error = Error("GitHub App");
    if (result.status === 403 || result.status === 429) {
      const seconds = Number(result.headers.get("Retry-After"));
      if (Number.isSafeInteger(seconds) && seconds > 0) error.retryAt = Date.now() + seconds * 1000;
      else if (result.headers.get("X-RateLimit-Remaining") === "0") {
        const reset = Number(result.headers.get("X-RateLimit-Reset"));
        if (Number.isSafeInteger(reset)) error.retryAt = reset * 1000;
      }
    }
    throw error;
  }
  const { token, permissions } = await result.json();
  if (!token || permissions?.issues !== "write") throw Error("GitHub permissions");
  return token;
}
