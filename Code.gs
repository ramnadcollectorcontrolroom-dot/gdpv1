const SHEET_NAME = "மனுக்கள்";
const REQUEST_SHEET_NAME = "_RequestIds";
const STAFF_SHEET_NAME = "StaffUsers";
const SESSION_SHEET_NAME = "Sessions";
const ACTIVITY_SHEET_NAME = "StaffActivity";
// The first eight columns are the original layout and must not move.
const HEADERS = ["Token", "Date", "Name", "Mobile", "Address", "Issue", "Department", "DueDate"];
// Columns added later are appended. Existing sheets are extended automatically.
const LOCATION_HEADERS = ["Block", "VillagePanchayat", "Taluk", "Firka", "RevenueVillage"];
const STAFF_HEADER = "EnteredBy";
const AUDIT_HEADERS = ["CreatedBy", "UpdatedBy"];
const ALL_HEADERS = HEADERS.concat(LOCATION_HEADERS, [STAFF_HEADER], AUDIT_HEADERS);
const REQUEST_HEADERS = ["RequestId", "Token", "Date", "DueDate", "Fingerprint"];
const STAFF_HEADERS = ["StaffID", "StaffName", "Username", "PasswordHash", "Salt", "Department", "Role", "Status",
  "CreatedAt", "UpdatedAt", "LastLogin", "FailedAttempts", "LockedUntil", "SessionVersion", "MustChangePassword"];
const SESSION_HEADERS = ["SessionID", "StaffID", "Username", "SessionVersion", "IssuedAt", "ExpiresAt", "RevokedAt", "IP"];
const ACTIVITY_HEADERS = ["Time", "StaffID", "Username", "Event", "Detail"];
const SESSION_HOURS = 8;
const LOCK_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const DEPARTMENTS = [
  "வருவாய்த் துறை", "ஊரக வளர்ச்சித் துறை", "நகராட்சி நிர்வாகம்", "காவல் துறை",
  "சுகாதாரத் துறை", "கல்வித் துறை", "சமூக நலத் துறை", "வேளாண்மைத் துறை",
  "மின்சார வாரியம்", "குடிநீர் வடிகால் வாரியம்", "கூட்டுறவுத் துறை", "மற்றவை"
];
const ROLES = ["Super Admin", "Admin", "Department Officer", "Petition Operator", "Read Only User"];
// Permission map. Netlify uses the same map for early checks; this copy is the one that is enforced.
const ROLE_PERMISSIONS = {
  "Super Admin": ["petition.search", "petition.add", "petition.ocr", "petition.print", "staff.manage", "staff.activity", "staff.superadmin"],
  "Admin": ["petition.search", "petition.add", "petition.ocr", "petition.print", "staff.manage", "staff.activity"],
  "Department Officer": ["petition.search", "petition.print"],
  "Petition Operator": ["petition.search", "petition.add", "petition.ocr", "petition.print"],
  "Read Only User": ["petition.search"]
};

