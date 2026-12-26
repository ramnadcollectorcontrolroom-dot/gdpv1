// Cookie sessions. The browser holds only a signed token (HttpOnly cookie). The token carries a
// session ID; the session itself lives in the Sessions sheet and is checked by Apps Script on
// every request, so revocation and deactivation take effect immediately.
//
// Environment: SESSION_SECRET (at least 32 characters). No staff accounts or PINs are read here.
const crypto = require("crypto");

const COOKIE_NAME = "__Host-gdp_session";
const MAX_AGE_SECONDS = 8 * 60 * 60;

function signingSecret() {
  const secret = process.env.SESSION_SECRET;
  return secret && secret.length >= 32 ? secret : null;
}

function sign(data) {
  return crypto.createHmac("sha256", signingSecret()).update(data).digest("base64url");
}

function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function parseCookies(headers) {
  const raw = headers.cookie || headers.Cookie || "";
  const cookies = {};
  raw.split(";").forEach((part) => {
    const index = part.indexOf("=");
    if (index > 0) cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  });
  return cookies;
}

// Token = base64url(JSON{sid, exp}) "." HMAC-SHA256
function issueToken(sid) {
  if (!signingSecret()) throw new Error("SESSION_SECRET is not configured");
  const payload = Buffer.from(JSON.stringify({ sid, exp: Date.now() + MAX_AGE_SECONDS * 1000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

// Returns the session ID from a valid, unexpired cookie, or null.
function readSid(event) {
  if (!signingSecret()) return null;
  const token = parseCookies(event.headers || {})[COOKIE_NAME];
  if (!token || token.length > 600) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!safeEqual(parts[1], sign(parts[0]))) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data.sid !== "string" || typeof data.exp !== "number" || Date.now() > data.exp) return null;
  return data.sid;
}

function sessionCookie(token) {
  return `${COOKIE_NAME}=${token}; Max-Age=${MAX_AGE_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

function clearedCookie() {
  return `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

// Cross-site form posts are refused: if the browser sends an Origin header it must match this host.
function sameOrigin(headers) {
  const origin = headers.origin || headers.Origin;
  if (!origin) return true;
  const host = headers.host || headers.Host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

module.exports = { issueToken, readSid, sessionCookie, clearedCookie, sameOrigin, signingSecret };
