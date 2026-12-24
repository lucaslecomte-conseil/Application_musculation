// Coach de Poche — boîte de réception privée (Cloudflare Worker + KV, plan gratuit).
// Fichier unique, sans dépendance : peut être collé tel quel dans l'éditeur du tableau de bord Cloudflare.
//
// Secrets (jamais dans ce fichier ni dans le dépôt) — à définir dans Cloudflare :
//   DEPOSIT_TOKEN  jeton(s) de DÉPÔT (écriture seule). Plusieurs possibles, séparés par des virgules (rotation).
//   READ_TOKEN     jeton(s) de LECTURE (lecture + suppression). Doit différer de DEPOSIT_TOKEN.
// Variables (non secrètes) :
//   ALLOWED_ORIGIN origine autorisée en CORS (ex. https://lucaslecomte-conseil.github.io)
//   DEPOSIT_PAGE   "off" pour désactiver la page /deposit
// Liaison KV : INBOX
//
// Ce Worker ne journalise rien (pas de console.*) : ni jeton, ni contenu de séance.

const TTL_SECONDS = 7 * 24 * 3600;      // conservation maximale : 7 jours après le 1er dépôt
const MAX_BODY = 100000;                // caractères
const MAX_PENDING = 20;                 // séances en attente au maximum
const MIN_TOKEN_LEN = 24;
const ID_RE = /^\d{4}-\d{2}-\d{2}-[a-f0-9]{12}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const enc = new TextEncoder();

async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function sameHex(a, b) { // comparaison à durée constante (chaînes de même longueur)
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const tokenList = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);

async function tokenOk(authHeader, configured) {
  const m = /^Bearer (\S+)$/.exec(authHeader || '');
  if (!m) return false;
  const given = await sha256hex(m[1]);
  let ok = false;
  for (const t of tokenList(configured)) {
    if (t.length < MIN_TOKEN_LEN) continue;
    if (sameHex(given, await sha256hex(t))) ok = true; // pas de sortie anticipée
  }
  return ok;
}

function configError(env) {
  const dep = tokenList(env.DEPOSIT_TOKEN), rd = tokenList(env.READ_TOKEN);
  if (!env.INBOX) return 'KV INBOX non liée';
  if (!dep.some(t => t.length >= MIN_TOKEN_LEN) || !rd.some(t => t.length >= MIN_TOKEN_LEN)) return 'jetons absents ou trop courts (min. ' + MIN_TOKEN_LEN + ' caractères)';
  if (dep.some(t => rd.includes(t))) return 'DEPOSIT_TOKEN et READ_TOKEN doivent être différents';
  return null;
}

function corsHeaders(req, env) {
  const h = { 'Vary': 'Origin' };
  const origin = req.headers.get('Origin');
  if (origin && env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
  }
  return h;
}

const SEC = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (obj, status, extra) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC, ...extra } });

function todayUTC() { return new Date().toISOString().slice(0, 10); }
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Max-Age': '600', ...SEC } });
    try { return await route(req, env, cors); }
    catch (e) { return json({ error: 'Erreur interne' }, 500, cors); } // jamais de détail ni de journal
  }
};

async function route(req, env, cors) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/deposit' && req.method === 'GET') {
    if (env.DEPOSIT_PAGE === 'off') return json({ error: 'Introuvable' }, 404, cors);
    return depositPage();
  }

  const isInbox = path === '/inbox' || /^\/inbox\/[^/]+$/.test(path);
  if (!isInbox) return json({ error: 'Introuvable' }, 404, cors);

  const bad = configError(env);
  if (bad) return json({ error: 'Service non configuré' }, 503, cors);

  const auth = req.headers.get('Authorization');

  if (path === '/inbox' && req.method === 'POST') {
    if (!(await tokenOk(auth, env.DEPOSIT_TOKEN))) return json({ error: 'Non autorisé' }, 401, cors);
    return deposit(req, env, cors);
  }
  if (path === '/inbox' && req.method === 'GET') {
    if (!(await tokenOk(auth, env.READ_TOKEN))) return json({ error: 'Non autorisé' }, 401, cors);
    return list(env, cors);
  }
  if (path.startsWith('/inbox/') && req.method === 'DELETE') {
    if (!(await tokenOk(auth, env.READ_TOKEN))) return json({ error: 'Non autorisé' }, 401, cors);
    const id = decodeURIComponent(path.slice(7));
    if (!ID_RE.test(id)) return json({ error: 'Identifiant invalide' }, 400, cors);
    await env.INBOX.delete('inbox:' + id);
    return new Response(null, { status: 204, headers: { ...cors, ...SEC } });
  }
  return json({ error: 'Méthode non autorisée' }, 405, cors);
}