function doPost(event) {
  try {
    const request = JSON.parse(event.postData.contents);
    const configuredSecret = PropertiesService.getScriptProperties().getProperty("SHEET_SHARED_SECRET");
    if (!configuredSecret || request.sharedSecret !== configuredSecret) {
      return json_({ ok: false, status: 403, error: "அங்கீகாரம் தோல்வியடைந்தது." });
    }
    switch (request.action) {
      case "count": return json_(withSession_(request, "petition.search", function () {
        return { ok: true, count: todayCount_() };
      }));
      case "find": return json_(withSession_(request, "petition.search", function (user) {
        return findPetitions_(request, user);
      }));
      case "submit": return json_(withSession_(request, "petition.add", function (user) {
        request.staff = user.name;
        request.createdBy = user.username;
        return submitPetition_(request);
      }));
      case "session_check": return json_(sessionCheck_(request));
      case "login_begin": return json_(loginBegin_(request));
      case "login_result": return json_(loginResult_(request));
      case "session_revoke": return json_(sessionRevoke_(request));
      case "change_password": return json_(changePassword_(request));
      case "staff_list": return json_(staffList_(request));
      case "staff_upsert": return json_(staffUpsert_(request));
      case "staff_reset_password": return json_(staffResetPassword_(request));
      case "staff_activity": return json_(staffActivity_(request));
      default: return json_({ ok: false, status: 400, error: "கோரிக்கை வகை சரியாக இல்லை." });
    }
  } catch (error) {
    console.error(error);
    return json_({ ok: false, status: 500, error: "சேவையகத்தில் பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்." });
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

// Runs fn(user) only when the session is valid and has the permission. Otherwise returns the error.
function withSession_(request, permission, fn) {
  const auth = requireSession_(request, permission);
  if (auth.error) return auth.error;
  return fn(auth.user);
}

function getPetitionsSheet_() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("இந்த script-ஐ Google Sheet-இல் இருந்து திறக்கவும்.");
  let sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = spreadsheet.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, ALL_HEADERS.length).setValues([ALL_HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    const actual = sheet.getRange(1, 1, 1, ALL_HEADERS.length).getValues()[0];
    for (let i = 0; i < ALL_HEADERS.length; i++) {
      if (actual[i] === ALL_HEADERS[i]) continue;
      // Older sheets stop earlier: add the newer headers to the empty columns only.
      if (i >= HEADERS.length && (actual[i] === "" || actual[i] === null)) {
        sheet.getRange(1, i + 1).setValue(ALL_HEADERS[i]);
        continue;
      }
      throw new Error("மனுக்கள் தாளின் தலைப்பு வரிசை எதிர்பார்த்தபடி இல்லை.");
    }
  }
  return sheet;
}

// Hidden request log. Older sheets have 4 columns; the 5th (Fingerprint) is added on first use.
function getRequestSheet_() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(REQUEST_SHEET_NAME);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(REQUEST_SHEET_NAME);
    sheet.hideSheet();
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, REQUEST_HEADERS.length).setValues([REQUEST_HEADERS]);
  } else if (String(sheet.getRange(1, 5).getValue()) === "") {
    sheet.getRange(1, 5).setValue("Fingerprint");
  }
  return sheet;
}

// Creates a hidden sheet with the given headers on first use.
function getOrCreateSheet_(name, headers) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.hideSheet();
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function staffSheet_() { return getOrCreateSheet_(STAFF_SHEET_NAME, STAFF_HEADERS); }
function sessionSheet_() { return getOrCreateSheet_(SESSION_SHEET_NAME, SESSION_HEADERS); }
function activitySheet_() { return getOrCreateSheet_(ACTIVITY_SHEET_NAME, ACTIVITY_HEADERS); }

function todayString_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
}

function normalizeDate_(value) {
  return value instanceof Date
    ? Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd")
    : String(value).slice(0, 10);
}

function todayCount_() {
  const sheet = getPetitionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const today = todayString_();
  const dates = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
  return dates.reduce(function (count, row) {
    return count + (normalizeDate_(row[0]) === today ? 1 : 0);
  }, 0);
}

// Make sure the sheet has room for the given row (sheets are created with ~1000 rows).
function ensureRows_(sheet, row) {
  const maxRows = sheet.getMaxRows();
  if (row > maxRows) sheet.insertRowsAfter(maxRows, row - maxRows + 500);
}

// Order matches LOCATION_HEADERS: block, panchayat, taluk, firka, revenue village.
const LOCATION_KEYS = ["block", "panchayat", "taluk", "firka", "revenueVillage"];

function locationOf_(request) {
  const location = request.location || {};
  return LOCATION_KEYS.map(function (key) {
    return String(location[key] || "");
  });
}

