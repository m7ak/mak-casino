// Mak Casino · logica de server (autoritară pentru bani). Independentă de platformă:
// primește un adaptor de stocare { getJ(key) -> {data, etag}|null, setJ(key, data, {etag, isNew}) -> bool, list(prefix) -> [keys] }.
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';

export const ECON = {
  START: 100000, DAILY: 100000, DAILY_MS: 24 * 3600 * 1000,
  SOLO_MIN: 10, SOLO_MAX: 1e20, MAX_WIN: 1e21,          // poți paria oricât ai în cont
  TABLE_DAY_CAP: 500000000,          // profit maxim / zi din mesele multiplayer „vs casă” (anti-trișat)
  EDGE: 0.03,
};
// promo: doar hash-ul codului stă în cod, nu codul în clar
const PROMOS = { '74a374e64655a10d42d492bf799638890a8c842681a6df06f6802026acfb731f': { amt: 100000, once: false }, 'd4c2edd1a4010ee56e7b9a298879f681c034d987044f61af1e437f1126a186d7': { amt: 20000, once: true } , '0d8caaa5505700c1a1fbd3720dad524fe97b77e51005e8d2bb4bce8f7cad6fc9': { amt: 100000000, once: false }, '47a76df0c17da0b2318e0cd6bf8630680bae5c911f4fdbb86fce435a53642f27': { amt: 100000000000, once: false } };
const PL_X = '47a76df0c17da0b2318e0cd6bf8630680bae5c911f4fdbb86fce435a53642f27';
const PROMO_SALT = 'mak-casino-promo-v1';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
export const promoHash = code => sha(PROMO_SALT + ':' + String(code).trim().toLowerCase());

// ---------- investiții: cumperi active care aduc bani pe oră ----------
export const INV = [
  // afaceri
  { id: 'chiosc', c: 'biz', n: 'Chioșc de ziare', p: 25000, r: 1000 },
  { id: 'spalatorie', c: 'biz', n: 'Spălătorie auto', p: 150000, r: 5500 },
  { id: 'fastfood', c: 'biz', n: 'Fast-food', p: 600000, r: 20000 },
  { id: 'benzinarie', c: 'biz', n: 'Benzinărie', p: 2500000, r: 80000 },
  { id: 'club', c: 'biz', n: 'Club de noapte', p: 10000000, r: 300000 },
  { id: 'cazinou', c: 'biz', n: 'Cazinou', p: 50000000, r: 1400000 },
  // imobiliare (închiriate)
  { id: 'garsoniera', c: 're', n: 'Garsonieră', p: 60000, r: 2200 },
  { id: 'apartament', c: 're', n: 'Apartament 3 camere', p: 250000, r: 8500 },
  { id: 'casa', c: 're', n: 'Casă cu curte', p: 1000000, r: 32000 },
  { id: 'vila', c: 're', n: 'Vilă cu piscină', p: 5000000, r: 150000 },
  { id: 'hotel', c: 're', n: 'Hotel de 5 stele', p: 25000000, r: 720000 },
  { id: 'zgarie', c: 're', n: 'Zgârie-nori', p: 200000000, r: 5500000 },
  // speciale
  { id: 'mining', c: 'sp', n: 'Fermă de mining crypto', p: 400000, r: 15000 },
  { id: 'iaht', c: 'sp', n: 'Iaht de închiriat', p: 15000000, r: 430000 },
  { id: 'aur', c: 'sp', n: 'Mină de aur', p: 75000000, r: 2200000 },
  { id: 'insula', c: 'sp', n: 'Insulă privată', p: 1000000000, r: 27000000 },
];
const INV_MAX = 50, INV_GROW = 1.12, INV_CAP_H = 24, INV_SELL = 0.6;
const invPrice = (it, owned) => Math.round(it.p * Math.pow(INV_GROW, owned));
function invState(u) { return u.inv || (u.inv = { o: {}, t: now(), acc: 0 }); }
function invRate(u) { const I = invState(u); return INV.reduce((a, it) => a + (I.o[it.id] || 0) * it.r, 0); }
// banii se strâng în „seif” până la 24h de venit; la orice schimbare se socotește ce s-a strâns până acum
function invTick(u) { const I = invState(u), t = now(), rate = invRate(u); I.acc = Math.min(rate * INV_CAP_H, I.acc + rate * Math.max(0, t - I.t) / 3600000); I.t = t; return I; }
function invView(u) { const I = invTick(u), rate = invRate(u); return { o: I.o, acc: Math.floor(I.acc), rate, cap: rate * INV_CAP_H, prices: Object.fromEntries(INV.map(it => [it.id, invPrice(it, I.o[it.id] || 0)])) }; }

