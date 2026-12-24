// Coach de Poche — passerelle « état de forme » (Apple Santé → PWA).
// Worker Cloudflare + KV (plan gratuit), DISTINCT du Worker coach-de-poche-inbox et de son KV.
// Fichier unique, sans dépendance : collable dans l'éditeur du tableau de bord Cloudflare.
//
// Secrets (jamais dans ce fichier ni dans le dépôt), DIFFÉRENTS entre eux et de ceux de la boîte de séances :
//   HEALTH_WRITE_TOKEN  dépôt Apple Santé SEUL (écriture du dernier agrégat ; ne peut rien lire)
//   HEALTH_READ_TOKEN   lecture PWA SEULE (lire / effacer le dernier agrégat ; ne peut rien écrire)
// Variable (non secrète) : ALLOWED_ORIGIN (ex. https://lucaslecomte-conseil.github.io)
// Liaison KV : FORME
//
// Données : UN seul agrégat quotidien (la clé « latest »), expiration automatique 48 h, aucun historique.
// Ce Worker ne journalise rien (aucun console.*) : ni jeton, ni mesure.

const TTL_SECONDS = 48 * 3600;
const MAX_BODY = 1500;                    // caractères
const MIN_TOKEN_LEN = 24;
const DAY_MS = 24 * 3600 * 1000;
const KEY = 'latest';

const ALLOWED_KEYS = ['type', 'version', 'source', 'date', 'captured_at', 'sleep_minutes', 'hrv_sdnn_ms', 'hrv_count', 'resting_hr_bpm', 'resting_hr_date'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

const enc = new TextEncoder();
async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function sameHex(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const tokenList = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
async function tokenOk(authHeader, configured) {
  const m = /^Bearer (\S+)$/.exec(authHeader || '');
  if (!m) return false;
  const given = await sha256hex(m[1]);
  let ok = false;
  for (const t of tokenList(configured)) { if (t.length >= MIN_TOKEN_LEN && sameHex(given, await sha256hex(t))) ok = true; }
  return ok;
}
function configError(env) {
  const w = tokenList(env.HEALTH_WRITE_TOKEN), r = tokenList(env.HEALTH_READ_TOKEN);
  if (!env.FORME) return 'KV non liée';
  if (!w.some(t => t.length >= MIN_TOKEN_LEN) || !r.some(t => t.length >= MIN_TOKEN_LEN)) return 'jetons absents ou trop courts';
  if (w.some(t => r.includes(t))) return 'jetons identiques';
  return null;
}

// ── Validation stricte (aucune valeur n'est jamais renvoyée dans les messages d'erreur) ──
function parisDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isInt = v => isNum(v) && Number.isInteger(v);
const absent = v => v === undefined || v === null;
function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS); }

// Retourne { ok, errors:[codes], value }.  `now` en millisecondes.
export function validateForme(o, now) {
  const errors = [];
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, errors: ['corps_objet'] };
  for (const k of Object.keys(o)) if (!ALLOWED_KEYS.includes(k)) errors.push('champ_inconnu');
  if (o.type !== 'etat_forme') errors.push('type');
  if (o.version !== 1) errors.push('version');
  if (o.source !== 'apple_health') errors.push('source');

  let capturedMs = NaN;
  if (typeof o.captured_at !== 'string' || !ISO_RE.test(o.captured_at) || isNaN(capturedMs = Date.parse(o.captured_at))) { errors.push('captured_at_format'); capturedMs = NaN; }
  else {
    if (capturedMs > now + 10 * 60 * 1000) errors.push('captured_at_futur');
    if (capturedMs < now - 36 * 3600 * 1000) errors.push('captured_at_perime');
  }
  if (!validDate(o.date)) errors.push('date_format');
  else if (!isNaN(capturedMs) && o.date !== parisDate(capturedMs)) errors.push('date_incoherente');

  if (!absent(o.sleep_minutes) && (!isInt(o.sleep_minutes) || o.sleep_minutes < 30 || o.sleep_minutes > 960)) errors.push('sleep_minutes');
  const hasH = !absent(o.hrv_sdnn_ms), hasC = !absent(o.hrv_count);
  if (hasH && (!isNum(o.hrv_sdnn_ms) || o.hrv_sdnn_ms < 5 || o.hrv_sdnn_ms > 250)) errors.push('hrv_sdnn_ms');
  if (hasC && (!isInt(o.hrv_count) || o.hrv_count < 1 || o.hrv_count > 500)) errors.push('hrv_count');
  if (hasH !== hasC) errors.push('hrv_paire');
  const hasR = !absent(o.resting_hr_bpm), hasD = !absent(o.resting_hr_date);
  if (hasR && (!isNum(o.resting_hr_bpm) || o.resting_hr_bpm < 30 || o.resting_hr_bpm > 120)) errors.push('resting_hr_bpm');
  if (hasD) {
    if (!validDate(o.resting_hr_date)) errors.push('resting_hr_date');
    else if (validDate(o.date)) { const gap = daysBetween(o.resting_hr_date, o.date); if (gap < 0 || gap > 7) errors.push('resting_hr_date_plage'); }
  }
  if (hasR !== hasD) errors.push('resting_hr_paire');

  if (!errors.length && absent(o.sleep_minutes) && !hasH && !hasR) return { ok: false, errors: ['aucune_mesure'] };
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };

  return { ok: true, errors: [], value: {
    type: 'etat_forme', version: 1, source: 'apple_health', date: o.date, captured_at: o.captured_at,
    sleep_minutes: absent(o.sleep_minutes) ? null : o.sleep_minutes,
    hrv_sdnn_ms: hasH ? o.hrv_sdnn_ms : null, hrv_count: hasC ? o.hrv_count : null,
    resting_hr_bpm: hasR ? o.resting_hr_bpm : null, resting_hr_date: hasD ? o.resting_hr_date : null,
  } };
}