// Fields that define one petition. A retry with the same requestId must match these exactly.
function fingerprintOf_(request) {
  return JSON.stringify([
    request.name.trim(), request.phone, request.address.trim(),
    request.issue.trim(), request.department, request.dueDays
  ].concat(locationOf_(request)));
}

// Highest sequence already used for this day's prefix, in both the petition sheet and the
// request log, so a number is never handed out twice even after a row is deleted.
function nextSequence_(prefix, sheet, requestSheet) {
  const props = PropertiesService.getScriptProperties();
  let highest = Number(props.getProperty("SEQ_" + prefix) || 0);
  function scan(values) {
    values.forEach(function (row) {
      const token = String(row[0]);
      if (token.indexOf(prefix) === 0) {
        const existing = Number(token.slice(prefix.length));
        if (Number.isInteger(existing)) highest = Math.max(highest, existing);
      }
    });
  }
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) scan(sheet.getRange(2, 1, lastRow - 1, 1).getValues());
  const requestLastRow = requestSheet.getLastRow();
  if (requestLastRow > 1) scan(requestSheet.getRange(2, 2, requestLastRow - 1, 1).getValues());
  return highest + 1;
}

function submitPetition_(request) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    validatePetition_(request);
    const sheet = getPetitionsSheet_();
    const requestSheet = getRequestSheet_();
    const fingerprint = fingerprintOf_(request);

    const requestLastRow = requestSheet.getLastRow();
    if (requestLastRow > 1) {
      const matches = requestSheet.getRange(2, 1, requestLastRow - 1, REQUEST_HEADERS.length).getValues();
      for (let i = 0; i < matches.length; i++) {
        if (matches[i][0] === request.requestId) {
          const saved = String(matches[i][4] || "");
          // Rows written before the fingerprint existed have no value; accept them as before.
          if (saved && saved !== fingerprint) {
            return {
              ok: false,
              error: "இந்த மனு ஏற்கெனவே மனு எண் " + matches[i][1] + " உடன் பதிவாகியுள்ளது. " +
                "வேறு விவரங்களுடன் புதிய மனுவாகப் பதிய, படிவத்தை அழித்து மீண்டும் உள்ளிடவும்."
            };
          }
          return { ok: true, token: matches[i][1], date: normalizeDate_(matches[i][2]), dueDate: normalizeDate_(matches[i][3]) };
        }
      }
    }

    const petitionDate = todayString_();
    const dateKey = petitionDate.slice(2).replace(/-/g, "");
    const prefix = "GDP-" + dateKey + "-";
    const sequence = nextSequence_(prefix, sheet, requestSheet);
    const token = prefix + String(sequence).padStart(3, "0");
    const dueDate = dateAfterDays_(petitionDate, request.dueDays);

    const row = sheet.getLastRow() + 1;
    ensureRows_(sheet, row);
    sheet.getRange(row, 1, 1, ALL_HEADERS.length).setNumberFormat("@");
    sheet.getRange(row, 1, 1, ALL_HEADERS.length).setValues([[
      token, petitionDate, request.name.trim(), request.phone, request.address.trim(),
      request.issue.trim(), request.department, dueDate
    ].concat(locationOf_(request), [request.staff.trim(), request.createdBy, ""])]);

    const requestRow = requestSheet.getLastRow() + 1;
    ensureRows_(requestSheet, requestRow);
    requestSheet.getRange(requestRow, 1, 1, REQUEST_HEADERS.length).setNumberFormat("@");
    requestSheet.getRange(requestRow, 1, 1, REQUEST_HEADERS.length)
      .setValues([[request.requestId, token, petitionDate, dueDate, fingerprint]]);

    PropertiesService.getScriptProperties().setProperty("SEQ_" + prefix, String(sequence));
    return { ok: true, token: token, date: petitionDate, dueDate: dueDate };
  } finally {
    // Make sure the writes are committed before another request can take the lock.
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

// Search by token (GDP-YYMMDD-001) or by 10-digit mobile number. Read-only.
// Department Officers only see petitions whose Department matches their own.
function findPetitions_(request, user) {
  const query = typeof request.query === "string" ? request.query.replace(/\s+/g, "").toUpperCase() : "";
  const byToken = /^GDP-\d{6}-\d{3}$/.test(query);
  const byPhone = /^\d{10}$/.test(query);
  if (!byToken && !byPhone) {
    return { ok: false, status: 400, error: "மனு எண் (GDP-YYMMDD-001) அல்லது 10 இலக்க தொலைபேசி எண்ணை உள்ளிடவும்." };
  }
  const sheet = getPetitionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, results: [] };
  const values = sheet.getRange(2, 1, lastRow - 1, ALL_HEADERS.length).getValues();
  const scopeToDepartment = user.role === "Department Officer";
  const results = [];
  for (let i = 0; i < values.length && results.length < 50; i++) {
    const row = values[i];
    if (scopeToDepartment && String(row[6]) !== user.department) continue;
    const matched = byToken
      ? String(row[0]).trim().toUpperCase() === query
      : String(row[3]).replace(/\D/g, "") === query;
    if (matched) {
      results.push({
        token: String(row[0]).trim(),
        date: normalizeDate_(row[1]),
        name: String(row[2]),
        phone: String(row[3]).replace(/\D/g, ""),
        address: String(row[4]),
        issue: String(row[5]),
        department: String(row[6]),
        dueDate: normalizeDate_(row[7]),
        location: {
          block: String(row[8] || ""),
          panchayat: String(row[9] || ""),
          taluk: String(row[10] || ""),
          firka: String(row[11] || ""),
          revenueVillage: String(row[12] || "")
        },
        enteredBy: String(row[13] || ""),
        createdBy: String(row[14] || ""),
        updatedBy: String(row[15] || "")
      });
    }
  }
  return { ok: true, results: results };
}

