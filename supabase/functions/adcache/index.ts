// AdPilot adcache: shared cache of the processed ad data (one compressed snapshot per account set + date range).
// AdPilot reads a snapshot from here first, so a new device, a new date range or another teammate opens in seconds
// instead of waiting for hundreds of Meta calls. After every complete pull AdPilot saves the snapshot back.
// Every call needs header x-fb-token: the person's own Facebook user token. The function asks Facebook which ad
// accounts that token can see, and only serves or saves a snapshot when the token can see EVERY account in it.
// Table: supabase/ad_cache.sql. Deploy with JWT verification OFF (the code checks the Facebook token itself).
import { createClient } from "npm:@supabase/supabase-js@2";

const GV = "https://graph.facebook.com/v27.0/";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); return o.default ?? Object.values(o)[0]; } catch { return ""; } })();
const sb = createClient(Deno.env.get("SUPABASE_URL")!, KEY as string, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-fb-token", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const MAX = 25 * 1024 * 1024; // largest snapshot accepted (compressed, base64)

// token -> ad account ids it can read (cached 10 minutes per function instance)
const TOKC = new Map<string, { ids: Set<string>; exp: number }>();
async function accountsOf(tok: string) {
  const c = TOKC.get(tok);
  if (c && c.exp > Date.now()) return c.ids;
  const ids = new Set<string>();
  let url: string | null = GV + "me/adaccounts?fields=account_id&limit=500&access_token=" + encodeURIComponent(tok);
  for (let i = 0; url && i < 10; i++) {
    const r: any = await fetch(url).then((x) => x.json()).catch(() => null);
    if (!r || r.error || !Array.isArray(r.data)) break;
    for (const a of r.data) if (a?.account_id) ids.add(String(a.account_id));
    url = r.paging?.next ?? null;
  }
  if (ids.size) TOKC.set(tok, { ids, exp: Date.now() + 6e5 });
  return ids;
}
const day = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : "";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const tok = req.headers.get("x-fb-token") ?? "";
  let b: any = {};
  if (req.method === "POST") {
    const len = Number(req.headers.get("content-length") ?? 0);
    if (len > MAX + 4096) return json({ error: "too large" }, 413);
    try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  }
  const accs = String(url.searchParams.get("accs") ?? b.accs ?? "").split(",").map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).sort();
  const since = day(url.searchParams.get("since") ?? b.since), until = day(url.searchParams.get("until") ?? b.until);
  if (!tok || !accs.length || accs.length > 60 || !since || !until) return json({ error: "token, accs, since and until required" }, 400);
  const mine = await accountsOf(tok);
  if (!mine.size) return json({ error: "Facebook token not valid" }, 401);
  if (!accs.every((a) => mine.has(a))) return json({ error: "token cannot see every account" }, 403);
  const ckey = accs.join(",") + "|" + since + "_" + until;

  if (req.method === "GET") {
    const { data, error } = await sb.from("ad_cache").select("blob,pulled_at").eq("ckey", ckey).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!data) return json({ miss: 1 });
    sb.from("ad_cache").update({ read_at: new Date().toISOString() }).eq("ckey", ckey).then(() => {}, () => {});
    return json({ t: data.pulled_at, blob: data.blob });
  }

  if (req.method === "POST") {
    const blob = typeof b.blob === "string" ? b.blob : "";
    if (!blob || blob.length > MAX || !/^[A-Za-z0-9+/=]+$/.test(blob.slice(0, 200))) return json({ error: "blob required" }, 400);
    const now = new Date().toISOString();
    const { error } = await sb.from("ad_cache").upsert({ ckey, accs, since, until, blob, bytes: blob.length, pulled_at: now, read_at: now });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: 1, t: now });
  }
  return json({ error: "method" }, 405);
});
