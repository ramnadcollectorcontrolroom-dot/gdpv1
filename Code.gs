const SHEET_NAME = "மனுக்கள்";
const REQUEST_SHEET_NAME = "_RequestIds";
// The first eight columns are the original layout and must not move.
const HEADERS = ["Token", "Date", "Name", "Mobile", "Address", "Issue", "Department", "DueDate"];
// Columns added later are appended. Existing sheets are extended automatically.
const LOCATION_HEADERS = ["Block", "VillagePanchayat", "Taluk", "Firka", "RevenueVillage"];
const STAFF_HEADER = "EnteredBy";
const ALL_HEADERS = HEADERS.concat(LOCATION_HEADERS, [STAFF_HEADER]);
const REQUEST_HEADERS = ["RequestId", "Token", "Date", "DueDate", "Fingerprint"];
const DEPARTMENTS = [
  "வருவாய்த் துறை", "ஊரக வளர்ச்சித் துறை", "நகராட்சி நிர்வாகம்", "காவல் துறை",
  "சுகாதாரத் துறை", "கல்வித் துறை", "சமூக நலத் துறை", "வேளாண்மைத் துறை",
  "மின்சார வாரியம்", "குடிநீர் வடிகால் வாரியம்", "கூட்டுறவுத் துறை", "மற்றவை"
];

function doPost(event) {
  try {
    const request = JSON.parse(event.postData.contents);
    const configuredSecret = PropertiesService.getScriptProperties().getProperty("SHEET_SHARED_SECRET");
    if (!configuredSecret || request.sharedSecret !== configuredSecret) {
      return json_({ ok: false, error: "அங்கீகாரம் தோல்வியடைந்தது." });
    }
    if (request.action === "count") return json_({ ok: true, count: todayCount_() });
    if (request.action === "submit") return json_(submitPetition_(request));
    if (request.action === "find") return json_(findPetitions_(request));
    return json_({ ok: false, error: "கோரிக்கை வகை சரியாக இல்லை." });
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: "சேவையகத்தில் பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்." });
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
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
      // Older sheets stop after column 8: add the newer headers to the empty columns only.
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
    ].concat(locationOf_(request), [request.staff.trim()])]);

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
function findPetitions_(request) {
  const query = typeof request.query === "string" ? request.query.replace(/\s+/g, "").toUpperCase() : "";
  const byToken = /^GDP-\d{6}-\d{3}$/.test(query);
  const byPhone = /^\d{10}$/.test(query);
  if (!byToken && !byPhone) {
    return { ok: false, error: "மனு எண் (GDP-YYMMDD-001) அல்லது 10 இலக்க தொலைபேசி எண்ணை உள்ளிடவும்." };
  }
  const sheet = getPetitionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, results: [] };
  const values = sheet.getRange(2, 1, lastRow - 1, ALL_HEADERS.length).getValues();
  const results = [];
  for (let i = 0; i < values.length && results.length < 50; i++) {
    const row = values[i];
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
        enteredBy: String(row[13] || "")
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