function dateAfterDays_(dateString, days) {
  const parts = dateString.split("-").map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return Utilities.formatDate(date, "UTC", "yyyy-MM-dd");
}

function validatePetition_(request) {
  if (!request || typeof request.requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(request.requestId)) {
    throw new Error("செல்லுபடியாகும் கோரிக்கை அடையாளம் தேவை.");
  }
  if (!Number.isInteger(request.dueDays) || request.dueDays < 1 || request.dueDays > 365) {
    throw new Error("பதில் காலம் 1 முதல் 365 நாட்களுக்குள் இருக்க வேண்டும்.");
  }
  if (typeof request.name !== "string" || !request.name.trim() || request.name.length > 160 ||
      typeof request.phone !== "string" || !/^\d{10}$/.test(request.phone) ||
      typeof request.address !== "string" || !request.address.trim() || request.address.length > 1000 ||
      typeof request.issue !== "string" || !request.issue.trim() || request.issue.length > 2000 ||
      DEPARTMENTS.indexOf(request.department) === -1) {
    throw new Error("மனு விவரங்களைச் சரிபார்க்கவும்.");
  }
  if (typeof request.staff !== "string" || !request.staff.trim() || request.staff.length > 40) {
    throw new Error("ஊழியர் அடையாளம் தேவை.");
  }
}

// ---------- Staff accounts, sessions and activity ----------

function errorOf_(status, code, message) {
  return { ok: false, status: status, code: code, error: message };
}

function unauthorized_() {
  return errorOf_(401, "unauthorized", "அமர்வு முடிந்தது அல்லது உள்நுழையவில்லை. மீண்டும் உள்நுழையவும்.");
}

function normalizeUsername_(value) {
  return String(value || "").trim().toLowerCase();
}

function isTrue_(value) {
  return value === true || String(value).toUpperCase() === "TRUE";
}

function timeOf_(value) {
  if (value instanceof Date) return value.getTime();
  const time = Date.parse(String(value));
  return isNaN(time) ? 0 : time;
}

function can_(role, permission) {
  return (ROLE_PERMISSIONS[role] || []).indexOf(permission) !== -1;
}

