// AdPilot line-send (R633): sends the Ads summary card from AdPilot into a LINE group.
// Only signed-in, active AdPilot users can send. Groups must have been registered by line-webhook.
// Secrets: LINE_CHANNEL_TOKEN. Deploy with "Verify JWT with legacy secret" OFF; the function checks the user itself.
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
// New projects: prefer the sb_secret_ key (SUPABASE_SECRET_KEYS); the legacy service_role JWT may be disabled.
const KEY = (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); return o.default ?? Object.values(o)[0] ?? ""; } catch { return ""; } })() || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const sb = createClient(URL_, KEY as string, { auth: { persistSession: false } });
const TOKEN = Deno.env.get("LINE_CHANNEL_TOKEN") ?? "";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization,apikey,content-type,x-client-info", "Access-Control-Allow-Methods": "POST,OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const LINE = "https://api.line.me/v2/bot/";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u } = await sb.auth.getUser(jwt);
  const uid = u?.user?.id;
  if (!uid) return json({ error: "ต้องล็อกอิน AdPilot ก่อน" }, 401);
  // rights are checked AS THE USER (their own JWT), so this works even if the server key is misconfigured
  const ANON = Deno.env.get("SUPABASE_ANON_KEY") || (() => { try { const o = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"); return o.default ?? Object.values(o)[0] ?? ""; } catch { return ""; } })() || KEY;
  const us = createClient(URL_, ANON as string, { auth: { persistSession: false }, global: { headers: { Authorization: "Bearer " + jwt } } });
  const [ia, iv] = await Promise.all([us.rpc("is_admin"), us.rpc("is_active")]);
  if (ia.error && iv.error) return json({ error: "ตรวจสิทธิ์ไม่ได้: " + (ia.error.message || iv.error.message) }, 500);
  if (!ia.data && !iv.data) return json({ error: "บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งาน" }, 403);
  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  if (!TOKEN) return json({ error: "ยังไม่ได้ใส่ LINE_CHANNEL_TOKEN ใน Secrets" }, 500);

  if (b.action === "check" || b.action === "groups") {
    const [{ data: groups }, q, c] = await Promise.all([
      us.from("line_groups").select("id,kind,name,picture,joined_at").eq("active", true).order("joined_at", { ascending: false }),
      fetch(LINE + "message/quota", { headers: { Authorization: "Bearer " + TOKEN } }).then((r) => r.ok ? r.json() : null).catch(() => null),
      fetch(LINE + "message/quota/consumption", { headers: { Authorization: "Bearer " + TOKEN } }).then((r) => r.ok ? r.json() : null).catch(() => null),
    ]);
    if (!q) return json({ error: "LINE_CHANNEL_TOKEN ใช้ไม่ได้ ลองกด Issue ใหม่แล้ววางใน Secrets อีกครั้ง" }, 500);
    return json({ ok: true, groups: groups ?? [], quota: q?.type === "limited" ? q.value : null, used: c?.totalUsage ?? null });
  }

  if (b.action === "send") {
    const to = String(b.to ?? "");
    const msgs = Array.isArray(b.messages) ? b.messages.slice(0, 5) : [];
    if (!to || !msgs.length) return json({ error: "ไม่มีกลุ่มหรือข้อความ" }, 400);
    if (JSON.stringify(msgs).length > 60000) return json({ error: "การ์ดใหญ่เกินไป" }, 400);
    const { data: g } = await us.from("line_groups").select("id").eq("id", to).eq("active", true).maybeSingle();
    if (!g) return json({ error: "ไม่พบกลุ่มนี้ หรือบอทออกจากกลุ่มแล้ว" }, 404);
    const since = new Date(Date.now() - 36e5).toISOString();
    const { count } = await sb.from("line_log").select("id", { count: "exact", head: true }).eq("user_id", uid).gte("at", since);
    if ((count ?? 0) >= 20) return json({ error: "ส่งเกิน 20 ครั้งใน 1 ชั่วโมง รอสักครู่" }, 429);
    const r = await fetch(LINE + "message/push", { method: "POST", headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" }, body: JSON.stringify({ to, messages: msgs }) });
    const t = r.ok ? "" : await r.text();
    await sb.from("line_log").insert({ user_id: uid, group_id: to, title: String(b.title ?? "").slice(0, 200), ok: r.ok, err: t.slice(0, 500) || null });
    if (!r.ok) {
      let m = t;
      try { const j = JSON.parse(t); m = j.message + (j.details ? " · " + j.details.map((d: any) => d.property + ": " + d.message).join(", ") : ""); } catch { /* keep text */ }
      return json({ error: "LINE ไม่รับ: " + m }, 502);
    }
    return json({ ok: true });
  }
  return json({ error: "ไม่รู้จักคำสั่ง" }, 400);
});
