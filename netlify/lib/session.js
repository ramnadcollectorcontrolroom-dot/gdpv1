// Per-user staff sessions shared by the Netlify functions.
//
// Configuration (Netlify environment variables):
//   STAFF_USERS     JSON object mapping staff name -> 4-digit PIN, e.g. {"Ravi":"1234","Meena":"5678"}
//   STAFF_PIN       (legacy) single shared 4-digit PIN; used only when STAFF_USERS is not set
//   SESSION_SECRET  random string of at least 32 characters, used to sign session tokens
//
// A session token is "<payload>.<signature>", where payload is base64url JSON {u, exp} and
// signature is HMAC-SHA256 of the payload. Tokens expire after SESSION_HOURS and stop working as
// soon as the user is removed from STAFF_USERS.

const crypto = require("crypto");

const SESSION_HOURS = 8;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const MAX_TRACKED_NAMES = 5000;
const NAME_PATTERN = /^[\p{L}\p{N} ._-]{1,40}$/u;

// Best-effort, per function instance. Serverless instances do not share memory, so this slows
// down guessing but does not replace a real rate limit at the platform level.
const failedLogins = new Map();

function loadStaff() {
  const raw = process.env.STAFF_USERS;
  if (raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { error: "STAFF_USERS சரியான JSON வடிவில் இல்லை." };
    }
    const users = {};
    for (const [name, pin] of Object.entries(parsed || {})) {
      if (NAME_PATTERN.test(name) && typeof pin === "string" && /^\d{4}$/.test(pin)) users[name] = pin;
    }
    return { users };
  }
  const legacyPin = process.env.STAFF_PIN;
  if (legacyPin && /^\d{4}$/.test(legacyPin)) return { users: { staff: legacyPin } };
  return { users: {} };
}

function signingSecret() {
  const secret = process.env.SESSION_SECRET;
  return secret && secret.length >= 32 ? secret : null;
}

function sign(payload) {
  return crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function issueToken(username) {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + SESSION_HOURS * 3600 * 1000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

// Returns the staff name for a valid, unexpired token of a user who still exists; otherwise null.
function verifyToken(token) {
  if (typeof token !== "string" || token.length > 600 || !signingSecret()) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!safeEqual(parts[1], sign(parts[0]))) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data.u !== "string" || typeof data.exp !== "number" || Date.now() > data.exp) return null;
  const { users } = loadStaff();
  return Object.prototype.hasOwnProperty.call(users, data.u) ? data.u : null;
}

// Reads the session token from a request's headers.
function sessionUser(event) {
  const headers = event.headers || {};
  const token = headers["x-staff-session"] || headers["X-Staff-Session"];
  return verifyToken(token);
}

// Checks a username + PIN. Returns { status, body } ready for the HTTP response.
function login(usernameInput, pin) {
  if (!signingSecret()) {
    return { status: 500, error: "SESSION_SECRET அமைக்கப்படவில்லை. நிர்வாகியைத் தொடர்புகொள்ளவும்." };
  }
  const { users, error } = loadStaff();
  if (error) return { status: 500, error };
  const names = Object.keys(users);
  if (!names.length) return { status: 500, error: "ஊழியர் PIN அமைக்கப்படவில்லை. நிர்வாகியைத் தொடர்புகொள்ளவும்." };

  let username = typeof usernameInput === "string" ? usernameInput.trim() : "";
  if (!username && names.length === 1) username = names[0];
  if (!username || !NAME_PATTERN.test(username)) {
    return { status: 400, error: "ஊழியர் பெயரை உள்ளிடவும்." };
  }

  const key = username.toLowerCase();
  const now = Date.now();
  const record = failedLogins.get(key);
  if (record && record.lockedUntil > now) {
    return { status: 429, error: "தவறான PIN பல முறை உள்ளிடப்பட்டது. சிறிது நேரம் கழித்து முயற்சிக்கவும்." };
  }

  const known = Object.prototype.hasOwnProperty.call(users, username);
  // Compare even for unknown names, so the response time does not reveal which names exist.
  const ok = safeEqual(pin, known ? users[username] : "0000") && known;
  if (ok) {
    failedLogins.delete(key);
    return { status: 200, username, token: issueToken(username) };
  }

  if (failedLogins.size >= MAX_TRACKED_NAMES) failedLogins.clear();
  // A count only carries over while no lock has been applied; an expired lock starts a fresh count.
  const previous = record && record.lockedUntil === 0 ? record.fails : 0;
  const failures = previous + 1;
  failedLogins.set(key, {
    fails: failures,
    lockedUntil: failures >= MAX_FAILED_LOGINS ? now + LOCK_MINUTES * 60 * 1000 : 0
  });
  return { status: 401, error: "PIN தவறானது. மீண்டும் சரிபார்க்கவும்." };
}

module.exports = { login, sessionUser, verifyToken, issueToken, loadStaff, SESSION_HOURS };