function readRecords_(sheet, headers) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  return sheet.getRange(2, 1, lastRow - 1, headers.length).getValues().map(function (values, index) {
    const record = { _row: index + 2 };
    headers.forEach(function (header, column) {
      record[header] = values[column];
    });
    return record;
  });
}

// caseInsensitive is used for usernames only.
function findRecord_(sheet, headers, key, value, caseInsensitive) {
  const wanted = caseInsensitive ? String(value).toLowerCase() : String(value);
  const records = readRecords_(sheet, headers);
  for (let i = 0; i < records.length; i++) {
    const current = caseInsensitive ? String(records[i][key]).toLowerCase() : String(records[i][key]);
    if (current === wanted) return records[i];
  }
  return null;
}

// Writes a full record to one row. Every header is written, so callers pass the whole record.
function writeRecord_(sheet, headers, row, record) {
  const values = headers.map(function (header) {
    return record[header] === undefined ? "" : record[header];
  });
  sheet.getRange(row, 1, 1, headers.length).setNumberFormat("@");
  sheet.getRange(row, 1, 1, headers.length).setValues([values]);
}

function appendRecord_(sheet, headers, record) {
  const row = sheet.getLastRow() + 1;
  writeRecord_(sheet, headers, row, record);
  return row;
}

function logActivity_(staffId, username, event, detail, ip) {
  appendRecord_(activitySheet_(), ACTIVITY_HEADERS, {
    Time: new Date().toISOString(),
    StaffID: staffId || "",
    Username: username || "",
    Event: event,
    Detail: (detail || "") + (ip ? " ip=" + ip : "")
  });
}

function superAdminExists_() {
  return readRecords_(staffSheet_(), STAFF_HEADERS).some(function (staff) {
    return staff.Role === "Super Admin";
  });
}

// Checks the session token (session ID) and the staff account behind it.
// permission "self" accepts a session even when a password change is pending.
function requireSession_(request, permission) {
  const sid = typeof request.sid === "string" ? request.sid : "";
  if (!/^[0-9a-f-]{36}$/i.test(sid)) return { error: unauthorized_() };
  const session = findRecord_(sessionSheet_(), SESSION_HEADERS, "SessionID", sid);
  if (!session || session.RevokedAt || timeOf_(session.ExpiresAt) <= Date.now()) return { error: unauthorized_() };
  const staff = findRecord_(staffSheet_(), STAFF_HEADERS, "StaffID", session.StaffID);
  // A deactivated account, or one whose SessionVersion was raised (reset / deactivation), has no valid session.
  if (!staff || staff.Status !== "Active" || Number(staff.SessionVersion) !== Number(session.SessionVersion)) {
    return { error: unauthorized_() };
  }
  const user = {
    sid: sid,
    staffId: String(staff.StaffID),
    username: String(staff.Username),
    name: String(staff.StaffName),
    role: String(staff.Role),
    department: String(staff.Department || ""),
    mustChange: isTrue_(staff.MustChangePassword)
  };
  if (permission === "self") return { user: user };
  if (user.mustChange) {
    return { error: errorOf_(403, "mustChange", "கடவுச்சொல்லை மாற்றிய பிறகு தொடரவும்.") };
  }
  if (permission && !can_(user.role, permission)) {
    return { error: errorOf_(403, "forbidden", "இந்தச் செயலுக்கு அனுமதி இல்லை.") };
  }
  return { user: user };
}

function sessionCheck_(request) {
  const auth = requireSession_(request, typeof request.permission === "string" ? request.permission : "self");
  if (auth.error) return auth.error;
  return { ok: true, user: publicUser_(auth.user) };
}

function publicUser_(user) {
  return { name: user.name, username: user.username, role: user.role, department: user.department, mustChange: user.mustChange, staffId: user.staffId };
}

