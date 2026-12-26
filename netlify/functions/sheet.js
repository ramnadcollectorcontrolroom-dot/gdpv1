const { readSid, sameOrigin } = require("../lib/session");
const { callSheet } = require("../lib/sheets");
const { respond, parseJson, sheetError, unavailable } = require("../lib/http");
const locations = require("../../public/data/locations.json");

const DEPARTMENTS = [
  "வருவாய்த் துறை", "ஊரக வளர்ச்சித் துறை", "நகராட்சி நிர்வாகம்", "காவல் துறை",
  "சுகாதாரத் துறை", "கல்வித் துறை", "சமூக நலத் துறை", "வேளாண்மைத் துறை",
  "மின்சார வாரியம்", "குடிநீர் வடிகால் வாரியம்", "கூட்டுறவுத் துறை", "மற்றவை"
];
const LOCATION_KEYS = ["block", "panchayat", "taluk", "firka", "revenueVillage"];

// Location choices are optional. A block needs a panchayat, and a taluk needs a firka and a
// revenue village; each choice must exist in the published list.
function checkLocation(input) {
  const location = Object.fromEntries(LOCATION_KEYS.map((key) => [key, ""]));
  if (input === undefined || input === null) return { ok: true, location };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false };
  for (const key of LOCATION_KEYS) {
    const value = input[key];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string" || value.length > 120) return { ok: false };
    location[key] = value.trim();
  }
  if (location.block || location.panchayat) {
    const block = locations.blocks.find((item) => item.name === location.block);
    if (!block || !block.panchayats.includes(location.panchayat)) return { ok: false };
  }
  if (location.taluk || location.firka || location.revenueVillage) {
    const taluk = locations.taluks.find((item) => item.name === location.taluk);
    const firka = taluk ? taluk.firkas.find((item) => item.name === location.firka) : null;
    if (!firka || !firka.villages.includes(location.revenueVillage)) return { ok: false };
  }
  return { ok: true, location };
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return respond(405, { ok: false, code: "method", error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
    if (!sameOrigin(event.headers || {})) return respond(403, { ok: false, code: "origin", error: "கோரிக்கை அனுமதிக்கப்படவில்லை." });
    const sid = readSid(event);
    if (!sid) return respond(401, { ok: false, code: "unauthorized", error: "அமர்வு முடிந்தது அல்லது உள்நுழையவில்லை. மீண்டும் உள்நுழையவும்." });

    const payload = parseJson(event);
    if (!payload || !["count", "submit", "find"].includes(payload.action)) {
      return respond(400, { ok: false, code: "bad_request", error: "கோரிக்கை வகை சரியாக இல்லை." });
    }

    // Only whitelisted fields are forwarded. Who is acting is decided by Apps Script from the session.
    let upstream;
    if (payload.action === "count") {
      upstream = { action: "count", sid };
    } else if (payload.action === "find") {
      if (typeof payload.query !== "string" || payload.query.length > 40) {
        return respond(400, { ok: false, code: "bad_request", error: "மனு எண் அல்லது தொலைபேசி எண்ணை உள்ளிடவும்." });
      }
      upstream = { action: "find", sid, query: payload.query };
    } else {
      const location = checkLocation(payload.location);
      if (typeof payload.requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(payload.requestId) ||
          !Number.isInteger(payload.dueDays) || payload.dueDays < 1 || payload.dueDays > 365 ||
          typeof payload.name !== "string" || !payload.name.trim() || payload.name.length > 160 ||
          typeof payload.phone !== "string" || !/^\d{10}$/.test(payload.phone) ||
          typeof payload.address !== "string" || !payload.address.trim() || payload.address.length > 1000 ||
          typeof payload.issue !== "string" || !payload.issue.trim() || payload.issue.length > 2000 ||
          !DEPARTMENTS.includes(payload.department) || !location.ok) {
        return respond(400, { ok: false, code: "bad_request", error: "மனு விவரங்களைச் சரிபார்த்து மீண்டும் சமர்ப்பிக்கவும்." });
      }
      upstream = {
        action: "submit",
        sid,
        requestId: payload.requestId,
        dueDays: payload.dueDays,
        name: payload.name,
        phone: payload.phone,
        address: payload.address,
        issue: payload.issue,
        department: payload.department,
        location: location.location
      };
    }

    const result = await callSheet(upstream);
    if (!result.ok) return sheetError(result);
    return respond(200, result);
  } catch (error) {
    return unavailable(error);
  }
};
