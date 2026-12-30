// =====================================================================
//  Supabase Edge Function: scan-label
//  Called by the worker's phone. Three actions:
//
//   "read"    (default) photo of a label →
//               1. checks the worker is logged in and checked in
//               2. saves the photo in the private "labels" storage bucket
//               3. asks Google Gemini to read the nameplate (serial, model, …)
//               4. saves the row as a DRAFT (confirmed_at = null) and returns
//                  what was read. The worker then checks / fixes the fields and
//                  confirms them with the database function confirm_my_scan().
//             If the AI fails, the photo + draft are still saved with blank
//             fields so the worker can type the details from the label.
//
//   "manual"  no label photo → the worker typed the details (and may attach
//             an optional photo, which the AI does NOT read). Saved straight
//             away as confirmed, marked source = 'manual' for the admin.
//
//   "discard" the worker throws away their own draft (e.g. "Retake photo").
//
//  Secrets needed (Supabase → Edge Functions → Secrets):
//    GEMINI_API_KEY   – from https://aistudio.google.com/apikey
//    GEMINI_MODEL     – optional, forces a specific model
//  Needs supabase/005_manual_entry.sql to have been run.
// =====================================================================
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const FIELDS = ["serial", "tag", "model", "description", "range", "manufacturer", "size"] as const;
const RETURN_COLS = "id, created_at, is_duplicate, duplicate_of, source, serial, tag, model, description, range, manufacturer, size";

// Instructions for the AI. Tuned on real nameplates (Endress+Hauser, WISE, Pro-Pen …).
const PROMPT = `You read photos of nameplates / labels on industrial instruments and equipment
(flow meters, pressure transmitters, gauges, valves, pumps, motors, machines).
The photo may be rotated, dirty, scratched, low-light or partly covered by fingers.
Return JSON with these fields, copying text EXACTLY as printed (keep dashes, slashes, dots, letter case):

- serial: the serial number. Look for "Ser. No.", "Ser.no.", "S/N", "SN", "Serial No.", "Fabr. Nr.", "No.".
  Do NOT use the order code, TAG No., CE number, patent number or a phone number as the serial.
  A separate stuck-on number sticker (asset tag) is NOT the serial.
- tag: the plant / asset tag number. Use, in this order:
  1) a separate stuck-on sticker, tape or tag with a number on or near the device (e.g. a white sticker "1173"),
  2) the "TAG No." / "TAG" value printed on the nameplate, if it has a value.
  If there are both, return both separated by " / " (sticker first). Not the serial, order code or CE number.
- model: the model / type / order code. Prefer "Order code" / "Order Code"; otherwise "Type", "Model", "Cat. No.", "P/N".
  Example: "PMP71-38DA0/101", "83F50-AFMWAAA1AAE", "P3000/b PN".
- description: the product name as printed plus what the device is, short.
  Examples: "Cerabar S pressure transmitter", "Promass F Coriolis flow meter", "Prosonic Flow W ultrasonic sensor",
  "Differential pressure gauge".
- range: the measuring / operating range with units. Prefer a calibrated or measuring range
  (e.g. "Cal./Adj. 0...3.5 mH2O", gauge dial scale "0 - 0.3 kgf/cm2"); otherwise the sensor range ("-4...4 mH2O"),
  otherwise pressure rating or temperature range ("-50°C...+200°C"). Keep it short.
- manufacturer: the brand / company (e.g. "Endress+Hauser", "WISE", "PRO-PEN (Technifor)", "Siemens").
- size: nominal size / connection / dimension (e.g. DN50 / 2", DN100-DN4000, 1/2" NPT).

Rules: if a field is not on the label or you cannot read it with confidence, return null — never guess.
Read characters carefully: 0 vs O, 1 vs I, 5 vs S, 8 vs B, 2 vs Z.`;

function erbilDate(): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

// Trim, collapse spaces, max 500 characters; "N/A", "none", "-" … become blank.
function cleanValue(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim().slice(0, 500);
  return !s || /^(null|n\/?a|none|unknown|-+)$/i.test(s) ? null : s;
}
function cleanFields(src: unknown): Record<string, string | null> {
  const o = (src && typeof src === "object" ? src : {}) as Record<string, unknown>;
  return Object.fromEntries(FIELDS.map((f) => [f, cleanValue(o[f])]));
}

// Models to try, in order. Google retires model names over time, so if one is
// "not found" the next is tried. Set the GEMINI_MODEL secret to force a specific one.
const MODELS = [
  Deno.env.get("GEMINI_MODEL"),
  "gemini-flash-latest",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-flash-lite-latest",
].filter((m, i, a): m is string => !!m && a.indexOf(m) === i);

async function readLabel(imageB64: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("GEMINI_API_KEY secret is not set");
  const errors: string[] = [];
  for (const model of MODELS) {
    try {
      return await readLabelWith(model, key, imageB64);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`${model}: ${msg}`);
      // Only move on to another model if this one doesn't exist / isn't allowed / is overloaded.
      if (!/not found|not supported|404|unavailable|overloaded|503|429|quota|deprecated|permission/i.test(msg)) break;
    }
  }
  throw new Error(errors.join(" | ").slice(0, 900));
}

