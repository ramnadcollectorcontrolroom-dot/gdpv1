const { sessionUser } = require("../lib/session");
const locations = require("../../public/data/locations.json");

const DEPARTMENTS = [
  "வருவாய்த் துறை", "ஊரக வளர்ச்சித் துறை", "நகராட்சி நிர்வாகம்", "காவல் துறை",
  "சுகாதாரத் துறை", "கல்வித் துறை", "சமூக நலத் துறை", "வேளாண்மைத் துறை",
  "மின்சார வாரியம்", "குடிநீர் வடிகால் வாரியம்", "கூட்டுறவுத் துறை", "மற்றவை"
];
const LOCATION_KEYS = ["block", "panchayat", "taluk", "firka", "revenueVillage"];

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(body)
  };
}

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
  if (event.httpMethod !== "POST") return jsonResponse(405, { ok: false, error: "POST கோரிக்கை மட்டும் அனுமதிக்கப்படுகிறது." });
  const staff = sessionUser(event);
  if (!staff) return jsonResponse(401, { ok: false, error: "அமர்வு முடிந்தது அல்லது உள்நுழையவில்லை. மீண்டும் உள்நுழையவும்." });
  if (!process.env.SHEET_URL || !process.env.SHEET_SHARED_SECRET) {
    return jsonResponse(500, { ok: false, error: "Google Sheet சேவை அமைக்கப்படவில்லை. நிர்வாகியைத் தொடர்புகொள்ளவும்." });
  }
  let endpoint;
  try {
    endpoint = new URL(process.env.SHEET_URL);
  } catch {
    return jsonResponse(500, { ok: false, error: "Google Sheet URL சரியாக அமைக்கப்படவில்லை." });
  }
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "script.google.com") {
    return jsonResponse(500, { ok: false, error: "Google Apps Script HTTPS URL பயன்படுத்தப்பட வேண்டும்." });
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "");
  } catch {
    return jsonResponse(400, { ok: false, error: "சரியான கோரிக்கையை அனுப்பவும்." });
  }
  if (!payload || !["count", "submit", "find"].includes(payload.action)) {
    return jsonResponse(400, { ok: false, error: "கோரிக்கை வகை சரியாக இல்லை." });
  }

  // Only whitelisted fields are forwarded. The staff name always comes from the session.
  let upstream;
  if (payload.action === "count") {
    upstream = { action: "count" };
  } else if (payload.action === "find") {
    if (typeof payload.query !== "string" || payload.query.length > 40) {
      return jsonResponse(400, { ok: false, error: "மனு எண் அல்லது தொலைபேசி எண்ணை உள்ளிடவும்." });
    }
    upstream = { action: "find", query: payload.query };
  } else {
    const location = checkLocation(payload.location);
    if (typeof payload.requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(payload.requestId) ||
        !Number.isInteger(payload.dueDays) || payload.dueDays < 1 || payload.dueDays > 365 ||
        typeof payload.name !== "string" || !payload.name.trim() || payload.name.length > 160 ||
        typeof payload.phone !== "string" || !/^\d{10}$/.test(payload.phone) ||
        typeof payload.address !== "string" || !payload.address.trim() || payload.address.length > 1000 ||
        typeof payload.issue !== "string" || !payload.issue.trim() || payload.issue.length > 2000 ||
        !DEPARTMENTS.includes(payload.department) || !location.ok) {
      return jsonResponse(400, { ok: false, error: "மனு விவரங்களைச் சரிபார்த்து மீண்டும் சமர்ப்பிக்கவும்." });
    }
    upstream = {
      action: "submit",
      requestId: payload.requestId,
      dueDays: payload.dueDays,
      name: payload.name,
      phone: payload.phone,
      address: payload.address,
      issue: payload.issue,
      department: payload.department,
      location: location.location,
      staff
    };
  }

  try {
    const response = await fetch(endpoint.toString(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...upstream, sharedSecret: process.env.SHEET_SHARED_SECRET })
    });
    const result = await response.json();
    if (!response.ok || !result || result.ok !== true) {
      return jsonResponse(502, { ok: false, error: result && result.error ? result.error : "Google Sheet-ல் சேமிக்க முடியவில்லை. மீண்டும் முயற்சிக்கவும்." });
    }
    return jsonResponse(200, result);
  } catch {
    return jsonResponse(503, { ok: false, error: "Google Sheet சேவையை அணுக முடியவில்லை. இணையத்தைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்." });
  }
};