// ── HTTP ──
function corsHeaders(req, env) {
  const h = { 'Vary': 'Origin' };
  const origin = req.headers.get('Origin');
  if (origin && env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, DELETE, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Authorization';
  }
  return h;
}
const SEC = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (obj, status, extra) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC, ...extra } });

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Max-Age': '600', ...SEC } });
    try { return await route(req, env, cors); }
    catch (e) { return json({ error: 'Erreur interne' }, 500, cors); } // jamais de détail, jamais de journal
  }
};

async function route(req, env, cors) {
  const path = new URL(req.url).pathname.replace(/\/+$/, '') || '/';
  if (path !== '/forme') return json({ error: 'Introuvable' }, 404, cors);
  if (configError(env)) return json({ error: 'Service non configuré' }, 503, cors);
  const auth = req.headers.get('Authorization');

  if (req.method === 'POST') {                                   // raccourci iPhone : jeton d'ÉCRITURE seul
    if (!(await tokenOk(auth, env.HEALTH_WRITE_TOKEN))) return json({ error: 'Non autorisé' }, 401, cors);
    return write(req, env, cors);
  }
  if (req.method === 'GET') {                                    // PWA : jeton de LECTURE seul
    if (!(await tokenOk(auth, env.HEALTH_READ_TOKEN))) return json({ error: 'Non autorisé' }, 401, cors);
    const raw = await env.FORME.get(KEY);
    let latest = null;
    if (raw) { try { latest = JSON.parse(raw); } catch (e) { latest = null; } }
    return json({ latest }, 200, cors);
  }
  if (req.method === 'DELETE') {                                 // purge cloud demandée depuis la PWA
    if (!(await tokenOk(auth, env.HEALTH_READ_TOKEN))) return json({ error: 'Non autorisé' }, 401, cors);
    await env.FORME.delete(KEY);
    return new Response(null, { status: 204, headers: { ...cors, ...SEC } });
  }
  return json({ error: 'Méthode non autorisée' }, 405, cors);
}

async function write(req, env, cors) {
  const len = parseInt(req.headers.get('Content-Length') || '0', 10);
  if (len > MAX_BODY) return json({ error: 'Corps trop volumineux' }, 413, cors);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: 'Corps trop volumineux' }, 413, cors);
  let body;
  try { body = JSON.parse(text); } catch (e) { return json({ error: 'JSON invalide' }, 400, cors); }

  const v = validateForme(body, Date.now());
  if (!v.ok) return json({ error: 'Format refusé', codes: v.errors }, v.errors[0] === 'aucune_mesure' ? 422 : 400, cors);

  let stored = null;
  const raw = await env.FORME.get(KEY);
  if (raw) { try { stored = JSON.parse(raw); } catch (e) { stored = null; } }
  if (stored && typeof stored.date === 'string') {
    if (v.value.date < stored.date) return json({ error: 'Date antérieure à la donnée stockée', codes: ['rejeu'] }, 409, cors);
    if (v.value.date === stored.date) {
      const a = Date.parse(v.value.captured_at), b = Date.parse(stored.captured_at);
      if (a === b) return json({ duplicate: true, date: v.value.date }, 200, cors);   // idempotent, TTL non prolongé
      if (a < b) return json({ error: 'Capture plus ancienne que celle stockée', codes: ['rejeu'] }, 409, cors);
    }
  }
  await env.FORME.put(KEY, JSON.stringify(v.value), { expirationTtl: TTL_SECONDS });
  return json({ stored: true, date: v.value.date, expiresInSeconds: TTL_SECONDS }, 201, cors);
}
