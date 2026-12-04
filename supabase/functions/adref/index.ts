// AdPilot adref: receives Meta Page webhooks (messages, messaging_referrals, messaging_postbacks),
// stores the ad referral of each customer, and returns them to AdPilot for Pages the caller manages.
// Secrets (Supabase > Edge Functions > Secrets): META_APP_SECRET, META_VERIFY_TOKEN
// Also stores team data (chat owner, admin list) in chat_meta, and broadcasts a tiny Realtime ping (topic chat-<pageId>) on every new message so AdPilot updates instantly.
// Deploy with JWT verification OFF (Meta cannot send a Supabase JWT).
import { createClient } from "npm:@supabase/supabase-js@2";

const GV = "https://graph.facebook.com/v27.0/";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); return o.default ?? Object.values(o)[0]; } catch { return ""; } })();
const sb = createClient(Deno.env.get("SUPABASE_URL")!, KEY as string, { auth: { persistSession: false } });
const SECRET = Deno.env.get("META_APP_SECRET") ?? "";
const VERIFY = Deno.env.get("META_VERIFY_TOKEN") ?? "";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-page-token", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function sigOk(raw: string, header: string | null) {
  if (!SECRET || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const got = header.slice(7);
  if (got.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

// Page token check, cached 10 min per token
const TOKC = new Map<string, { page: string; exp: number }>();
async function pageOfToken(tok: string) {
  const c = TOKC.get(tok);
  if (c && c.exp > Date.now()) return c.page;
  const me = await fetch(GV + "me?fields=id&access_token=" + encodeURIComponent(tok)).then((r) => r.json()).catch(() => null);
  const page = me?.id ? String(me.id) : "";
  if (page) TOKC.set(tok, { page, exp: Date.now() + 6e5 });
  return page;
}
async function ping(pages: string[], event: string) {
  if (!pages.length) return;
  await fetch(Deno.env.get("SUPABASE_URL") + "/realtime/v1/api/broadcast", {
    method: "POST", headers: { apikey: KEY as string, ...(String(KEY).startsWith("eyJ") ? { Authorization: "Bearer " + KEY } : {}), "Content-Type": "application/json" },
    body: JSON.stringify({ messages: pages.map((p) => ({ topic: "chat-" + p, event, payload: { t: Date.now() } })) }),
  }).then((r) => { if (!r.ok) r.text().then((t) => console.error("broadcast", r.status, t)); }).catch((e) => console.error("broadcast", e));
}

// Meta sends ms for most events but seconds for some (e.g. referrals)
const msTs = (t: unknown) => { const n = Number(t); return !n ? Date.now() : n < 1e11 ? n * 1000 : n; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);

  if (req.method === "GET") {
    // Meta webhook verification
    if (url.searchParams.get("hub.mode") === "subscribe") {
      return url.searchParams.get("hub.verify_token") === VERIFY && VERIFY
        ? new Response(url.searchParams.get("hub.challenge") ?? "", { headers: CORS })
        : new Response("forbidden", { status: 403, headers: CORS });
    }
    // AdPilot read: ?page_id=... with header x-page-token: <page access token>. The token must belong to that Page.
    const page = url.searchParams.get("page_id") ?? "", tok = req.headers.get("x-page-token") ?? "";
    const since = url.searchParams.get("since");
    if (!/^\d+$/.test(page) || !tok) return json({ error: "page_id and token required" }, 400);
    if ((await pageOfToken(tok)) !== page) return json({ error: "token is not for this Page" }, 403);
    if (url.searchParams.get("kind") === "meta") {
      const { data, error } = await sb.from("chat_meta").select("psid,k,v,by_name,updated_at").eq("page_id", page).limit(20000);
      if (error) return json({ error: error.message }, 500);
      return json({ data });
    }
    let q = sb.from("chat_ad_ref").select("psid,ad_id,source,type,ref,ad_title,photo_url,video_url,post_id,ts").eq("page_id", page).order("ts", { ascending: false }).limit(5000);
    if (since) q = q.gt("ts", since);
    const { data, error } = await q;
    if (error) return json({ error: error.message }, 500);
    return json({ data });
  }

  if (req.method === "POST" && req.headers.get("x-page-token")) {
    // AdPilot team data (chat owner, admin list): {page_id, psid, k, v, by}. v null = delete.
    const tok = req.headers.get("x-page-token") ?? "";
    let b: any;
    try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const page = String(b?.page_id ?? ""), psid = String(b?.psid ?? ""), k = String(b?.k ?? "");
    if (!/^\d+$/.test(page) || !psid || psid.length > 64 || !/^[a-z_]{1,20}$/.test(k)) return json({ error: "bad input" }, 400);
    if ((await pageOfToken(tok)) !== page) return json({ error: "token is not for this Page" }, 403);
    if (JSON.stringify(b.v ?? null).length > 20000) return json({ error: "too big" }, 400);
    const q = b.v == null
      ? sb.from("chat_meta").delete().match({ page_id: page, psid, k })
      : sb.from("chat_meta").upsert({ page_id: page, psid, k, v: b.v, by_name: String(b.by ?? "").slice(0, 80) || null, updated_at: new Date().toISOString() }, { onConflict: "page_id,psid,k" });
    const { error } = await q;
    if (error) return json({ error: error.message }, 500);
    await ping([page], "meta");
    return json({ ok: true });
  }

  if (req.method === "POST") {
    const raw = await req.text();
    if (!(await sigOk(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
    let body: any;
    try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
    const rows: Record<string, unknown>[] = [];
    const live = new Set<string>();
    for (const e of body.entry ?? []) {
      for (const m of [...(e.messaging ?? []), ...(e.standby ?? [])]) {
        if (m.message || m.postback || m.referral) live.add(String(e.id));
        const r = m.referral ?? m.message?.referral ?? m.postback?.referral;
        if (!r || !m.sender?.id) continue;
        const page = String(m.recipient?.id ?? e.id), psid = String(m.sender.id);
        if (psid === page) continue;
        const c = r.ads_context_data ?? {};
        rows.push({ page_id: page, psid, ad_id: r.ad_id ?? null, source: r.source ?? null, type: r.type ?? null, ref: r.ref ?? null,
          ad_title: c.ad_title ?? null, photo_url: c.photo_url ?? null, video_url: c.video_url ?? null, post_id: c.post_id ?? null,
          ts: new Date(msTs(m.timestamp)).toISOString() });
      }
    }
    // Realtime ping so open AdPilot tabs refresh the inbox at once. Payload has no customer data.
    await ping([...live], "msg");
    if (rows.length) {
      const { error } = await sb.from("chat_ad_ref").upsert(rows, { onConflict: "page_id,psid,ts" });
      if (error) console.error("insert", error.message);
    }
    return new Response("EVENT_RECEIVED", { headers: CORS });
  }
  return new Response("method not allowed", { status: 405, headers: CORS });
});
