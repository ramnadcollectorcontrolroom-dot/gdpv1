const DEPARTMENTS = [
  "வருவாய்த் துறை", "ஊரக வளர்ச்சித் துறை", "நகராட்சி நிர்வாகம்", "காவல் துறை",
  "சுகாதாரத் துறை", "கல்வித் துறை", "சமூக நலத் துறை", "வேளாண்மைத் துறை",
  "மின்சார வாரியம்", "குடிநீர் வடிகால் வாரியம்", "கூட்டுறவுத் துறை", "மற்றவை"
];

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(body)
  };
}

function isAuthorized(event) {
  const expectedPin = process.env.STAFF_PIN;
  const providedPin = event.headers && (event.headers["x-staff-pin"] || event.headers["X-Staff-Pin"]);
  if (!expectedPin || !/^\d{4}$/.test(expectedPin) || typeof providedPin !== "string" || !/^\d{4}$/.test(providedPin)) return false;
  const crypto = require("crypto");
  return crypto.timingSafeEqual(Buffer.from(providedPin), Buffer.from(expectedPin));
}

async function handleExtract(event) {
  if (event.httpMethod !== "POST") return jsonResponse(405, { ok: false, error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
  if (!isAuthorized(event)) return jsonResponse(401, { ok: false, error: "அங்கீகரிக்கப்பட்ட ஊழியர் PIN தேவை." });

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
  if (payload.data.length > 5_000_000) {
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
  const prompt = `தமிழ் கையெழுத்து மனுவைப் படித்து, இந்த keys கொண்ட JSON மட்டும் திருப்பவும்: {"பெயர்":"","தொலைபேசி_எண்":"","முகவரி":"","கோரிக்கை_சுருக்கம்":"","துறை":""}. படிக்க முடியாத விவரங்கள் வெறுமையாக இருக்கட்டும்; தொலைபேசி இலக்கங்கள் மட்டும். துறை இவற்றில் ஒன்றாக மட்டும் இருக்க வேண்டும்: ${DEPARTMENTS.join(", ")}. தெரியாவிட்டால் "மற்றவை". விளக்கம் வேண்டாம்.`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    let response;
    try {
      const model = provider === "claude"
        ? process.env.CLAUDE_MODEL || "claude-haiku-5-5"
        : process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
      const url = provider === "claude"
        ? "https://api.anthropic.com/v1/messages"
        : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const requestBody = provider === "claude"
        ? JSON.stringify({
            model,
            max_tokens: 400,
            messages: [{
              role: "user",
              content: [
                { type: "image", source: { type: "base64", media_type: payload.mimeType, data: payload.data } },
                { type: "text", text: prompt }
              ]
            }]
          })
        : JSON.stringify({
            contents: [{
              parts: [
                { inline_data: { mime_type: payload.mimeType, data: payload.data } },
                { text: prompt }
              ]
            }],
            generationConfig: {
              responseMimeType: "application/json",
              maxOutputTokens: 400,
              temperature: 0,
              thinkingConfig: { thinkingLevel: "MINIMAL" }
            }
          });
      let retries = 0;
      while (true) {
        response = await fetch(url, {
          method: "POST",
          headers: provider === "claude"
            ? {
                "Content-Type": "application/json",
                "x-api-key": apiKey,
                "anthropic-version": "2023-06-01"
              }
            : {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey
              },
          body: requestBody,
          signal: controller.signal
        });
        if (![429, 503, 529].includes(response.status) || retries >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, (retries + 1) * 1000));
        retries += 1;
      }
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const errorText = await response.text();
      console.error("AI error", provider, response.status, errorText.slice(0, 500));
      if (response.status === 429) {
        return jsonResponse(429, { ok: false, error: "AI சேவை கோரிக்கை வரம்பை எட்டியுள்ளது. சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்." });
      }
      if (response.status === 400) {
        return jsonResponse(400, { ok: false, error: "AI சேவைக்கு அனுப்பிய கோரிக்கை தவறானது. படத்தைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்." });
      }
      const status = response.status >= 500 ? 503 : 502;
      return jsonResponse(status, { ok: false, error: "மனுவைப் படிக்கும் AI சேவையில் சிக்கல். சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்." });
    }
    const result = await response.json();
    const text = provider === "gemini"
      ? Array.isArray(result.candidates) && result.candidates[0] && Array.isArray(result.candidates[0].content?.parts)
        ? result.candidates[0].content.parts
            .filter((part) => typeof part.text === "string")
            .map((part) => part.text)
            .join("")
            .trim()
        : ""
      : Array.isArray(result.content)
        ? result.content
            .filter((part) => part && part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("")
            .trim()
        : "";
    const jsonText = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid extraction result");
    const details = {
      name: typeof parsed["பெயர்"] === "string" ? parsed["பெயர்"].trim().slice(0, 160) : "",
      phone: typeof parsed["தொலைபேசி_எண்"] === "string" ? parsed["தொலைபேசி_எண்"].trim().slice(0, 30) : "",
      address: typeof parsed["முகவரி"] === "string" ? parsed["முகவரி"].trim().slice(0, 1000) : "",
      issue: typeof parsed["கோரிக்கை_சுருக்கம்"] === "string" ? parsed["கோரிக்கை_சுருக்கம்"].trim().slice(0, 2000) : "",
      department: DEPARTMENTS.includes(parsed["துறை"]) ? parsed["துறை"] : "மற்றவை"
    };
    return jsonResponse(200, { ok: true, details });
  } catch (error) {
    if (error && error.name === "AbortError") {
      return jsonResponse(504, { ok: false, error: "மனுவைப் படிக்க அதிக நேரம் ஆனது. சிறிய படத்துடன் மீண்டும் முயற்சிக்கவும்." });
    }
    return jsonResponse(502, { ok: false, error: "மனுவைப் படிக்க முடியவில்லை. படத்தை மீண்டும் எடுத்து முயற்சிக்கவும்." });
  }
}

exports.handler = async (event) => {
  const startedAt = Date.now();
  try {
    return await handleExtract(event);
  } finally {
    console.log(`extract function duration: ${Date.now() - startedAt}ms`);
  }
};