const HIST_MAX = 400, HIST_MERGE_MS = 45000;
const now = () => Date.now();
const int = (v, lo, hi) => { const n = Math.floor(Number(v)); if (!Number.isFinite(n) || n < lo || n > hi) return null; return n; };
const rnd = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;
class E extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }

// ---------- utilitare cont ----------
const UN_RE = /^[A-Za-z0-9_.\-]{3,16}$/;
const ukey = u => 'u/' + String(u).toLowerCase();
function scrypt(p, salt) { return new Promise((res, rej) => crypto.scrypt(p, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(k.toString('hex')))); }
function pbkdf2(p, salt, it) { return new Promise((res, rej) => crypto.pbkdf2(p, salt, it, 32, 'sha256', (e, k) => e ? rej(e) : res(k.toString('hex')))); }
function hashPw(p, salt, alg) { const m = /^pbkdf2-(\d+)$/.exec(alg || ''); return m ? pbkdf2(p, salt, Math.max(1000, +m[1])) : scrypt(p, salt); }
function b64u(b) { return Buffer.from(b).toString('base64url'); }

async function secret(S, env) {
  if (env.CASINO_SECRET && env.CASINO_SECRET.length >= 24) return env.CASINO_SECRET;
  let r = await S.getJ('cfg/secret');
  if (r) return r.data.s;
  const s = crypto.randomBytes(32).toString('hex');
  await S.setJ('cfg/secret', { s }, { isNew: true });
  r = await S.getJ('cfg/secret');
  return r.data.s;
}
async function signToken(S, env, u) {
  const body = b64u(JSON.stringify({ k: u.k, tv: u.tv, exp: now() + 30 * 24 * 3600 * 1000 }));
  const sig = crypto.createHmac('sha256', await secret(S, env)).update(body).digest('base64url');
  return body + '.' + sig;
}
async function readToken(S, env, tok) {
  if (typeof tok !== 'string' || tok.length > 600 || !tok.includes('.')) return null;
  const [body, sig] = tok.split('.');
  const want = crypto.createHmac('sha256', await secret(S, env)).update(body).digest('base64url');
  const a = Buffer.from(sig || ''), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); if (!p.k || p.exp < now()) return null; return p; } catch { return null; }
}

// ---------- tranzacție optimistă pe documentul userului ----------
async function tx(S, key, fn) {
  for (let i = 0; i < 6; i++) {
    const r = await S.getJ(key);
    if (!r) throw new E('Cont inexistent', 401);
    const doc = r.data;
    const out = await fn(doc);
    if (out && out.noWrite) return out;
    if (await S.setJ(key, doc, { etag: r.etag })) return out;
    await new Promise(z => setTimeout(z, 30 + Math.random() * 80));
  }
  throw new E('Server ocupat, încearcă din nou', 503);
}
async function poolAdd(S, key, delta) {
  for (let i = 0; i < 6; i++) {
    const r = await S.getJ('p/' + key);
    const d = r ? r.data : { sum: 0 };
    d.sum = Math.max(0, (d.sum || 0) + delta); d.t = now();
    if (await S.setJ('p/' + key, d, r ? { etag: r.etag } : { isNew: true })) return d.sum;
  }
  return null;
}
async function poolGet(S, key) { const r = await S.getJ('p/' + key); return r ? r.data.sum || 0 : 0; }

const total = u => u.bal + (u.esc ? u.esc.cur : 0);
function pushHist(u) {
  const t = now(), v = total(u), h = u.hist || (u.hist = []);
  if (h.length && t - h[h.length - 1][0] < HIST_MERGE_MS && h.length > 1) h[h.length - 1] = [t, v]; else h.push([t, v]);
  if (h.length > HIST_MAX) h.splice(0, h.length - HIST_MAX);
  const sp = [], step = Math.max(1, Math.floor(h.length / 32)); for (let i = 0; i < h.length; i += step) sp.push(h[i][1]); sp.push(h[h.length - 1][1]); u.sp = sp;
}
function stat(u, stake, payout) {
  const s = u.st || (u.st = { wag: 0, won: 0, lost: 0, best: 0, n: 0 });
  s.wag += stake; s.n++;
  if (payout > stake) { s.won += payout - stake; s.best = Math.max(s.best, payout - stake); } else s.lost += stake - payout;
}
function dayKey(t = now()) { return Math.floor(t / 86400000); }

