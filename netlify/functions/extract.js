const { readSid } = require("../lib/session");
const { callSheet, SheetUnavailable } = require("../lib/sheets");

const DEPARTMENTS = [
  "வருவாய்த் துறை", "ஊரக வளர்ச்சித் துறை", "நகராட்சி நிர்வாகம்", "காவல் துறை",
  "சுகாதாரத் துறை", "கல்வித் துறை", "சமூக நலத் துறை", "வேளாண்மைத் துறை",
  "மின்சார வாரியம்", "குடிநீர் வடிகால் வாரியம்", "கூட்டுறவுத் துறை", "மற்றவை"
];

// Limits. Netlify stops a synchronous function after 60 seconds, so the whole call,
// including retries, must finish inside TOTAL_BUDGET_MS.
const TOTAL_BUDGET_MS = 45_000;
const MIN_ATTEMPT_MS = 8_000;          // do not start an attempt with less time than this
const MAX_ATTEMPTS = 3;                // first try + 2 retries for busy/overloaded replies
const MAX_NETWORK_RETRIES = 1;         // a dropped connection is retried once
const RETRY_STATUS = [429, 500, 502, 503, 529];
const MAX_RETRY_WAIT_MS = 10_000;
const MAX_IMAGE_CHARS = 5_000_000;     // base64 characters (about 3.75 MB of image)
const MAX_OUTPUT_TOKENS = 1200;        // Tamil text needs far more than the old 400-token limit

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(body)
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildPrompt() {
  return `தமிழ் கையெழுத்து மனுவைப் படித்து, இந்த keys கொண்ட JSON மட்டும் திருப்பவும்: {"பெயர்":"","தொலைபேசி_எண்":"","முகவரி":"","கோரிக்கை_சுருக்கம்":"","துறை":""}. படிக்க முடியாத விவரங்கள் வெறுமையாக இருக்கட்டும்; தொலைபேசி இலக்கங்கள் மட்டும். துறை இவற்றில் ஒன்றாக மட்டும் இருக்க வேண்டும்: ${DEPARTMENTS.join(", ")}. தெரியாவிட்டால் "மற்றவை". விளக்கம் வேண்டாம்.`;
}

function buildRequest(provider, model, apiKey, payload) {
  const prompt = buildPrompt();
  if (provider === "claude") {
    return {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: payload.mimeType, data: payload.data } },
            { type: "text", text: prompt }
          ]
        }]
      })
    };
  }
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{
        parts: [
          { inline_data: { mime_type: payload.mimeType, data: payload.data } },
          { text: prompt }
        ]
      }],
      generationConfig: {
        responseMimeType: "application/json",
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        temperature: 0,
        thinkingConfig: { thinkingLevel: "MINIMAL" }
      }
    })
  };
}

// One HTTP attempt. The abort timer covers the body read too.
async function attempt(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal: controller.signal
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, retryAfter: response.headers.get("retry-after"), json, text };
  } finally {
    clearTimeout(timer);
  }
}

// Retries busy/overloaded replies with a short wait, and dropped connections once, inside the budget.
async function callWithRetry(request, deadline) {
  let networkRetries = 0;
  for (let attemptNo = 1; ; attemptNo += 1) {
    const left = deadline - Date.now();
    if (left < MIN_ATTEMPT_MS) {
      const error = new Error("time budget exhausted");
      error.name = "AbortError";
      throw error;
    }
    let result;
    try {
      result = await attempt(request, left);
    } catch (error) {
      if (error.name === "AbortError") throw error;
      if (networkRetries >= MAX_NETWORK_RETRIES || deadline - Date.now() < MIN_ATTEMPT_MS + 2000) throw error;
      networkRetries += 1;
      await sleep(2000);
      continue;
    }
    if (!RETRY_STATUS.includes(result.status) || attemptNo >= MAX_ATTEMPTS) return result;
    const hinted = Number(result.retryAfter);
    const waitMs = Math.min(Number.isFinite(hinted) && hinted > 0 ? hinted * 1000 : attemptNo * 2000, MAX_RETRY_WAIT_MS);
    if (deadline - Date.now() < waitMs + MIN_ATTEMPT_MS) return result;
    await sleep(waitMs);
  }
}

function extractText(provider, json) {
  if (!json) return { text: "", truncated: false };
  if (provider === "gemini") {
    const candidate = Array.isArray(json.candidates) ? json.candidates[0] : null;
    const parts = candidate && candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    return {
      text: parts.filter((part) => typeof part.text === "string").map((part) => part.text).join("").trim(),
      truncated: Boolean(candidate && candidate.finishReason === "MAX_TOKENS")
    };
  }
  const content = Array.isArray(json.content) ? json.content : [];
  return {
    text: content.filter((part) => part && part.type === "text" && typeof part.text === "string").map((part) => part.text).join("").trim(),
    truncated: json.stop_reason === "max_tokens"
  };
}