// Step 1 of login: returns the stored hash and salt for Netlify to verify. Only Netlify sees them.
function loginBegin_(request) {
  const username = normalizeUsername_(request.username);
  const staff = username ? findRecord_(staffSheet_(), STAFF_HEADERS, "Username", username, true) : null;
  if (!staff) return { ok: true, found: false };
  return {
    ok: true,
    found: true,
    active: staff.Status === "Active",
    locked: timeOf_(staff.LockedUntil) > Date.now(),
    hash: String(staff.PasswordHash || ""),
    salt: String(staff.Salt || "")
  };
}

// Step 2 of login: records the outcome, applies the lock after repeated failures, and creates the session.
function loginResult_(request) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const username = normalizeUsername_(request.username);
    const ip = String(request.ip || "");
    const sheet = staffSheet_();
    const staff = username ? findRecord_(sheet, STAFF_HEADERS, "Username", username, true) : null;
    if (!staff) {
      logActivity_("", username, "login_fail", "unknown username", ip);
      return { ok: true, accepted: false };
    }
    if (timeOf_(staff.LockedUntil) > Date.now()) {
      logActivity_(staff.StaffID, username, "login_blocked", "locked", ip);
      return { ok: true, accepted: false, locked: true };
    }
    if (!request.success) {
      const failures = Number(staff.FailedAttempts || 0) + 1;
      const locked = failures >= LOCK_FAILED_ATTEMPTS;
      const updated = Object.assign({}, staff, {
        FailedAttempts: locked ? 0 : failures,
        LockedUntil: locked ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : ""
      });
      writeRecord_(sheet, STAFF_HEADERS, staff._row, updated);
      logActivity_(staff.StaffID, username, "login_fail", "wrong password", ip);
      if (locked) logActivity_(staff.StaffID, username, "locked", LOCK_MINUTES + " minutes", ip);
      return { ok: true, accepted: false, locked: locked };
    }
    if (staff.Status !== "Active") {
      logActivity_(staff.StaffID, username, "login_fail", "inactive account", ip);
      return { ok: true, accepted: false, inactive: true };
    }
    const now = new Date();
    const sid = Utilities.getUuid();
    appendRecord_(sessionSheet_(), SESSION_HEADERS, {
      SessionID: sid,
      StaffID: staff.StaffID,
      Username: username,
      SessionVersion: Number(staff.SessionVersion),
      IssuedAt: now.toISOString(),
      ExpiresAt: new Date(now.getTime() + SESSION_HOURS * 3600000).toISOString(),
      RevokedAt: "",
      IP: ip
    });
    writeRecord_(sheet, STAFF_HEADERS, staff._row, Object.assign({}, staff, {
      FailedAttempts: 0,
      LockedUntil: "",
      LastLogin: now.toISOString()
    }));
    logActivity_(staff.StaffID, username, "login_ok", "", ip);
    return {
      ok: true,
      accepted: true,
      sid: sid,
      expiresHours: SESSION_HOURS,
      user: publicUser_({
        name: String(staff.StaffName), username: username, role: String(staff.Role),
        department: String(staff.Department || ""), mustChange: isTrue_(staff.MustChangePassword), staffId: String(staff.StaffID)
      })
    };
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function sessionRevoke_(request) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const auth = requireSession_(request, "self");
    if (auth.error) return { ok: true };
    const sheet = sessionSheet_();
    const session = findRecord_(sheet, SESSION_HEADERS, "SessionID", request.sid);
    if (session && !session.RevokedAt) {
      writeRecord_(sheet, SESSION_HEADERS, session._row, Object.assign({}, session, { RevokedAt: new Date().toISOString() }));
      logActivity_(auth.user.staffId, auth.user.username, "logout", "", "");
    }
    return { ok: true };
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

