// GET: current session user. POST: username + password login.
const { issueToken, readSid, sessionCookie, sameOrigin } = require("../lib/session");
const { callSheet } = require("../lib/sheets");
const { verifyPassword } = require("../lib/passwords");
const { respond, parseJson, clientIp, sheetError, unavailable } = require("../lib/http");

exports.handler = async (event) => {
  try {
    if (event.httpMethod === "GET") {
      const sid = readSid(event);
      if (!sid) return respond(401, { ok: false, code: "unauthorized", error: "உள்நுழையவில்லை. மீண்டும் உள்நுழையவும்." });
      const check = await callSheet({ action: "session_check", sid, permission: "self" });
      if (!check.ok) return sheetError(check);
      return respond(200, { ok: true, user: check.user });
    }

    if (event.httpMethod !== "POST") {
      return respond(405, { ok: false, code: "method", error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
    }
    if (!sameOrigin(event.headers || {})) {
      return respond(403, { ok: false, code: "origin", error: "கோரிக்கை அனுமதிக்கப்படவில்லை." });
    }
    const body = parseJson(event);
    if (!body || typeof body.username !== "string" || typeof body.password !== "string" ||
        !body.username.trim() || body.username.length > 64 || body.password.length > 128) {
      return respond(400, { ok: false, code: "bad_request", error: "பயனர் பெயரையும் கடவுச்சொல்லையும் உள்ளிடவும்." });
    }

    const username = body.username.trim().toLowerCase();
    const begin = await callSheet({ action: "login_begin", username });
    if (!begin.ok) return sheetError(begin);
    if (begin.locked) {
      return respond(429, { ok: false, code: "locked", error: "அதிக தவறான முயற்சிகள். சில நிமிடங்கள் கழித்து முயற்சிக்கவும்." });
    }

    // Verified even for unknown or inactive accounts, so the response time does not reveal which.
    const passwordMatches = verifyPassword(body.password, begin.hash, begin.salt);
    const accepted = Boolean(begin.found && begin.active && passwordMatches);
    const result = await callSheet({ action: "login_result", username, success: accepted, ip: clientIp(event) });
    if (!result.ok) return sheetError(result);
    if (!result.accepted) {
      if (result.locked) {
        return respond(429, { ok: false, code: "locked", error: "அதிக தவறான முயற்சிகள். 15 நிமிடத்திற்குப் பிறகு முயற்சிக்கவும்." });
      }
      return respond(401, { ok: false, code: "invalid", error: "பயனர் பெயர் அல்லது கடவுச்சொல் தவறு." });
    }
    return respond(200, { ok: true, user: result.user }, { "Set-Cookie": sessionCookie(issueToken(result.sid)) });
  } catch (error) {
    return unavailable(error);
  }
};
