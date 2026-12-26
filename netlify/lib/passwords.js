// Password hashing with scrypt (Node built-in). Hashes and salts never leave the server.
const crypto = require("crypto");

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 64;
// Used when the account does not exist, so unknown usernames take as long as real ones.
const DUMMY_SALT = "gdp-dummy-salt-0000";

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("base64");
  const key = crypto.scryptSync(String(password), salt, KEY_LENGTH, SCRYPT);
  return { passwordHash: key.toString("base64"), salt };
}

function verifyPassword(password, hash, salt) {
  if (!hash || !salt) {
    crypto.scryptSync(String(password), DUMMY_SALT, KEY_LENGTH, SCRYPT);
    return false;
  }
  const expected = Buffer.from(hash, "base64");
  const actual = crypto.scryptSync(String(password), salt, expected.length, SCRYPT);
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

// Returns a Tamil message when the password is not acceptable, or "" when it is.
function passwordProblem(password, username) {
  if (typeof password !== "string") return "கடவுச்சொல்லை உள்ளிடவும்.";
  if (password.length < 8) return "கடவுச்சொல் குறைந்தது 8 எழுத்துகளாக இருக்க வேண்டும்.";
  if (password.length > 128) return "கடவுச்சொல் 128 எழுத்துகளுக்குள் இருக்க வேண்டும்.";
  if (username && password.toLowerCase() === String(username).toLowerCase()) {
    return "பயனர் பெயரும் கடவுச்சொல்லும் ஒன்றாக இருக்கக் கூடாது.";
  }
  return "";
}

// Temporary password for new accounts and resets; shown to the administrator once.
function temporaryPassword() {
  return crypto.randomBytes(9).toString("base64url");
}

module.exports = { hashPassword, verifyPassword, passwordProblem, temporaryPassword };