async function deposit(req, env, cors) {
  const len = parseInt(req.headers.get('Content-Length') || '0', 10);
  if (len > MAX_BODY) return json({ error: 'Corps trop volumineux' }, 413, cors);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: 'Corps trop volumineux' }, 413, cors);
  let body;
  try { body = JSON.parse(text); } catch (e) { return json({ error: 'JSON invalide' }, 400, cors); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Corps : objet { date, seance } attendu' }, 400, cors);

  const { date, seance } = body;
  if (!validDate(date)) return json({ error: 'date : format AAAA-MM-JJ attendu' }, 400, cors);
  const t = todayUTC();
  if (date < addDays(t, -1) || date > addDays(t, 7)) return json({ error: 'date : doit être entre hier et dans 7 jours' }, 400, cors);
  if (!seance || typeof seance !== 'object' || Array.isArray(seance) || seance.version !== 1) return json({ error: 'seance : JSON v1 attendu (version = 1)' }, 400, cors);
  if (!Array.isArray(seance.exercices) || !seance.exercices.length || seance.exercices.length > 40) return json({ error: 'seance.exercices : 1 à 40 exercices attendus' }, 400, cors);

  const id = date + '-' + (await sha256hex(JSON.stringify(seance))).slice(0, 12);
  const key = 'inbox:' + id;
  if (await env.INBOX.get(key)) return json({ id, date, duplicate: true }, 200, cors); // idempotent, TTL non prolongé

  const pending = await env.INBOX.list({ prefix: 'inbox:', limit: MAX_PENDING + 1 });
  if (pending.keys.length >= MAX_PENDING) return json({ error: 'Trop de séances en attente (' + MAX_PENDING + ')' }, 429, cors);

  await env.INBOX.put(key, JSON.stringify({ id, date, receivedAt: Date.now(), seance }), { expirationTtl: TTL_SECONDS });
  return json({ id, date, duplicate: false, expiresInSeconds: TTL_SECONDS }, 201, cors);
}

async function list(env, cors) {
  const res = await env.INBOX.list({ prefix: 'inbox:', limit: MAX_PENDING });
  const items = [];
  for (const k of res.keys) {
    const raw = await env.INBOX.get(k.name);
    if (!raw) continue;
    try {
      const v = JSON.parse(raw);
      if (v && ID_RE.test(v.id) && v.seance && typeof v.seance === 'object') items.push({ id: v.id, date: v.date, receivedAt: v.receivedAt, seance: v.seance });
    } catch (e) { /* entrée ignorée (ex. ajoutée à la main avec un JSON invalide) */ }
  }
  items.sort((a, b) => (a.date + a.id).localeCompare(b.date + b.id));
  return json({ items }, 200, cors);
}

// Page de dépôt : aucun secret intégré. Le jeton de dépôt se saisit dans la page (jamais dans un chat),
// reste en mémoire (pas de stockage) et n'est envoyé qu'à ce même Worker.
function depositPage() {
  const nonceBytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...nonceBytes));
  const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Coach de Poche — dépôt de séance</title>
<style nonce="${nonce}">
body{font-family:system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;background:#0a0a0a;color:#eee}
label{display:block;margin:14px 0 6px;font-size:13px;color:#aaa}
input,textarea{width:100%;box-sizing:border-box;background:#1a1a1a;color:#eee;border:1px solid #333;border-radius:8px;padding:10px;font-size:16px}
textarea{min-height:240px;font-family:ui-monospace,monospace}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:10px;background:#c8f135;color:#0a0a0a;font-weight:600;font-size:16px}
#out{margin-top:14px;padding:10px;border-radius:8px;white-space:pre-wrap}.ok{background:#1d3318}.ko{background:#3a1717}
small{color:#888}
</style></head><body>
<h1>Dépôt de séance</h1>
<p><small>Le jeton de dépôt se saisit ici uniquement. Il reste en mémoire dans cette page et n'est envoyé qu'à ce service.</small></p>
<label for="t">Jeton de dépôt</label><input id="t" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
<label for="d">Date de la séance</label><input id="d" type="date">
<label for="j">JSON v1 de la séance</label><textarea id="j" spellcheck="false" autocapitalize="off" placeholder='{"version":1,"nom":"…","exercices":[…]}'></textarea>
<button id="b" type="button">Déposer</button><div id="out" role="status"></div>
<script nonce="${nonce}">
const $=id=>document.getElementById(id);
$('d').value=new Date().toISOString().slice(0,10);
$('b').addEventListener('click',async()=>{
  const out=$('out');out.className='';out.textContent='';
  let seance;try{seance=JSON.parse($('j').value)}catch(e){out.className='ko';out.textContent='JSON invalide : '+e.message;return}
  if(!$('t').value){out.className='ko';out.textContent='Jeton manquant.';return}
  try{
    const r=await fetch('/inbox',{method:'POST',headers:{'Authorization':'Bearer '+$('t').value,'Content-Type':'application/json'},body:JSON.stringify({date:$('d').value,seance}),cache:'no-store',referrerPolicy:'no-referrer'});
    const j=await r.json().catch(()=>({}));
    out.className=r.ok?'ok':'ko';
    out.textContent=r.ok?(j.duplicate?'Déjà déposée (id '+j.id+').':'Déposée (id '+j.id+'). Conservée 7 jours maximum.'):('Refusé ('+r.status+') : '+(j.error||'erreur'));
  }catch(e){out.className='ko';out.textContent='Réseau indisponible.'}
});
</script></body></html>`;
  return new Response(html, { status: 200, headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    'X-Frame-Options': 'DENY', ...SEC
  } });
}