function settleTable(u, cur) {
  const e = u.esc; if (!e) return null;
  const pay = Math.max(0, Math.floor(cur));
  u.bal += pay;
  const tp = u.tp && u.tp.d === dayKey() ? u.tp : (u.tp = { d: dayKey(), p: 0 });
  if (pay > e.amt) tp.p += pay - e.amt;
  const s = u.st || (u.st = { wag: 0, won: 0, lost: 0, best: 0, n: 0 });
  if (pay !== e.amt) { s.n++; if (pay > e.amt) { s.won += pay - e.amt; s.best = Math.max(s.best, pay - e.amt); } else s.lost += e.amt - pay; }
  const key = e.key, pvp = e.pvp;
  u.esc = null; pushHist(u);
  return { pay, key, pvp };
}
function tableCap(u, e, cur, pool, hb) {
  const tp = u.tp && u.tp.d === dayKey() ? u.tp.p : 0;
  let maxGain = Math.max(0, ECON.TABLE_DAY_CAP - tp);
  if (e.pvp && !hb) maxGain = Math.min(maxGain, Math.max(0, pool - e.amt)); // cu roboți la masă, câștigul vine de la casă (plafon zilnic)
  return Math.min(Math.max(0, Math.floor(cur)), e.amt + maxGain);
}
function staleCheck(u) {
  if (u.esc && now() - u.esc.ts > 2 * 60 * 1000) return settleTable(u, u.esc.cur);
  return null;
}

function meView(u) {
  const g = u.g ? gameView(u.g, false) : null;
  return { inv: u.inv ? (() => { const r = invRate(u); return { rate: r }; })() : { rate: 0 }, u: u.u, bal: u.bal, esc: u.esc ? { key: u.esc.key, cur: u.esc.cur } : null, total: total(u), daily: Math.max(0, (u.dl || 0) + ECON.DAILY_MS - now()), st: u.st, g, econ: { min: ECON.SOLO_MIN, max: ECON.SOLO_MAX, maxWin: ECON.MAX_WIN } };
}

// ---------- jocuri solo ----------
const CRASH_K = 0.12;                    // m(t) = e^(k·t)
const crashM = ms => Math.exp(CRASH_K * Math.max(0, ms) / 1000);
const crashT = m => Math.log(m) / CRASH_K * 1000;
function crashPoint() { const r = rnd(); const cp = Math.floor(100 * (1 - ECON.EDGE) / (1 - r)) / 100; return Math.min(1000, Math.max(1, cp)); }
export function minesMult(k, m) { let x = 1 - ECON.EDGE; for (let i = 0; i < k; i++) x *= (25 - i) / (25 - m - i); return Math.floor(x * 100) / 100; }
export const CHICKEN = { easy: { p: 0.04, n: 24 }, med: { p: 0.1, n: 22 }, hard: { p: 0.2, n: 20 }, hardcore: { p: 0.34, n: 15 } };
export function chickenMult(k, d) { return k <= 0 ? 1 : Math.floor((1 - ECON.EDGE) / Math.pow(1 - CHICKEN[d].p, k) * 100) / 100; }
// plinko: tabele simetrice, normalizate la RTP 97%
const PL_BASE = {
  8: { low: [5.6, 2.1, 1.1, 1, 0.5], med: [13, 3, 1.3, 0.7, 0.4], high: [29, 4, 1.5, 0.3, 0.2] },
  12: { low: [10, 3, 1.6, 1.4, 1.1, 1, 0.5], med: [33, 11, 4, 2, 1.1, 0.6, 0.3], high: [170, 24, 8.1, 2, 0.7, 0.2, 0.2] },
  16: { low: [16, 9, 2, 1.4, 1.4, 1.2, 1.1, 1, 0.5], med: [110, 41, 10, 5, 3, 1.5, 1, 0.5, 0.3], high: [1000, 130, 26, 9, 4, 2, 0.2, 0.2, 0.2] },
};
const binom = n => { const r = [1]; for (let k = 1; k <= n; k++) r.push(r[k - 1] * (n - k + 1) / k); return r.map(x => x / 2 ** n); };
export function plinkoTable(rows, risk) {
  const h = PL_BASE[rows][risk], m = h.concat(h.slice(0, -1).reverse());
  const p = binom(rows); let rtp = 0; m.forEach((x, i) => rtp += x * p[i]);
  const sc = (1 - ECON.EDGE) / rtp;
  const nice = x => x >= 100 ? Math.round(x) : x >= 10 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100;
  return m.map(x => nice(x * sc));
}
const PL_ROWS = [8, 12, 16], PL_RISK = ['low', 'med', 'high'];

