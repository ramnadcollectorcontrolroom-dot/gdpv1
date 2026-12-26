// The only path from Netlify to Google Sheets: the Apps Script web app (SHEET_URL), guarded by
// SHEET_SHARED_SECRET. Apps Script returns JSON with ok:true, or ok:false with status/code/error.
class SheetUnavailable extends Error {}

async function callSheet(body) {
  const url = process.env.SHEET_URL;
  const secret = process.env.SHEET_SHARED_SECRET;
  if (!url || !secret) {
    throw new SheetUnavailable("Google Sheet சேவை அமைக்கப்படவில்லை. நிர்வாகியைத் தொடர்புகொள்ளவும்.");
  }
  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    throw new SheetUnavailable("Google Sheet URL சரியாக அமைக்கப்படவில்லை.");
  }
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "script.google.com") {
    throw new SheetUnavailable("Google Apps Script HTTPS URL பயன்படுத்தப்பட வேண்டும்.");
  }
  let response;
  try {
    response = await fetch(endpoint.toString(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...body, sharedSecret: secret })
    });
  } catch {
    throw new SheetUnavailable("Google Sheet சேவையை அணுக முடியவில்லை. இணையத்தைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்.");
  }
  try {
    const data = await response.json();
    if (!data || typeof data !== "object") throw new Error("empty");
    return data;
  } catch {
    throw new SheetUnavailable("Google Sheet-இல் இருந்து சரியான பதில் வரவில்லை.");
  }
}

module.exports = { callSheet, SheetUnavailable };
