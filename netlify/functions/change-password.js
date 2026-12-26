// POST: the signed-in staff member changes their own password (also used when a password reset is pending).
const { readSid, sameOrigin } = require("../lib/session");
const { callSheet } = require("../lib/sheets");
const { hashPassword, verifyPassword, passwordProblem } = require("../lib/passwords");
const { respond, parseJson, clientIp, sheetError, unavailable } = require("../lib/http");

exports.handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return respond(405, { ok: false, code: "method", error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
    if (!sameOrigin(event.headers || {})) return respond(403, { ok: false, code: "origin", error: "கோரிக்கை அனுமதிக்கப்படவில்லை." });
    const sid = readSid(event);
    if (!sid) return respond(401, { ok: false, code: "unauthorized", error: "அமர்வு முடிந்தது. மீண்டும் உள்நுழையவும்." });
    const body = parseJson(event);
    if (!body || typeof body.currentPassword !== "string" || typeof body.newPassword !== "string") {
      return respond(400, { ok: false, code: "bad_request", error: "தற்போதைய மற்றும் புதிய கடவுச்சொல்லை உள்ளிடவும்." });
    }

    const check = await callSheet({ action: "session_check", sid, permission: "self" });
    if (!check.ok) return sheetError(check);
    const username = check.user.username;

    const problem = passwordProblem(body.newPassword, username);
    if (problem) return respond(400, { ok: false, code: "weak_password", error: problem });

    // The current password is verified against the stored hash; wrong guesses count toward the lock.
    const begin = await callSheet({ action: "login_begin", username });
    if (!begin.ok) return sheetError(begin);
    if (!verifyPassword(body.currentPassword, begin.hash, begin.salt)) {
      const result = await callSheet({ action: "login_result", username, success: false, ip: clientIp(event) });
      if (result.locked) return respond(429, { ok: false, code: "locked", error: "அதிக தவறான முயற்சிகள். சில நிமிடங்கள் கழித்து முயற்சிக்கவும்." });
      return respond(401, { ok: false, code: "invalid", error: "தற்போதைய கடவுச்சொல் தவறு." });
    }

    const next = hashPassword(body.newPassword);
    const saved = await callSheet({ action: "change_password", sid, newHash: next.passwordHash, newSalt: next.salt });
    if (!saved.ok) return sheetError(saved);
    return respond(200, { ok: true });
  } catch (error) {
    return unavailable(error);
  }
};
