// AdPilot capi-send: sends chat lead stages and orders to Meta (Conversions API for Business Messaging).
// AdPilot calls it when someone confirms "ส่งให้ Meta" in the chat box. The customer sees nothing in the chat.
// Every call needs header x-page-token: a Page access token of that Page (checked with Facebook), so only people who manage the Page can send its events.
// Secret: META_CAPI_TOKEN = a System User token that can write to the dataset(s). Set it yourself in Supabase > Edge Functions > Secrets. Never put it in the web page.
// Deploy with JWT verification OFF (the code checks the Page token itself). Guide: supabase/CAPI-setup.md
const GV = "https://graph.facebook.com/v27.0/";
const CAPI = Deno.env.get("META_CAPI_TOKEN") ?? "";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-page-token", "Access-Control-Allow-Methods": "POST,OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const EVENTS = new Set(["LeadSubmitted", "QualifiedLead", "Purchase"]);

const TOKC = new Map<string, { page: string; exp: number }>();
async function pageOfToken(tok: string) {
  const c = TOKC.get(tok);
  if (c && c.exp > Date.now()) return c.page;
  const me = await fetch(GV + "me?fields=id&access_token=" + encodeURIComponent(tok)).then((r) => r.json()).catch(() => null);
  const page = me?.id ? String(me.id) : "";
  if (page) TOKC.set(tok, { page, exp: Date.now() + 6e5 });
  return page;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!CAPI) return json({ error: "ยังไม่ได้ตั้ง Secret META_CAPI_TOKEN ใน Supabase" }, 500);
  let b: any = {};
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const page = String(b.page_id ?? ""), ds = String(b.dataset_id ?? ""), psid = String(b.psid ?? ""), ev = String(b.event_name ?? "");
  if (!/^\d+$/.test(page) || !/^\d+$/.test(ds) || !/^\d+$/.test(psid)) return json({ error: "page_id, dataset_id and psid required" }, 400);
  if (!EVENTS.has(ev)) return json({ error: "event not allowed" }, 400);
  const tok = req.headers.get("x-page-token") ?? "";
  if (!tok || (await pageOfToken(tok)) !== page) return json({ error: "token is not for this Page" }, 403);

  const now = Math.floor(Date.now() / 1000);
  const t = Math.min(now, Math.max(now - 7 * 86400 + 60, Number(b.event_time) || now));
  const e: any = {
    event_name: ev, event_time: t, action_source: "business_messaging", messaging_channel: "messenger",
    user_data: { page_id: page, page_scoped_user_id: psid },
  };
  if (b.event_id) e.event_id = String(b.event_id).slice(0, 100);
  const v = Number(b.value);
  if (ev === "Purchase") {
    if (!(v > 0)) return json({ error: "value required for Purchase" }, 400);
    e.custom_data = { value: v, currency: String(b.currency || "THB").slice(0, 3).toUpperCase() };
  }
  const body: any = { data: [e] };
  if (b.test_event_code) body.test_event_code = String(b.test_event_code).slice(0, 40);
  const r = await fetch(GV + ds + "/events?access_token=" + encodeURIComponent(CAPI), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) return json({ error: j.error?.error_user_msg || j.error?.message || ("Meta HTTP " + r.status) }, 502);
  return json({ ok: true, received: j.events_received ?? null });
});
