// Staff management. Every action is re-checked by Apps Script against the signed-in user's role.
// bootstrap: creates the first Super Admin; needs the SHEET_SHARED_SECRET in x-setup-secret and
// works only while no Super Admin exists.
const crypto = require("crypto");
const { readSid, sameOrigin } = require("../lib/session");
const { callSheet } = require("../lib/sheets");
const { hashPassword, passwordProblem, temporaryPassword } = require("../lib/passwords");
const { respond, parseJson, sheetError, unavailable } = require("../lib/http");

const ROLES = ["Super Admin", "Admin", "Department Officer", "Petition Operator", "Read Only User"];

function secretMatches(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected) return false;
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function staffFields(body) {
  return {
    name: typeof body.name === "string" ? body.name.trim() : "",
    username: typeof body.username === "string" ? body.username.trim().toLowerCase() : "",
    department: typeof body.department === "string" ? body.department : "",
    role: typeof body.role === "string" ? body.role : "",
    status: body.status === "Inactive" ? "Inactive" : "Active"
  };
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return respond(405, { ok: false, code: "method", error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
    if (!sameOrigin(event.headers || {})) return respond(403, { ok: false, code: "origin", error: "கோரிக்கை அனுமதிக்கப்படவில்லை." });
    const body = parseJson(event);
    if (!body || typeof body.action !== "string") return respond(400, { ok: false, code: "bad_request", error: "கோரிக்கை சரியாக இல்லை." });

    if (body.action === "bootstrap") {
      const headers = event.headers || {};
      if (!secretMatches(headers["x-setup-secret"], process.env.SHEET_SHARED_SECRET)) {
        return respond(403, { ok: false, code: "forbidden", error: "அமைப்பு அனுமதி இல்லை." });
      }
      const fields = staffFields(body);
      const problem = passwordProblem(body.password, fields.username);
      if (problem) return respond(400, { ok: false, code: "weak_password", error: problem });
      const hashed = hashPassword(body.password);
      const result = await callSheet({
        action: "staff_upsert",
        staff: { ...fields, role: "Super Admin", status: "Active", passwordHash: hashed.passwordHash, salt: hashed.salt, mustChange: false }
      });
      if (!result.ok) return sheetError(result);
      return respond(200, { ok: true, staffId: result.staffId });
    }

    const sid = readSid(event);
    if (!sid) return respond(401, { ok: false, code: "unauthorized", error: "அமர்வு முடிந்தது. மீண்டும் உள்நுழையவும்." });

    if (body.action === "list") {
      const result = await callSheet({ action: "staff_list", sid });
      if (!result.ok) return sheetError(result);
      return respond(200, { ok: true, staff: result.staff });
    }

    if (body.action === "activity") {
      const limit = Number(body.limit) || 100;
      const result = await callSheet({ action: "staff_activity", sid, limit });
      if (!result.ok) return sheetError(result);
      return respond(200, { ok: true, events: result.events });
    }

    if (body.action === "create" || body.action === "update") {
      const fields = staffFields(body);
      if (body.action === "update" && typeof body.staffId !== "string") {
        return respond(400, { ok: false, code: "bad_request", error: "பணியாளரைத் தேர்வு செய்யவும்." });
      }
      if (ROLES.indexOf(fields.role) === -1) return respond(400, { ok: false, code: "bad_request", error: "பங்கைத் தேர்வு செய்யவும்." });

      if (body.action === "update") {
        const result = await callSheet({ action: "staff_upsert", sid, staff: { ...fields, staffId: body.staffId } });
        if (!result.ok) return sheetError(result);
        return respond(200, { ok: true });
      }

      // Create: the administrator may set a password; otherwise a temporary one is generated and shown once.
      const generated = typeof body.password !== "string" || body.password === "";
      const password = generated ? temporaryPassword() : body.password;
      const problem = generated ? "" : passwordProblem(password, fields.username);
      if (problem) return respond(400, { ok: false, code: "weak_password", error: problem });
      const hashed = hashPassword(password);
      const result = await callSheet({
        action: "staff_upsert",
        sid,
        staff: { ...fields, passwordHash: hashed.passwordHash, salt: hashed.salt, mustChange: true }
      });
      if (!result.ok) return sheetError(result);
      return respond(200, { ok: true, staffId: result.staffId, temporaryPassword: generated ? password : undefined });
    }

    if (body.action === "reset_password") {
      if (typeof body.staffId !== "string") return respond(400, { ok: false, code: "bad_request", error: "பணியாளரைத் தேர்வு செய்யவும்." });
      const password = temporaryPassword();
      const hashed = hashPassword(password);
      const result = await callSheet({ action: "staff_reset_password", sid, staffId: body.staffId, passwordHash: hashed.passwordHash, salt: hashed.salt });
      if (!result.ok) return sheetError(result);
      return respond(200, { ok: true, temporaryPassword: password });
    }

    return respond(400, { ok: false, code: "bad_request", error: "கோரிக்கை வகை சரியாக இல்லை." });
  } catch (error) {
    return unavailable(error);
  }
};
