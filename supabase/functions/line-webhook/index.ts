// AdPilot line-webhook (R633): LINE calls this when the bot joins/leaves a group, so AdPilot knows which groups it can send to.
// Secrets (Supabase > Edge Functions > Secrets): LINE_CHANNEL_SECRET, LINE_CHANNEL_TOKEN
// Deploy with JWT verification OFF (LINE cannot send a Supabase JWT). Every request is checked with the x-line-signature header.
import { createClient } from "npm:@supabase/supabase-js@2";

// New projects: prefer the sb_secret_ key (SUPABASE_SECRET_KEYS); the legacy service_role JWT may be disabled.
const KEY = (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); return o.default ?? Object.values(o)[0] ?? ""; } catch { return ""; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, KEY as string, { auth: { persistSession: false } });
const SECRET = Deno.env.get("LINE_CHANNEL_SECRET") ?? "";
const TOKEN = Deno.env.get("LINE_CHANNEL_TOKEN") ?? "";

async function sigOk(raw: string, sig: string | null) {
  if (!SECRET || !sig) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const b64 = btoa(String.fromCharCode(...mac));
  if (b64.length !== sig.length) return false;
  let d = 0;
  for (let i = 0; i < b64.length; i++) d |= b64.charCodeAt(i) ^ sig.charCodeAt(i);
  return d === 0;
}

async function summary(kind: string, id: string) {
  if (kind !== "group" || !TOKEN) return {};
  const r = await fetch("https://api.line.me/v2/bot/group/" + id + "/summary", { headers: { Authorization: "Bearer " + TOKEN } }).catch(() => null);
  if (!r || !r.ok) return {};
  const j = await r.json().catch(() => ({}));
  return { name: j.groupName ?? null, picture: j.pictureUrl ?? null };
}

Deno.serve(async (req) => {
  if (req.method === "GET") return new Response("AdPilot LINE webhook OK");
  const raw = await req.text();
  if (!(await sigOk(raw, req.headers.get("x-line-signature")))) return new Response("bad signature", { status: 401 });
  let body: { events?: Array<Record<string, any>> } = {};
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  for (const ev of body.events ?? []) {
    const src = ev.source ?? {};
    const kind = src.type === "room" ? "room" : src.type === "group" ? "group" : "";
    const id = src.groupId ?? src.roomId;
    if (!kind || !id) { console.log("skip event", ev.type, "from", src.type); continue; }
    if (ev.type === "leave") {
      await sb.from("line_groups").update({ active: false, left_at: new Date().toISOString() }).eq("id", id);
      continue;
    }
    // join, or any message in a group the bot is already in (so older groups get registered too)
    if (ev.type === "join" || ev.type === "message" || ev.type === "memberJoined") {
      const s = await summary(kind, id);
      const { error } = await sb.from("line_groups").upsert({ id, kind, active: true, left_at: null, ...s }, { onConflict: "id" });
      if (error) console.error("line_groups upsert failed:", error.message, "key set:", !!KEY);
      else console.log("group saved", kind, s.name ?? id);
    }
  }
  return new Response("ok");
});
