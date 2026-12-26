const { SheetUnavailable } = require("./sheets");

function respond(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(body)
  };
}

function parseJson(event) {
  try {
    const value = JSON.parse(event.body || "");
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function clientIp(event) {
  const headers = event.headers || {};
  return headers["x-nf-client-connection-ip"] || headers["client-ip"] || "";
}

// Maps an Apps Script refusal to an HTTP response. Unknown refusals become 502.
function sheetError(result) {
  const status = [400, 401, 403, 404, 409, 429].includes(result.status) ? result.status : 502;
  return respond(status, {
    ok: false,
    code: result.code || "error",
    error: result.error || "Google Sheet-ல் சேமிக்க முடியவில்லை. மீண்டும் முயற்சிக்கவும்."
  });
}

// Any exception thrown while talking to Google Sheets becomes 503 with a Tamil message.
function unavailable(error) {
  if (error instanceof SheetUnavailable) {
    return respond(503, { ok: false, code: "unavailable", error: error.message });
  }
  console.error(error);
  return respond(500, { ok: false, code: "error", error: "சேவையகத்தில் பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்." });
}

module.exports = { respond, parseJson, clientIp, sheetError, unavailable };