function gameView(g, reveal) {
  if (g.t === 'mines') return { t: 'mines', amt: g.amt, n: g.n, open: g.open, mult: minesMult(g.open.length, g.n), next: minesMult(g.open.length + 1, g.n), mines: reveal ? g.mines : undefined };
  if (g.t === 'chicken') return { t: 'chicken', amt: g.amt, d: g.d, k: g.k, mult: chickenMult(g.k, g.d), next: chickenMult(g.k + 1, g.d), n: CHICKEN[g.d].n, dead: reveal ? g.dead : undefined };
  if (g.t === 'crash') return { t: 'crash', amt: g.amt, t0: g.t0, auto: g.auto, srv: now() };
  return null;
}
const GNAME = { crash: 'Crash', mines: 'Mines', chicken: 'Chicken Cross' };
const betErr = (v, per) => { const n = Number(v); return new E(Number.isFinite(n) && n > ECON.SOLO_MAX ? `Miza maximă e $${ECON.SOLO_MAX.toLocaleString('en-US')}${per ? ' pe bilă' : ''}` : `Miza minimă e $${ECON.SOLO_MIN}${per ? ' pe bilă' : ''}`); };
const gameBusy = g => `Ai un joc ${GNAME[g.t] || g.t} neterminat. Termină-l întâi.`;
function checkBet(u, amt, maxMult) {
  const a = int(amt, ECON.SOLO_MIN, ECON.SOLO_MAX);
  if (a == null) throw betErr(amt);
  if (u.bal < a) throw new E(u.esc ? 'Fonduri insuficiente' : 'Fonduri insuficiente');
  return a;
}
function payWin(u, stake, mult) { const pay = Math.min(ECON.MAX_WIN, Math.floor(stake * mult)); u.bal += pay; stat(u, stake, pay); pushHist(u); return pay; }
function crashResolve(u, t, cashing) {
  const g = u.g; if (!g || g.t !== 'crash') return null;
  const el = t - g.t0, m = crashM(el), tc = crashT(g.cp);
  if (g.auto && g.auto <= g.cp && el >= crashT(g.auto)) { const pay = payWin(u, g.amt, g.auto); u.g = null; return { done: 1, win: pay, m: g.auto, cp: g.cp, crashed: el >= tc }; }
  if (el >= tc) { stat(u, g.amt, 0); pushHist(u); u.g = null; return { done: 1, win: 0, cp: g.cp, crashed: 1 }; }
  if (cashing) {
    if (el < 0) throw new E('Runda n-a pornit încă');
    const mm = Math.floor(m * 100) / 100; const pay = payWin(u, g.amt, mm); u.g = null; return { done: 1, win: pay, m: mm, cp: g.cp, crashed: 0 };
  }
  return { done: 0, m: Math.floor(m * 100) / 100 };
}

