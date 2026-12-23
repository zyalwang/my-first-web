// 「TA 的说明书」（/crush/）的后端：只把内容转交给 Claude，再把回答原样传回。
//
// 在 Netlify 后台设置：
//   TA_ANTHROPIC_KEY       必填。没有它就不工作。请勿写进任何文件
//   TA_DAILY_TOTAL         可选，全站每天次数，默认 300
//   TA_DAILY_PER_PERSON    可选，每人每天次数，默认 60
//   TA_MODEL               可选，默认 claude-sonnet-5-6
//
// 页面上写了隐私承诺，请不要：打印或保存 body、prompt、images；
// 在 crush/index.html 加 GTM、GA 或广告；删掉 _headers 里 /crush/* 那几行。
import { getStore } from "@netlify/blobs";

const say = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const env = (k) => Netlify.env.get(k);
const JPG = "data:image/jpeg;base64,";

// 当天的次数放在同一个文件里，隔天直接覆盖。只有打乱的编号和数字
async function allow(ip, key) {
  const day = new Date().toISOString().slice(0, 10);
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(day + ip + key)));
  const who = [...h.subarray(0, 9)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const store = getStore({ name: "ta-manual", consistency: "strong" });
  for (let i = 0; i < 4; i++) {
    const old = await store.getWithMetadata("today", { type: "json" });
    const u = old?.data?.day === day ? old.data : { day, all: 0, by: {} };
    if (u.all >= +(env("TA_DAILY_TOTAL") || 300) || (u.by[who] || 0) >= +(env("TA_DAILY_PER_PERSON") || 60)) return false;
    u.all++;
    u.by[who] = (u.by[who] || 0) + 1;
    const { modified } = await store.setJSON("today", u, old ? { onlyIfMatch: old.etag } : { onlyIfNew: true });
    if (modified) return true;
  }
  return false;
}

export default async (request, context) => {
  const key = env("TA_ANTHROPIC_KEY");
  if (!key) return say(503);
  if (request.method !== "POST") return say(405);
  if (request.headers.get("Origin") !== new URL(request.url).origin) return say(403);
  if (+(request.headers.get("Content-Length") || 0) > 5e6) return say(413);

  let body;
  try { body = await request.json(); } catch { return say(400); }
  const { prompt, images = [] } = body || {};
  if (typeof prompt !== "string" || !prompt || !Array.isArray(images)) return say(400);
  if (prompt.length > 100000 || images.length > 4) return say(413);
  if (!images.every((u) => typeof u === "string" && u.startsWith(JPG) && u.length < 2e6)) return say(400);

  try { if (!(await allow(context.ip || "none", key))) return say(429); }
  catch { return say(503); } // 数不了次数就不放行，避免费用失控

  const up = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: env("TA_MODEL") || "claude-sonnet-5-6",
      max_tokens: 16000,
      stream: true,
      messages: [{ role: "user", content: [
        ...images.map((u) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: u.slice(JPG.length) } })),
        { type: "text", text: prompt },
      ] }],
    }),
  });
  if (!up.ok) {
    console.log("anthropic status", up.status); // 只记状态码
    return say(up.status === 429 || up.status === 529 ? 429 : up.status === 401 || up.status === 403 ? 503 : 502);
  }
  return new Response(up.body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" } });
};

export const config = {
  path: "/api/ta-ask",
  rateLimit: { windowLimit: 40, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
