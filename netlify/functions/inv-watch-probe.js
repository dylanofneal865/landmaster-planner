// ADJUSTMENT & HOLD WATCH -- feed check. READ-ONLY.
//
// GET with header x-fs-edit-token. Reads one row to learn the GI's
// column names, then the first 200 lines of the last 3 days, and
// answers with: the columns seen, how they mapped, counts by document
// type / kind / source module, sample transfers and adjustments, and
// the triggers found in the sample. Writes nothing anywhere.
//
// This is its own function because the sync itself is scheduled, and a
// scheduled function cannot be called by URL. The "Check Acumatica
// feed" button on the Adjustments & Holds tab calls it.

const { _probe } = require("./inv-watch-sync.js");

exports.handler = async (event) => {
  if (String((event && event.httpMethod) || "").toUpperCase() !== "GET") return { statusCode: 405, body: JSON.stringify({ error: "GET required" }) };
  const headers = (event && event.headers) || {};
  const tokenIn = headers["x-fs-edit-token"] || headers["X-Fs-Edit-Token"] || "";
  if (!process.env.FS_EDIT_TOKEN || String(tokenIn) !== String(process.env.FS_EDIT_TOKEN)) return { statusCode: 401, body: JSON.stringify({ error: "invalid or missing x-fs-edit-token" }) };
  if (!process.env.ACUMATICA_BASE_URL || !process.env.ACUMATICA_USERNAME || !process.env.ACUMATICA_PASSWORD) return { statusCode: 500, body: JSON.stringify({ ok: false, error: "missing Acumatica env vars" }) };
  try { return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(await _probe(process.env)) }; }
  catch (err) { return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ok: false, error: (err && err.message) || String(err) }) }; }
};