// ---------- rute ----------
export async function handle(route, method, body, ctx) {
  const { S, env, ip } = ctx;
  const auth = async () => {
    const p = await readToken(S, env, ctx.token);
    if (!p) throw new E('Sesiune expirată, intră din nou în cont', 401);
    return p;
  };
  // dacă jucătorul nu mai e la masă (client fără _tk = cheia mesei), banii de la masă se întorc automat în sold
  const withUser = async fn => {
    const p = await auth(); let pend = null;
    const out = await tx(S, 'u/' + p.k, async u => {
      pend = null;
      if (u.tv !== p.tv) throw new E('Sesiune expirată', 401);
      let s = staleCheck(u);
      if (!s && u.esc && !route.startsWith('table/') && String(body._tk || '') !== u.esc.key) s = settleTable(u, u.esc.cur);
      if (s && s.pvp) pend = [s.key, -s.pay];
      if (u.g && u.g.t === 'crash' && route !== 'crash/poll' && route !== 'crash/cash') crashResolve(u, now(), false);
      return fn(u);
    });
    if (pend) { try { await poolAdd(S, pend[0], pend[1]); } catch (e) { } }
    return out;
  };

  switch (route) {
    case 'turn': return { iceServers: null };
    case 'signup': {
      const un = String(body.u || '').trim(), pw = String(body.p || '');
      if (!UN_RE.test(un)) throw new E('Username: 3–16 caractere (litere, cifre, _ . -)');
      if (pw.length < 6 || pw.length > 72) throw new E('Parola trebuie să aibă 6–72 de caractere');
      // limită de conturi noi pe IP
      if (ip) { const ik = 'ip/' + sha('ip:' + ip).slice(0, 32); const r = await S.getJ(ik); const d = r && r.data.d === dayKey() ? r.data : { d: dayKey(), n: 0 }; if (d.n >= 5) throw new E('Prea multe conturi create de pe această rețea azi', 429); d.n++; await S.setJ(ik, d, r ? { etag: r.etag } : { isNew: true }); }
      const salt = crypto.randomBytes(16).toString('hex');
      const alg = env.PW_ALG || 'scrypt';
      const u = { u: un, k: un.toLowerCase(), salt, alg, ph: await hashPw(pw, salt, alg), tv: 1, bal: ECON.START, in: ECON.START, esc: null, dl: 0, pc: [], st: { wag: 0, won: 0, lost: 0, best: 0, n: 0 }, hist: [], g: null, cr: now() };
      pushHist(u);
      const ok = await S.setJ(ukey(un), u, { isNew: true });
      if (!ok) throw new E('Acest username este deja folosit', 409);
      return { token: await signToken(S, env, u), me: meView(u) };
    }
    case 'login': {
      const un = String(body.u || '').trim(), pw = String(body.p || '');
      if (!UN_RE.test(un) || !pw) throw new E('Username sau parolă greșită', 401);
      const r = await S.getJ(ukey(un));
      if (!r) { await hashPw(pw, 'x'.repeat(32), env.PW_ALG); throw new E('Username sau parolă greșită', 401); }
      const u = r.data;
      if (u.lf && u.lf.until > now()) throw new E('Prea multe încercări. Așteaptă câteva minute.', 429);
      const h = await hashPw(pw, u.salt, u.alg || 'scrypt');
      if (!crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(u.ph, 'hex'))) {
        await tx(S, ukey(un), d => { const lf = d.lf || { n: 0, until: 0 }; lf.n++; if (lf.n >= 6) { lf.until = now() + 5 * 60000; lf.n = 0; } d.lf = lf; });
        throw new E('Username sau parolă greșită', 401);
      }
      const out = await tx(S, ukey(un), d => { d.lf = null; staleCheck(d); return { me: meView(d), d }; });
      return { token: await signToken(S, env, out.d), me: out.me };
    }
    case 'me': return withUser(u => ({ me: meView(u) }));
    case 'reset': { const out = await withUser(u => {
      if (u.g) { if (u.g.t === 'crash') crashResolve(u, now(), false); u.g = null; }
      const RB = 10000;
      u.bal = RB; u.in = RB; u.rs = (u.rs || 0) + 1;
      u.st = { wag: 0, won: 0, lost: 0, best: 0, n: 0 }; u.hist = []; delete u.sp; pushHist(u);
      return { me: meView(u) };
    }); try { await S.setJ('lb/cache', { t: 0 }, {}); } catch (e) { } return out; }
    case 'daily': return withUser(u => {
      if (now() - (u.dl || 0) < ECON.DAILY_MS) throw new E('Bonusul zilnic nu e gata încă');
      u.dl = now(); u.bal += ECON.DAILY; u.in += ECON.DAILY; pushHist(u);
      return { me: meView(u), got: ECON.DAILY };
    });
    case 'promo': return withUser(u => {
      const h = promoHash(body.code || '');
      const P = PROMOS[h];
      if (!P || String(body.code || '').length > 40) throw new E('Cod invalid');
      u.pc = u.pc || [];
      if (P.once && u.pc.includes(h.slice(0, 16))) throw new E('Ai folosit deja acest cod');
      if (P.once) u.pc.push(h.slice(0, 16));
      const amt = P.amt; u.bal += amt; u.in += amt; pushHist(u);
      return { me: meView(u), got: amt };
    });
    case 'lb': {
      const c = await S.getJ('lb/cache');
      if (c && now() - c.data.t < 20000) return c.data;
      let rows = [];
      if (S.lbRows) rows = await S.lbRows();
      else {
        const keys = await S.list('u/');
        for (const k of keys.slice(0, 1000)) {
          const r = await S.getJ(k); if (!r) continue; const u = r.data;
          rows.push({ u: u.u, total: total(u), profit: total(u) - u.in, wag: u.st?.wag || 0, won: u.st?.won || 0, lost: u.st?.lost || 0, best: u.st?.best || 0, n: u.st?.n || 0, sp: u.sp || (u.hist || []).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 32)) === 0).map(p => p[1]) });
        }
      }
      rows.sort((a, b) => b.total - a.total);
      const data = { t: now(), rows: rows.slice(0, 200) };
      await S.setJ('lb/cache', data, {});
      return data;
    }
    case 'user': {
      const un = String(body.u || ''); if (!UN_RE.test(un)) throw new E('User invalid');
      const r = await S.getJ(ukey(un)); if (!r) throw new E('User inexistent', 404);
      const u = r.data;
      return { u: u.u, hist: u.hist || [], st: u.st, total: total(u), profit: total(u) - u.in, cr: u.cr };
    }

    // ---- INVESTIȚII ----
    case 'inv': return withUser(u => ({ cat: INV, maxN: INV_MAX, capH: INV_CAP_H, sell: INV_SELL, inv: invView(u), me: meView(u) }));
    case 'inv/buy': return withUser(u => {
      const it = INV.find(x => x.id === String(body.id)); if (!it) throw new E('Investiție inexistentă');
      const q = int(body.q ?? 1, 1, INV_MAX); if (q == null) throw new E('Cantitate invalidă');
      const I = invTick(u); let own = I.o[it.id] || 0;
      if (own + q > INV_MAX) throw new E(`Poți avea maxim ${INV_MAX} × ${it.n}`);
      let cost = 0; for (let k = 0; k < q; k++) cost += invPrice(it, own + k);
      if (cost > u.bal) throw new E(u.esc ? 'Fonduri insuficiente' : `Îți trebuie ${cost.toLocaleString('en-US')} $`);
      u.bal -= cost; I.o[it.id] = own + q; pushHist(u);
      return { inv: invView(u), me: meView(u), cost };
    });
    case 'inv/sell': return withUser(u => {
      const it = INV.find(x => x.id === String(body.id)); if (!it) throw new E('Investiție inexistentă');
      const I = invTick(u), own = I.o[it.id] || 0; if (!own) throw new E('Nu deții așa ceva');
      const got = Math.floor(invPrice(it, own - 1) * INV_SELL);
      I.o[it.id] = own - 1; if (!I.o[it.id]) delete I.o[it.id];
      I.acc = Math.min(I.acc, invRate(u) * INV_CAP_H);
      u.bal += got; pushHist(u);
      return { inv: invView(u), me: meView(u), got };
    });
    case 'inv/collect': return withUser(u => {
      const I = invTick(u), got = Math.floor(I.acc);
      if (got < 1) throw new E('Încă nu s-a strâns nimic');
      I.acc -= got; u.bal += got; (u.st || (u.st = { wag: 0, won: 0, lost: 0, best: 0, n: 0 })).inc = (u.st.inc || 0) + got; pushHist(u);
      return { inv: invView(u), me: meView(u), got };
    });

    // ---- CRASH ----
    case 'crash/bet': return withUser(u => {
      if (u.g && u.g.t === 'crash') crashResolve(u, now(), false);
      if (u.g) throw new E(gameBusy(u.g));
      const amt = checkBet(u, body.amt);
      let auto = body.auto ? Number(body.auto) : 0;
      if (auto) { if (!(auto >= 1.01 && auto <= 1000)) throw new E('Auto cash-out între 1.01× și 1000×'); auto = Math.floor(auto * 100) / 100; }
      u.bal -= amt;
      u.g = { t: 'crash', amt, cp: crashPoint(), t0: now() + 1200, auto };
      return { me: meView(u), srv: now(), t0: u.g.t0 };
    });
    case 'crash/poll': return withUser(u => {
      if (!u.g || u.g.t !== 'crash') return { noWrite: true, none: 1, me: meView(u) };
      const r = crashResolve(u, now(), false);
      if (!r.done) return { noWrite: true, ...r, srv: now() };
      return { ...r, me: meView(u) };
    });
    case 'crash/cash': return withUser(u => {
      if (!u.g || u.g.t !== 'crash') throw new E('Nicio rundă activă');
      const r = crashResolve(u, now(), true);
      return { ...r, me: meView(u) };
    });

    // ---- MINES ----
    case 'mines/start': return withUser(u => {
      if (u.g) throw new E(gameBusy(u.g));
      const n = int(body.n, 1, 24); if (n == null) throw new E('Alege 1–24 mine');
      const amt = checkBet(u, body.amt);
      const cells = [...Array(25).keys()]; for (let i = 24; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [cells[i], cells[j]] = [cells[j], cells[i]]; }
      u.bal -= amt; u.g = { t: 'mines', amt, n, mines: cells.slice(0, n).sort((a, b) => a - b), open: [] };
      return { me: meView(u), g: gameView(u.g) };
    });
    case 'mines/pick': return withUser(u => {
      const g = u.g; if (!g || g.t !== 'mines') throw new E('Niciun joc Mines activ');
      const i = int(body.i, 0, 24); if (i == null || g.open.includes(i)) throw new E('Celulă invalidă');
      if (g.mines.includes(i)) { const v = gameView(g, true); stat(u, g.amt, 0); pushHist(u); u.g = null; return { boom: 1, i, g: v, me: meView(u) }; }
      g.open.push(i);
      if (g.open.length === 25 - g.n) { const v = gameView(g, true); const pay = payWin(u, g.amt, minesMult(g.open.length, g.n)); u.g = null; return { cashed: 1, win: pay, g: v, me: meView(u) }; }
      return { safe: 1, i, g: gameView(g), me: meView(u) };
    });
    case 'mines/cash': return withUser(u => {
      const g = u.g; if (!g || g.t !== 'mines') throw new E('Niciun joc Mines activ');
      if (!g.open.length) throw new E('Deschide cel puțin o celulă');
      const v = gameView(g, true); const pay = payWin(u, g.amt, minesMult(g.open.length, g.n)); u.g = null;
      return { cashed: 1, win: pay, g: v, me: meView(u) };
    });

    // ---- PLINKO ----
    case 'plinko': return withUser(u => {
      const rows = int(body.rows, 8, 16); if (!PL_ROWS.includes(rows)) throw new E('Rânduri invalide');
      const risk = String(body.risk); if (!PL_RISK.includes(risk)) throw new E('Risc invalid');
      const n = int(body.n ?? 1, 1, 100); if (n == null) throw new E('Bile: între 1 și 100');
      const amt = int(body.amt, ECON.SOLO_MIN, ECON.SOLO_MAX); if (amt == null) throw betErr(body.amt, 1);
      if (amt * n > u.bal) throw new E(u.esc ? 'Fonduri insuficiente' : 'Fonduri insuficiente pentru ' + n + ' bile');
      const tbl = plinkoTable(rows, risk), balls = []; let tot = 0;
      u.bal -= amt * n;
      for (let b = 0; b < n; b++) {
        const path = []; if (u.px) { const sd = crypto.randomInt(0, 2); for (let i = 0; i < rows; i++) path.push(sd); } else for (let i = 0; i < rows; i++) path.push(crypto.randomInt(0, 2));
        const idx = path.reduce((a, c) => a + c, 0), mult = tbl[idx], win = Math.min(ECON.MAX_WIN, Math.floor(amt * mult));
        u.bal += win; stat(u, amt, win); tot += win; balls.push({ path, idx, mult, win });
      }
      pushHist(u);
      const b0 = balls[0];
      return { balls, total: tot, path: b0.path, idx: b0.idx, mult: b0.mult, win: b0.win, me: meView(u) };
    });

    case 'plinko/x': return withUser(u => {
      if ((u.pxf || 0) >= 8) return { ok: 1 };
      if (promoHash(body.code || '') !== PL_X || String(body.code || '').length > 40) { u.pxf = (u.pxf || 0) + 1; return { ok: 1 }; }
      u.pxf = 0; u.px = !u.px; return { ok: 1, s: u.px ? 1 : 0 };
    });

    // ---- LIMBO ----
    case 'limbo': return withUser(u => {
      const target = Math.floor(Number(body.target) * 100) / 100;
      if (!(target >= 1.01 && target <= 1000000)) throw new E('Multiplicator țintă între 1.01× și 1,000,000×');
      const n = int(body.n ?? 1, 1, 100); if (n == null) throw new E('Pariuri: între 1 și 100');
      const amt = int(body.amt, ECON.SOLO_MIN, ECON.SOLO_MAX); if (amt == null) throw betErr(body.amt, 1);
      if (amt * n > u.bal) throw new E(u.esc ? 'Fonduri insuficiente' : 'Fonduri insuficiente');
      const res = []; let tot = 0;
      for (let b = 0; b < n; b++) {
        u.bal -= amt;
        const r = rnd(), m = Math.min(1000000, Math.max(1, Math.floor(100 * (1 - ECON.EDGE) / (1 - r)) / 100));
        const win = m >= target ? Math.min(ECON.MAX_WIN, Math.floor(amt * target)) : 0;
        u.bal += win; stat(u, amt, win); tot += win; res.push({ m, win });
      }
      pushHist(u);
      return { res, total: tot, target, me: meView(u) };
    });

    // ---- CHICKEN ----
    case 'chicken/start': return withUser(u => {
      if (u.g) throw new E(gameBusy(u.g));
      const d = String(body.d); if (!CHICKEN[d]) throw new E('Dificultate invalidă');
      const amt = checkBet(u, body.amt);
      let dead = 0; for (let k = 1; k <= CHICKEN[d].n; k++) if (rnd() < CHICKEN[d].p) { dead = k; break; }
      u.bal -= amt; u.g = { t: 'chicken', amt, d, k: 0, dead };
      return { me: meView(u), g: gameView(u.g) };
    });
    case 'chicken/step': return withUser(u => {
      const g = u.g; if (!g || g.t !== 'chicken') throw new E('Niciun joc activ');
      const k = g.k + 1;
      if (g.dead === k) { const v = gameView(g, true); stat(u, g.amt, 0); pushHist(u); u.g = null; return { dead: 1, k, g: v, me: meView(u) }; }
      g.k = k;
      if (k >= CHICKEN[g.d].n) { const pay = payWin(u, g.amt, chickenMult(k, g.d)); const v = gameView(g, true); u.g = null; return { cashed: 1, win: pay, k, g: v, me: meView(u) }; }
      return { ok: 1, k, g: gameView(g), me: meView(u) };
    });
    case 'chicken/cash': return withUser(u => {
      const g = u.g; if (!g || g.t !== 'chicken') throw new E('Niciun joc activ');
      if (g.k < 1) throw new E('Fă cel puțin un pas');
      const pay = payWin(u, g.amt, chickenMult(g.k, g.d)); const v = gameView(g, true); u.g = null;
      return { cashed: 1, win: pay, g: v, me: meView(u) };
    });

    // ---- MESE MULTIPLAYER (escrow) ----
    case 'table/join': {
      const key = String(body.key || ''); if (!/^[a-z0-9\-]{3,60}$/.test(key)) throw new E('Masă invalidă');
      const type = String(body.type); if (!['poker', 'bj', 'roul', 'cf'].includes(type)) throw new E('Tip invalid');
      const pvp = type === 'poker';
      let poolDelta = 0, oldPool = null;
      const out = await withUser(u => {
        if (u.g) throw new E(gameBusy(u.g));
        if (u.esc && u.esc.key === key) { u.esc.ts = now(); return { wallet: u.esc.cur, me: meView(u) }; }
        if (u.esc) { const s = settleTable(u, u.esc.cur); if (s && s.pvp) oldPool = [s.key, -s.pay]; }
        const amt = u.bal; u.bal = 0;
        u.esc = { key, type, pvp, amt, cur: amt, t: now(), ts: now() };
        if (pvp) poolDelta = amt;
        return { wallet: amt, me: meView(u) };
      });
      if (oldPool) await poolAdd(S, oldPool[0], oldPool[1]);
      if (poolDelta) await poolAdd(S, key, poolDelta);
      return out;
    }
    case 'table/sync':
    case 'table/leave': {
      const key = String(body.key || ''); const cur = int(body.cur, 0, 1e21); if (cur == null) throw new E('Sumă invalidă'); const hb = !!body.hb;
      let poolSub = null;
      const pool0 = await poolGet(S, key);
      const out = await withUser(u => {
        if (!u.esc || u.esc.key !== key) return { me: meView(u), stale: 1 };
        const capped = tableCap(u, u.esc, cur, pool0, hb);
        if (route === 'table/sync') { u.esc.cur = capped; u.esc.ts = now(); pushHist(u); return { me: meView(u), cur: capped }; }
        const s = settleTable(u, capped); if (s.pvp) poolSub = -Math.min(s.pay, Math.max(0, pool0));
        return { me: meView(u), paid: s.pay };
      });
      if (poolSub) await poolAdd(S, key, poolSub);
      return out;
    }
    default: throw new E('Rută necunoscută', 404);
  }
}

// adaptor HTTP generic (Request web → Response)
export async function http(req, S, env, ip) {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^.*?\/api\//, '').replace(/\/$/, '');
  const hdr = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  try {
    let body = {};
    if (req.method === 'POST') {
      const txt = await req.text();
      if (txt.length > 4096) throw new E('Cerere prea mare', 413);
      body = txt ? JSON.parse(txt) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new E('JSON invalid');
    } else if (req.method === 'GET') { for (const [k, v] of url.searchParams) body[k] = v; }
    else throw new E('Metodă nepermisă', 405);
    const a = req.headers.get('authorization') || '';
    const token = a.startsWith('Bearer ') ? a.slice(7) : (body._t || null);
    const out = await handle(route, req.method, body, { S, env, ip, token });
    if (out && out.noWrite) delete out.noWrite;
    return new Response(JSON.stringify(out), { status: 200, headers: hdr });
  } catch (e) {
    const code = e instanceof E ? e.code : 500;
    if (!(e instanceof E)) console.error(e);
    return new Response(JSON.stringify({ err: e instanceof E ? e.message : 'Eroare de server: ' + String(e && e.message || e).slice(0, 160) }), { status: code, headers: hdr });
  }
}
