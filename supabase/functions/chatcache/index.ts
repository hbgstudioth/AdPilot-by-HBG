// AdPilot chatcache: shared cache for the chat report.
// AdPilot reads saved chats from here first, asks Facebook only for chats that changed, then saves them back.
// Every call needs header x-page-token: a Page access token of that Page (checked with Facebook), so only people who manage the Page can read or write its chats.
// Tables: supabase/chat_cache.sql. Deploy with JWT verification OFF (the code checks the Page token itself).
import { createClient } from "npm:@supabase/supabase-js@2";

const GV = "https://graph.facebook.com/v27.0/";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); return o.default ?? Object.values(o)[0]; } catch { return ""; } })();
const sb = createClient(Deno.env.get("SUPABASE_URL")!, KEY as string, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-page-token", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const TOKC = new Map<string, { page: string; exp: number }>();
async function pageOfToken(tok: string) {
  const c = TOKC.get(tok);
  if (c && c.exp > Date.now()) return c.page;
  const me = await fetch(GV + "me?fields=id&access_token=" + encodeURIComponent(tok)).then((r) => r.json()).catch(() => null);
  const page = me?.id ? String(me.id) : "";
  if (page) TOKC.set(tok, { page, exp: Date.now() + 6e5 });
  return page;
}
const iso = (v: unknown) => { const d = new Date(String(v ?? "")); return isNaN(+d) ? null : d.toISOString(); };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const tok = req.headers.get("x-page-token") ?? "";
  let b: any = {};
  if (req.method === "POST") { try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); } }
  const page = String(url.searchParams.get("page_id") ?? b.page_id ?? "");
  if (!/^\d+$/.test(page) || !tok) return json({ error: "page_id and token required" }, 400);
  if ((await pageOfToken(tok)) !== page) return json({ error: "token is not for this Page" }, 403);

  // List: chats updated since ?since, newest first, plus the complete range
  if (req.method === "GET") {
    const since = iso(url.searchParams.get("since"));
    if (!since) return json({ error: "since required" }, 400);
    const { data: cov } = await sb.from("chat_cache_cov").select("cov_from,cov_to").eq("page_id", page).maybeSingle();
    const list: unknown[] = [];
    for (let from = 0; from < 30000; from += 1000) {
      const { data, error } = await sb.from("chat_cache").select("conv_id,u,raw,is_full,n:msgs->>0")
        .eq("page_id", page).gte("u", since).order("u", { ascending: false }).range(from, from + 999);
      if (error) return json({ error: error.message }, 500);
      for (const r of data ?? []) list.push([r.raw, r.is_full, r.n != null]);
      if (!data || data.length < 1000) break;
    }
    return json({ cov: cov ? { from: cov.cov_from, to: cov.cov_to } : null, list });
  }

  if (req.method === "POST" && b.kind === "get") {
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 300);
    if (!ids.length) return json({ data: [] });
    const { data, error } = await sb.from("chat_cache").select("conv_id,u,full:is_full,msgs").eq("page_id", page).in("conv_id", ids);
    if (error) return json({ error: error.message }, 500);
    return json({ data });
  }

  if (req.method === "POST" && b.kind === "put") {
    const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 200).map((r: any) => {
      const u = iso(r?.raw?.updated_time);
      if (!u || !r.raw?.id) return null;
      const msgs = (Array.isArray(r.msgs) ? r.msgs : []).slice(-2000).map((m: any) => {
        const o: Record<string, unknown> = { t: +m.t || 0, c: !!m.c, text: String(m.text ?? "").slice(0, 500) };
        if (m.img) o.img = +m.img || 1;
        return o;
      });
      return { page_id: page, conv_id: String(r.raw.id), u, raw: r.raw, is_full: !!r.full, msgs, saved_at: new Date().toISOString() };
    }).filter(Boolean);
    if (rows.length) {
      const { error } = await sb.from("chat_cache").upsert(rows, { onConflict: "page_id,conv_id" });
      if (error) return json({ error: error.message }, 500);
    }
    // complete range: the caller listed every chat updated in [from, to] from Facebook
    const cf = iso(b.cov?.from), ct = iso(b.cov?.to);
    if (cf && ct && cf <= ct) {
      const { data: old } = await sb.from("chat_cache_cov").select("cov_from,cov_to").eq("page_id", page).maybeSingle();
      let from = cf, to = ct;
      if (old && new Date(cf) <= new Date(old.cov_to) && new Date(ct) >= new Date(old.cov_from)) {
        from = new Date(Math.min(+new Date(cf), +new Date(old.cov_from))).toISOString();
        to = new Date(Math.max(+new Date(ct), +new Date(old.cov_to))).toISOString();
      } else if (old && new Date(ct) < new Date(old.cov_to)) { return json({ ok: true, n: rows.length }); }
      const { error } = await sb.from("chat_cache_cov").upsert({ page_id: page, cov_from: from, cov_to: to, updated_at: new Date().toISOString() }, { onConflict: "page_id" });
      if (error) return json({ error: error.message }, 500);
    }
    return json({ ok: true, n: rows.length });
  }
  return json({ error: "method not allowed" }, 405);
});
