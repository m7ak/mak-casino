// Mak Casino pe Cloudflare Workers: servește mihai.lol/casino (pagina) + mihai.lol/casino/api/* (serverul)
import { http } from './core.mjs';

const BASE = '/casino';
const SEC = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://unpkg.com https://cdn.jsdelivr.net blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https: wss:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
};

// ---- stocare în D1 (SQLite), cu aceeași semantică „etag” ca Netlify Blobs: scrieri condiționate, fără curse ----
let tableOk = false;   // tabelul se creează o dată per instanță, dar fiecare cerere își face propriile operații pe D1
function d1Store(db) {
  const go = async () => { if (tableOk) return; await db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, e INTEGER NOT NULL)').run(); tableOk = true; };
  return {
    async getJ(k) { await go(); const r = await db.prepare('SELECT v, e FROM kv WHERE k = ?').bind(k).first(); return r ? { data: JSON.parse(r.v), etag: String(r.e) } : null; },
    async setJ(k, data, o = {}) {
      await go(); const v = JSON.stringify(data);
      let r;
      if (o.etag) r = await db.prepare('UPDATE kv SET v = ?, e = e + 1 WHERE k = ? AND e = ?').bind(v, k, +o.etag).run();
      else if (o.isNew) r = await db.prepare('INSERT INTO kv (k, v, e) VALUES (?, ?, 1) ON CONFLICT(k) DO NOTHING').bind(k, v).run();
      else r = await db.prepare('INSERT INTO kv (k, v, e) VALUES (?, ?, 1) ON CONFLICT(k) DO UPDATE SET v = excluded.v, e = kv.e + 1').bind(k, v).run();
      return (r.meta && r.meta.changes) === 1;
    },
    async list(p) { await go(); const r = await db.prepare('SELECT k FROM kv WHERE substr(k, 1, ?) = ? LIMIT 2000').bind(p.length, p).all(); return r.results.map(x => x.k); },
    // clasamentul calculat direct în SQL (rapid și ieftin la CPU)
    async lbRows() {
      await go();
      const r = await db.prepare(`SELECT json_extract(v,'$.u') AS u, json_extract(v,'$.bal') AS bal, json_extract(v,'$.esc.cur') AS esc, json_extract(v,'$.in') AS i,
        json_extract(v,'$.st.wag') AS wag, json_extract(v,'$.st.won') AS won, json_extract(v,'$.st.lost') AS lost, json_extract(v,'$.st.best') AS best, json_extract(v,'$.st.n') AS n, json_extract(v,'$.sp') AS sp
        FROM kv WHERE substr(k, 1, 2) = 'u/' LIMIT 1000`).all();
      return r.results.map(x => { const total = (x.bal || 0) + (x.esc || 0); return { u: x.u, total, profit: total - (x.i || 0), wag: x.wag || 0, won: x.won || 0, lost: x.lost || 0, best: x.best || 0, n: x.n || 0, sp: x.sp ? JSON.parse(x.sp) : [total] }; });
    },
  };
}

// credențiale TURN (Cloudflare Realtime) ca să meargă jocurile între prieteni și pe date mobile / rețele stricte
let TURN_CACHE = null;
async function turnCreds(env) {
  const H = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (!env.TURN_KEY_ID || !env.TURN_KEY_TOKEN) return new Response(JSON.stringify({ iceServers: null }), { headers: H });
  if (TURN_CACHE && TURN_CACHE.exp > Date.now()) return new Response(TURN_CACHE.body, { headers: H });
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, { method: 'POST', headers: { Authorization: 'Bearer ' + env.TURN_KEY_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }) });
    if (!r.ok) throw new Error('turn ' + r.status);
    const j = await r.json(); let list = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
    list = list.map(x => ({ ...x, urls: [].concat(x.urls).filter(u => !/:53\b/.test(u)) })).filter(x => x.urls.length);
    const body = JSON.stringify({ iceServers: list }); TURN_CACHE = { body, exp: Date.now() + 3600e3 };
    return new Response(body, { headers: H });
  } catch (e) { return new Response(JSON.stringify({ iceServers: null, err: String(e.message || e) }), { headers: H }); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === BASE) return Response.redirect(url.origin + BASE + '/' + url.search, 301);
    if (!p.startsWith(BASE + '/')) return fetch(req);                     // restul site-ului mihai.lol rămâne neatins
    if (p.startsWith(BASE + '/api/')) {
      if (p === BASE + '/api/turn') return turnCreds(env);
      const DB = env.CASINO_DB || env.DB;
      if (!DB) return new Response(JSON.stringify({ err: 'Baza de date D1 nu e legată (binding CASINO_DB)' }), { status: 500, headers: { 'content-type': 'application/json' } });
      if (p === BASE + '/api/health' || (p === BASE + '/api/lb' && url.searchParams.has('x'))) {   // diagnostic simplu, mereu 200
        const out = { binding: !!DB, which: env.CASINO_DB ? 'CASINO_DB' : env.DB ? 'DB' : null, pw: env.PW_ALG || null };
        try { const r = await DB.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").first(); out.d1 = 'ok'; out.tables = r && r.n; } catch (e) { out.d1 = 'eroare: ' + String(e && e.message || e).slice(0, 200); }
        try { await http(new Request(url.origin + BASE + '/api/lb'), d1Store(DB), env, '').then(async r => { out.lb = r.status + ' ' + (await r.text()).slice(0, 200); }); } catch (e) { out.lb = 'excepție: ' + String(e && e.message || e).slice(0, 200); }
        return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      const res = await http(req, d1Store(DB), env, req.headers.get('cf-connecting-ip') || '');
      for (const [k, v] of Object.entries(SEC)) res.headers.set(k, v);
      return res;
    }
    const a = await env.ASSETS.fetch(req);
    const res = new Response(a.body, a);
    for (const [k, v] of Object.entries(SEC)) res.headers.set(k, v);
    if ((res.headers.get('content-type') || '').includes('text/html')) res.headers.set('cache-control', 'no-cache'); // toți primesc mereu ultima versiune
    return res;
  },
};
