// POST: ends the session on the server and clears the cookie.
const { readSid, clearedCookie, sameOrigin } = require("../lib/session");
const { callSheet } = require("../lib/sheets");
const { respond, unavailable } = require("../lib/http");

exports.handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return respond(405, { ok: false, code: "method", error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
    if (!sameOrigin(event.headers || {})) return respond(403, { ok: false, code: "origin", error: "கோரிக்கை அனுமதிக்கப்படவில்லை." });
    const sid = readSid(event);
    if (sid) await callSheet({ action: "session_revoke", sid });
    // The cookie is cleared even if the sheet is unreachable; the session then expires on its own.
    return respond(200, { ok: true }, { "Set-Cookie": clearedCookie() });
  } catch (error) {
    return respond(200, { ok: true }, { "Set-Cookie": clearedCookie() });
  }
};