// Netlify verifies the current password before calling this. Does not end the current session.
function changePassword_(request) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const auth = requireSession_(request, "self");
    if (auth.error) return auth.error;
    const sheet = staffSheet_();
    const staff = findRecord_(sheet, STAFF_HEADERS, "StaffID", auth.user.staffId);
    if (!staff) return unauthorized_();
    if (!isValidHash_(request.newHash, request.newSalt)) return errorOf_(400, "bad_request", "புதிய கடவுச்சொல் சரியாக இல்லை.");
    writeRecord_(sheet, STAFF_HEADERS, staff._row, Object.assign({}, staff, {
      PasswordHash: request.newHash,
      Salt: request.newSalt,
      MustChangePassword: false,
      UpdatedAt: new Date().toISOString()
    }));
    logActivity_(staff.StaffID, staff.Username, "password_changed", "", "");
    return { ok: true };
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function isValidHash_(hash, salt) {
  return typeof hash === "string" && hash.length > 20 && hash.length < 300 &&
    typeof salt === "string" && salt.length > 10 && salt.length < 100;
}

function publicStaffRow_(staff) {
  return {
    staffId: String(staff.StaffID),
    name: String(staff.StaffName),
    username: String(staff.Username),
    department: String(staff.Department || ""),
    role: String(staff.Role),
    status: String(staff.Status),
    createdAt: String(staff.CreatedAt || ""),
    updatedAt: String(staff.UpdatedAt || ""),
    lastLogin: String(staff.LastLogin || ""),
    locked: timeOf_(staff.LockedUntil) > Date.now(),
    mustChange: isTrue_(staff.MustChangePassword)
  };
}

function staffList_(request) {
  const auth = requireSession_(request, "staff.manage");
  if (auth.error) return auth.error;
  return {
    ok: true,
    staff: readRecords_(staffSheet_(), STAFF_HEADERS).map(publicStaffRow_)
  };
}

