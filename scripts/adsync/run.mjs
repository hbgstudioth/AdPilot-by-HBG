// AdPilot hourly sync (R721). Runs on GitHub Actions every hour.
// For each account set + date range that someone opened in AdPilot during the last 3 days, it opens AdPilot in a
// headless browser with the Meta System User token, lets the page pull everything exactly like a person would,
// and saves the result to the Supabase shared cache (adcache function). People then open the page instantly.
// The token comes only from the repository secret META_SYSTEM_TOKEN. Logs never show account ids, names or data
// (this repository is public, so its Action logs are public too).
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const TOK = process.env.META_SYSTEM_TOKEN || "";
if (!TOK) { console.log("META_SYSTEM_TOKEN is not set yet: nothing to sync."); process.exit(0); }
const MAX_SETS = +(process.env.ADSYNC_MAX_SETS || 30);
const DEADLINE = Date.now() + (+(process.env.ADSYNC_MINUTES || 40)) * 60e3;
const ROOT = path.resolve(process.cwd());
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const SBU = (html.match(/const SBU='(https:\/\/[^']+)'/) || [])[1];
if (!SBU) { console.log("Supabase URL not found in index.html"); process.exit(1); }
const FN = SBU + "/functions/v1/adcache";

// ---- dates in Thailand time, same rules as liveRange() in the page
const ymd = (d) => d.toISOString().slice(0, 10);
const today = () => new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
const add = (x, n) => { const d = new Date(x + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
function range(k) {
  const t = today(), y = add(t, -1);
  if (k === "today") return { since: t, until: t };
  if (k === "yday") return { since: y, until: y };
  if (k === "7d" || k === "14d" || k === "30d") return { since: add(t, -parseInt(k)), until: y };
  if (k === "tm") return { since: t.slice(0, 8) + "01", until: t };
  if (k === "lm") { const d = new Date(t.slice(0, 8) + "01T00:00:00Z"); d.setUTCDate(0); const u = ymd(d); return { since: u.slice(0, 8) + "01", until: u }; }
  return null;
}

// ---- which sets to sync
const res = await fetch(FN + "?recent=1", { headers: { "x-fb-token": TOK } });
const j = await res.json().catch(() => ({}));
if (!res.ok) { console.log("adcache list failed:", res.status, String(j.error || "").slice(0, 120)); process.exit(res.status === 404 ? 0 : 1); }
const rows = j.rows || [];
// R755 counts only (public log): how many ad accounts the system user can read, and how many saved sets it may sync
try {
  const g = await fetch("https://graph.facebook.com/v27.0/me/adaccounts?fields=account_id&limit=500&access_token=" + encodeURIComponent(TOK)).then((x) => x.json());
  console.log(`system user can read ${Array.isArray(g.data) ? g.data.length : 0} ad account(s) · saved sets it can sync: ${rows.length}`);
} catch (e) { console.log("could not count ad accounts"); }
const byKey = new Map(rows.map((r) => [r.ckey, r]));
const G = new Map();
const day3 = Date.now() - 3 * 864e5;
for (const r of rows) {
  // R746 custom date ranges are synced too (their dates come from the cache key)
  const cm = r.rk === "custom" ? String(r.ckey || "").match(/\|(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/) : null;
  if (!r.rk || (r.rk === "custom" ? !cm || cm[1] > cm[2] || cm[2] > today() : !range(r.rk))) continue;
  const accs = (r.accs || []).map(String).sort();
  const k = accs.join(",") + "|" + (cm ? cm[1] + "_" + cm[2] : r.rk), rd = Date.parse(r.read_at) || 0;
  const g = G.get(k) || { accs, rk: r.rk, read: 0, ...(cm ? { since: cm[1], until: cm[2] } : {}) };
  g.read = Math.max(g.read, rd);
  G.set(k, g);
}
// R882 server first: every set someone opened also gets the other common date ranges, so switching range in the page
// reads the cloud copy instead of calling Meta. These extras come after the ranges people actually opened, and are
// refreshed less often (every 3 hours; finished ranges once a day).
const PRESETS = ["today", "yday", "7d", "14d", "30d", "tm", "lm"];
for (const g of [...G.values()]) {
  for (const rk of PRESETS) {
    const k = g.accs.join(",") + "|" + rk;
    if (!G.has(k)) G.set(k, { accs: g.accs, rk, read: g.read - 1, extra: true });
  }
}
const todo = [];
for (const g of G.values()) {
  if (g.read < day3) continue;
  const r = g.rk === "custom" ? { since: g.since, until: g.until } : range(g.rk), ck = g.accs.join(",") + "|" + r.since + "_" + r.until, cur = byKey.get(ck);
  const age = cur ? Date.now() - (Date.parse(cur.pulled_at) || 0) : Infinity;
  const minAge = g.rk === "yday" || g.rk === "lm" || (g.rk === "custom" && r.until < today()) ? 20 * 36e5 : 50 * 60e3; // finished days only need one pull a day
  if (g.extra && age < Math.max(minAge, 3 * 36e5)) continue;
  if (age < minAge) continue;
  todo.push({ ...g, ...r });
}
todo.sort((a, b) => (a.extra ? 1 : 0) - (b.extra ? 1 : 0) || b.read - a.read);
const run = todo.slice(0, MAX_SETS);
console.log(`sets opened in the last 3 days: ${G.size} · need a pull now: ${todo.length} · this run: ${run.length}`);
if (!run.length) process.exit(0);

// ---- serve the page locally
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(new URL(q.url, "http://x").pathname);
  if (p === "/") p = "/index.html";
  const f = path.resolve(ROOT, "." + p);
  if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(s);
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const URL0 = `http://127.0.0.1:${srv.address().port}/index.html`;

const browser = await chromium.launch();
let ok = 0, bad = 0;
for (const [i, t] of run.entries()) {
  if (Date.now() > DEADLINE) { console.log("time is up, the rest wait for the next hour"); break; }
  const t0 = Date.now();
  const ctx = await browser.newContext({ timezoneId: "Asia/Bangkok", locale: "th-TH", viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(({ tok, accs, rk, since, until }) => {
    window.__apSyncBot = { tok, accs };
    try { localStorage.setItem("ap-range", JSON.stringify(rk === "custom" ? { k: rk, since, until } : { k: rk })); } catch (e) {}
  }, { tok: TOK, accs: t.accs, rk: t.rk, since: t.since, until: t.until });
  const page = await ctx.newPage();
  let out;
  try {
    await page.goto(URL0, { waitUntil: "domcontentloaded", timeout: 60e3 });
    const left = Math.max(60e3, Math.min(20 * 60e3, DEADLINE - Date.now() + 5 * 60e3));
    const h = await page.waitForFunction(() => window.__apBotDone, null, { timeout: left, polling: 2000 });
    out = await h.jsonValue();
  } catch (e) { out = { err: /Timeout/.test(String(e)) ? "timed out" : "page error" }; }
  await ctx.close();
  const s = Math.round((Date.now() - t0) / 1e3);
  if (out && out.ok) ok++; else bad++;
  // no ids or names in the log
  console.log(`set ${i + 1}/${run.length} (${t.accs.length} account${t.accs.length > 1 ? "s" : ""}, ${t.rk}): ${out && out.ok ? "saved" : "failed: " + String(out && out.err || "unknown").replace(/\d{6,}/g, "#").slice(0, 100)} in ${s}s`);
}
await browser.close();
srv.close();
console.log(`done: ${ok} saved, ${bad} failed`);