async function handleExtract(event, deadline) {
  if (event.httpMethod !== "POST") return jsonResponse(405, { ok: false, error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
  // OCR needs petition.ocr. Apps Script checks the session, its revocation and the role.
  const sid = readSid(event);
  if (!sid) return jsonResponse(401, { ok: false, code: "unauthorized", error: "அமர்வு முடிந்தது அல்லது உள்நுழையவில்லை. மீண்டும் உள்நுழையவும்." });
  let check;
  try {
    check = await callSheet({ action: "session_check", sid, permission: "petition.ocr" });
  } catch (error) {
    if (error instanceof SheetUnavailable) return jsonResponse(503, { ok: false, error: error.message });
    throw error;
  }
  if (!check.ok) {
    const status = check.status === 403 ? 403 : 401;
    return jsonResponse(status, { ok: false, code: check.code || "unauthorized", error: check.error || "அமர்வு முடிந்தது. மீண்டும் உள்நுழையவும்." });
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "");
  } catch {
    return jsonResponse(400, { ok: false, error: "சரியான கோரிக்கையை அனுப்பவும்." });
  }
  if (!payload || typeof payload.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.data) ||
      typeof payload.mimeType !== "string" || !["image/jpeg", "image/png", "image/webp"].includes(payload.mimeType)) {
    return jsonResponse(400, { ok: false, error: "செல்லுபடியாகும் மனு படத்தைத் தேர்வு செய்யவும்." });
  }
  if (payload.data.length > MAX_IMAGE_CHARS) {
    return jsonResponse(413, { ok: false, error: "படம் மிகப் பெரியதாக உள்ளது. தெளிவான சிறிய படத்தைத் தேர்வு செய்யவும்." });
  }
  const provider = process.env.AI_PROVIDER || "claude";
  if (!["claude", "gemini"].includes(provider)) {
    return jsonResponse(500, { ok: false, error: "AI சேவை அமைக்கப்படவில்லை. நிர்வாகியைத் தொடர்புகொள்ளவும்." });
  }
  const apiKey = provider === "claude" ? process.env.ANTHROPIC_API_KEY : process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return jsonResponse(500, { ok: false, error: "AI சேவை அமைக்கப்படவில்லை. நிர்வாகியைத் தொடர்புகொள்ளவும்." });
  }
  const model = provider === "claude"
    ? process.env.CLAUDE_MODEL || "claude-haiku-5-5"
    : process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

  let result;
  try {
    result = await callWithRetry(buildRequest(provider, model, apiKey, payload), deadline);
  } catch (error) {
    if (error && error.name === "AbortError") {
      return jsonResponse(504, { ok: false, error: "மனுவைப் படிக்க அதிக நேரம் ஆனது. சிறிய படத்துடன் மீண்டும் முயற்சிக்கவும்." });
    }
    console.error("AI network error", provider, error && error.message);
    return jsonResponse(502, { ok: false, error: "மனுவைப் படிக்க முடியவில்லை. படத்தை மீண்டும் எடுத்து முயற்சிக்கவும்." });
  }

  if (result.status < 200 || result.status >= 300) {
    console.error("AI error", provider, result.status, (result.text || "").slice(0, 300));
    if (result.status === 429) {
      return jsonResponse(429, { ok: false, error: "AI சேவை கோரிக்கை வரம்பை எட்டியுள்ளது. சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்." });
    }
    if (result.status === 400 || result.status === 413) {
      return jsonResponse(400, { ok: false, error: "AI சேவைக்கு அனுப்பிய படம் ஏற்கப்படவில்லை. படத்தைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்." });
    }
    if (result.status === 401 || result.status === 403) {
      return jsonResponse(502, { ok: false, error: "AI சேவை அமைப்பில் சிக்கல். நிர்வாகியைத் தொடர்புகொள்ளவும்." });
    }
    const status = result.status >= 500 || result.status === 429 ? 503 : 502;
    return jsonResponse(status, { ok: false, error: "மனுவைப் படிக்கும் AI சேவையில் சிக்கல். சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்." });
  }

  const { text, truncated } = extractText(provider, result.json);
  if (truncated) {
    return jsonResponse(422, { ok: false, error: "மனு மிக நீளமாக உள்ளது; விவரங்கள் முழுமையாகப் படிக்க முடியவில்லை. கைமுறையாக உள்ளிடவும்." });
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  } catch {
    return jsonResponse(502, { ok: false, error: "மனுவைப் படிக்க முடியவில்லை. படத்தை மீண்டும் எடுத்து முயற்சிக்கவும்." });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return jsonResponse(502, { ok: false, error: "மனுவைப் படிக்க முடியவில்லை. படத்தை மீண்டும் எடுத்து முயற்சிக்கவும்." });
  }
  const details = {
    name: typeof parsed["பெயர்"] === "string" ? parsed["பெயர்"].trim().slice(0, 160) : "",
    phone: typeof parsed["தொலைபேசி_எண்"] === "string" ? parsed["தொலைபேசி_எண்"].trim().slice(0, 30) : "",
    address: typeof parsed["முகவரி"] === "string" ? parsed["முகவரி"].trim().slice(0, 1000) : "",
    issue: typeof parsed["கோரிக்கை_சுருக்கம்"] === "string" ? parsed["கோரிக்கை_சுருக்கம்"].trim().slice(0, 2000) : "",
    department: DEPARTMENTS.includes(parsed["துறை"]) ? parsed["துறை"] : "மற்றவை"
  };
  return jsonResponse(200, { ok: true, details });
}

exports.handler = async (event) => {
  const startedAt = Date.now();
  try {
    return await handleExtract(event, startedAt + TOTAL_BUDGET_MS);
  } finally {
    console.log(`extract function duration: ${Date.now() - startedAt}ms`);
  }
};