async function readLabelWith(model: string, key: string, imageB64: string) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [{ text: PROMPT }, { inline_data: { mime_type: "image/jpeg", data: imageB64 } }],
        }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: Object.fromEntries(FIELDS.map((f) => [f, { type: "STRING", nullable: true }])),
          },
        },
      }),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${data?.error?.message || "Gemini error"}`);

  const text = (data?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
  const parsed = JSON.parse(text || "{}");
  const fields = cleanFields(parsed);
  // ai_raw keeps the cleaned values (what the worker was shown) + the untouched answer.
  return { fields, raw: { ...fields, _model: model, _raw: parsed } };
}

// Check a base64 JPEG from the phone. Returns the bytes, or an error message.
function decodeJpeg(input: unknown): { bytes?: Uint8Array; b64?: string; error?: string; status?: number } {
  const image = typeof input === "string" ? input.replace(/^data:image\/\w+;base64,/, "") : "";
  if (!image) return { error: "No photo received.", status: 400 };
  if (image.length > 8_000_000) return { error: "Photo is too large.", status: 413 };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
  } catch {
    return { error: "Invalid photo data.", status: 400 };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return { error: "Photo must be a JPEG.", status: 400 };
  return { bytes, b64: image };
}

// Save the photo privately:  labels/<user-id>/<yyyy-mm-dd>/<random>.jpg
async function savePhoto(sb: SupabaseClient, userId: string, bytes: Uint8Array) {
  const path = `${userId}/${erbilDate()}/${crypto.randomUUID()}.jpg`;
  const up = await sb.storage.from("labels").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  if (up.error) throw new Error("Could not save the photo: " + up.error.message);
  return path;
}

const MANUAL_REASONS = [
  "No label on the equipment",
  "Label damaged or unreadable",
  "Can't reach the label",
  "Camera or phone problem",
  "Other",
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 1. Who is calling?
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await sb.auth.getUser(token);
    if (!user) return json({ error: "Please log in again." }, 401);
    if (user.banned_until && new Date(user.banned_until) > new Date()) {
      return json({ error: "This account is disabled." }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const action = typeof body?.action === "string" ? body.action : "read";

    // ----- discard: throw away one of my own drafts (not yet checked) -----
    if (action === "discard") {
      const id = Number(body?.id);
      if (!Number.isInteger(id) || id <= 0) return json({ error: "Missing scan number." }, 400);
      const { data: s } = await sb.from("scans").select("id, user_id, image_path, confirmed_at, scan_date")
        .eq("id", id).maybeSingle();
      if (!s || s.user_id !== user.id) return json({ error: "Scan not found." }, 404);
      if (s.confirmed_at) return json({ error: "This scan is already saved. Only the admin can change it now." }, 409);
      if (s.scan_date !== erbilDate()) return json({ error: "This scan is from another day. The admin will check it." }, 409);
      const del = await sb.from("scans").delete().eq("id", id).is("confirmed_at", null);
      if (del.error) return json({ error: "Could not discard: " + del.error.message }, 500);
      if (s.image_path) await sb.storage.from("labels").remove([s.image_path]);
      // Scans that were flagged as a duplicate of this one: check them again.
      const { data: deps } = await sb.from("scans").select("id, serial").eq("duplicate_of", id);
      for (const d of deps ?? []) await sb.from("scans").update({ serial: d.serial }).eq("id", d.id);
      return json({ ok: true });
    }

    if (action !== "read" && action !== "manual") return json({ error: "Unknown action." }, 400);

    // 2. Must be checked in today (and not checked out yet)
    const { data: att } = await sb.from("attendance").select("id, check_out")
      .eq("user_id", user.id).eq("work_date", erbilDate()).maybeSingle();
    if (!att) return json({ error: "Please check in first." }, 403);
    if (att.check_out) return json({ error: "You have already checked out today." }, 403);

    // ----- manual: the worker typed the details (photo optional, AI not used) -----
    if (action === "manual") {
      const fields = cleanFields(body?.fields);
      if (!FIELDS.some((f) => fields[f])) return json({ error: "Please fill in at least one field." }, 400);
      const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
      if (!MANUAL_REASONS.includes(reason)) return json({ error: "Please choose why there is no label photo." }, 400);

      let path: string | null = null;
      if (body?.image) {
        const p = decodeJpeg(body.image);
        if (p.error) return json({ error: p.error }, p.status);
        try { path = await savePhoto(sb, user.id, p.bytes!); } catch (e) { return json({ error: (e as Error).message }, 500); }
      }
      const { data: scan, error } = await sb.from("scans")
        .insert({
          user_id: user.id, source: "manual", manual_reason: reason, image_path: path,
          ...fields, worker_values: fields, ai_raw: null, confirmed_at: new Date().toISOString(),
        })
        .select(RETURN_COLS).single();
      if (error) {
        if (path) await sb.storage.from("labels").remove([path]);
        return json({ error: "Could not save: " + error.message }, 500);
      }
      return json({ scan, ai_ok: false, pending: false });
    }

    // ----- read: photo of the label → AI → draft for the worker to check -----
    const p = decodeJpeg(body?.image);
    if (p.error) return json({ error: p.error }, p.status);
    let path: string;
    try { path = await savePhoto(sb, user.id, p.bytes!); } catch (e) { return json({ error: (e as Error).message }, 500); }

    // Read the label with AI (failure is not fatal — the worker types the details)
    let fields: Record<string, string | null> = Object.fromEntries(FIELDS.map((f) => [f, null]));
    let aiRaw: unknown = null;
    let aiOk = false;
    try {
      const r = await readLabel(p.b64!);
      fields = r.fields;
      aiRaw = r.raw;
      aiOk = true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      aiRaw = { error: msg };
      console.error("AI read failed:", msg);
    }

    // Save the draft row (the database trigger sets is_duplicate)
    const { data: scan, error } = await sb.from("scans")
      .insert({ user_id: user.id, source: "photo", image_path: path, ...fields, ai_raw: aiRaw, confirmed_at: null })
      .select(RETURN_COLS).single();
    if (error) {
      await sb.storage.from("labels").remove([path]);
      return json({ error: "Could not save the scan: " + error.message }, 500);
    }

    return json({ scan, ai_ok: aiOk, pending: true });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error. Please try again." }, 500);
  }
});