// Create or edit a staff account. With no session it works only as the first-admin bootstrap.
function staffUpsert_(request) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const data = request.staff || {};
    let actor;
    if (request.sid) {
      const auth = requireSession_(request, "staff.manage");
      if (auth.error) return auth.error;
      actor = auth.user;
    } else {
      if (superAdminExists_()) return unauthorized_();
      actor = { staffId: "", username: "bootstrap", role: "Super Admin" };
    }

    const name = String(data.name || "").trim();
    const username = normalizeUsername_(data.username);
    const role = String(data.role || "");
    const status = String(data.status || "Active");
    const department = String(data.department || "");
    if (!name || name.length > 80) return errorOf_(400, "bad_request", "பெயர் 1 முதல் 80 எழுத்துகளுக்குள் இருக்க வேண்டும்.");
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) return errorOf_(400, "bad_request", "பயனர் பெயர்: 3–32 எழுத்துகள் (a–z, 0–9, . _ -).");
    if (ROLES.indexOf(role) === -1) return errorOf_(400, "bad_request", "பங்கு சரியாக இல்லை.");
    if (["Active", "Inactive"].indexOf(status) === -1) return errorOf_(400, "bad_request", "நிலை சரியாக இல்லை.");
    if (department && DEPARTMENTS.indexOf(department) === -1) return errorOf_(400, "bad_request", "துறை சரியாக இல்லை.");
    if (role === "Super Admin" && !can_(actor.role, "staff.superadmin")) {
      return errorOf_(403, "forbidden", "Super Admin பங்கை வழங்க அனுமதி இல்லை.");
    }

    const sheet = staffSheet_();
    const records = readRecords_(sheet, STAFF_HEADERS);
    const duplicate = records.some(function (staff) {
      return normalizeUsername_(staff.Username) === username && staff.StaffID !== data.staffId;
    });
    if (duplicate) return errorOf_(409, "duplicate", "இந்தப் பயனர் பெயர் ஏற்கெனவே உள்ளது.");

    const now = new Date().toISOString();
    if (!data.staffId) {
      if (!isValidHash_(data.passwordHash, data.salt)) return errorOf_(400, "bad_request", "கடவுச்சொல் சரியாக இல்லை.");
      const staffId = Utilities.getUuid();
      appendRecord_(sheet, STAFF_HEADERS, {
        StaffID: staffId, StaffName: name, Username: username, PasswordHash: data.passwordHash, Salt: data.salt,
        Department: department, Role: role, Status: status, CreatedAt: now, UpdatedAt: now, LastLogin: "",
        FailedAttempts: 0, LockedUntil: "", SessionVersion: 1, MustChangePassword: data.mustChange === true
      });
      logActivity_(actor.staffId, actor.username, "staff_created", username + " (" + role + ")", "");
      return { ok: true, staffId: staffId };
    }

    const target = records.find(function (staff) { return staff.StaffID === data.staffId; });
    if (!target) return errorOf_(404, "not_found", "பணியாளர் கிடைக்கவில்லை.");
    if (target.Role === "Super Admin" && !can_(actor.role, "staff.superadmin")) {
      return errorOf_(403, "forbidden", "Super Admin கணக்கை மாற்ற அனுமதி இல்லை.");
    }
    if (actor.staffId && actor.staffId === target.StaffID && status !== "Active") {
      return errorOf_(400, "bad_request", "உங்கள் சொந்தக் கணக்கை முடக்க முடியாது.");
    }
    const deactivating = target.Status === "Active" && status !== "Active";
    writeRecord_(sheet, STAFF_HEADERS, target._row, Object.assign({}, target, {
      StaffName: name,
      Username: username,
      Department: department,
      Role: role,
      Status: status,
      UpdatedAt: now,
      // Deactivation ends every session of this account at its next request.
      SessionVersion: deactivating ? Number(target.SessionVersion) + 1 : target.SessionVersion
    }));
    logActivity_(actor.staffId, actor.username, "staff_updated", username + " (" + role + ", " + status + ")", "");
    return { ok: true, staffId: target.StaffID };
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function staffResetPassword_(request) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const auth = requireSession_(request, "staff.manage");
    if (auth.error) return auth.error;
    const actor = auth.user;
    const sheet = staffSheet_();
    const target = findRecord_(sheet, STAFF_HEADERS, "StaffID", request.staffId);
    if (!target) return errorOf_(404, "not_found", "பணியாளர் கிடைக்கவில்லை.");
    if (target.StaffID === actor.staffId) return errorOf_(400, "bad_request", "உங்கள் கடவுச்சொல்லை 'கடவுச்சொல் மாற்று' மூலம் மாற்றவும்.");
    if (target.Role === "Super Admin" && !can_(actor.role, "staff.superadmin")) {
      return errorOf_(403, "forbidden", "Super Admin கடவுச்சொல்லை மீட்டமைக்க அனுமதி இல்லை.");
    }
    if (!isValidHash_(request.passwordHash, request.salt)) return errorOf_(400, "bad_request", "கடவுச்சொல் சரியாக இல்லை.");
    writeRecord_(sheet, STAFF_HEADERS, target._row, Object.assign({}, target, {
      PasswordHash: request.passwordHash,
      Salt: request.salt,
      MustChangePassword: true,
      FailedAttempts: 0,
      LockedUntil: "",
      SessionVersion: Number(target.SessionVersion) + 1,
      UpdatedAt: new Date().toISOString()
    }));
    logActivity_(actor.staffId, actor.username, "password_reset", target.Username, "");
    return { ok: true };
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function staffActivity_(request) {
  const auth = requireSession_(request, "staff.activity");
  if (auth.error) return auth.error;
  const limit = Math.min(Math.max(Number(request.limit) || 100, 1), 500);
  const events = readRecords_(activitySheet_(), ACTIVITY_HEADERS).reverse().slice(0, limit).map(function (event) {
    return {
      time: String(event.Time),
      username: String(event.Username),
      event: String(event.Event),
      detail: String(event.Detail)
    };
  });
  return { ok: true, events: events };
}
