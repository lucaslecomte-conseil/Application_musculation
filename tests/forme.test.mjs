// Tests du Worker « forme » (node --test). KV simulé en mémoire ; toutes les données sont FICTIVES.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { validateForme } from '../forme/src/index.js';

const V = JSON.parse(readFileSync(new URL('./forme-vectors.json', import.meta.url)));
const NOW = Date.parse(V.now);
const W = 'w_fictif_test_0123456789abcdef0123';   // jeton d'écriture FICTIF
const R = 'r_fictif_test_0123456789abcdef0123';   // jeton de lecture FICTIF
const ORIGIN = 'https://lucaslecomte-conseil.github.io';

function fakeKV() {
  const m = new Map(); const puts = []; const gets = [];
  return { m, puts, gets,
    async get(k) { gets.push(k); return m.has(k) ? m.get(k).v : null; },
    async put(k, v, o) { puts.push({ k, o }); m.set(k, { v, o }); },
    async delete(k) { m.delete(k); } };
}
const mkEnv = (kv = fakeKV(), over = {}) => ({ FORME: kv, HEALTH_WRITE_TOKEN: W, HEALTH_READ_TOKEN: R, ALLOWED_ORIGIN: ORIGIN, ...over });
function build(c) {
  const o = { ...V.base, ...(c.patch || {}) };
  for (const k of c.remove || []) delete o[k];
  return o;
}
const call = (env, method, token, body, headers = {}) => worker.fetch(new Request('https://x.test/forme', {
  method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }), env);
const withNow = async fn => { const real = Date.now; Date.now = () => NOW; try { return await fn(); } finally { Date.now = real; } };

test('validation : vecteurs partagés', () => {
  for (const c of V.cases) {
    const r = validateForme(build(c), NOW);
    assert.equal(r.ok, c.ok, c.name + ' → ' + JSON.stringify(r.errors));
    if (!c.ok) assert.ok(r.errors.includes(c.code), `${c.name} : attendu ${c.code}, obtenu ${r.errors}`);
  }
});
test('validation : corps non objet / tableau / null', () => {
  for (const b of [null, [], 'x', 5]) assert.equal(validateForme(b, NOW).ok, false);
});
test('validation : valeurs absentes normalisées en null (jamais 0)', () => {
  const r = validateForme(build({ remove: ['hrv_sdnn_ms', 'hrv_count', 'resting_hr_bpm', 'resting_hr_date'] }), NOW);
  assert.equal(r.value.hrv_sdnn_ms, null); assert.equal(r.value.hrv_count, null);
  assert.equal(r.value.resting_hr_bpm, null); assert.equal(r.value.resting_hr_date, null);
});
test('validation : NaN / Infinity refusés', () => {
  assert.equal(validateForme({ ...V.base, sleep_minutes: NaN }, NOW).ok, false);
  assert.equal(validateForme({ ...V.base, hrv_sdnn_ms: Infinity }, NOW).ok, false);
});

test('POST : dépôt valide → 201, TTL 48 h, un seul enregistrement', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  const r = await call(env, 'POST', W, V.base);
  assert.equal(r.status, 201);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(kv.puts.length, 1); assert.equal(kv.puts[0].k, 'latest'); assert.equal(kv.puts[0].o.expirationTtl, 172800);
  assert.equal(kv.m.size, 1);
}));
test('POST : doublon identique → 200 duplicate, TTL non prolongé', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  await call(env, 'POST', W, V.base);
  const r = await call(env, 'POST', W, V.base);
  assert.equal(r.status, 200); assert.equal((await r.json()).duplicate, true);
  assert.equal(kv.puts.length, 1);
}));
test('POST : capture plus récente le même jour → remplace ; plus ancienne → 409', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  await call(env, 'POST', W, V.base);
  const newer = { ...V.base, captured_at: '2026-12-26T07:10:00+01:00', sleep_minutes: 420 };
  assert.equal((await call(env, 'POST', W, newer)).status, 201);
  const older = { ...V.base, captured_at: '2026-12-26T06:00:00+01:00' };
  assert.equal((await call(env, 'POST', W, older)).status, 409);
  assert.equal(JSON.parse(kv.m.get('latest').v).sleep_minutes, 420);
}));
test('POST : rejeu d\'un jour antérieur → 409', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  await call(env, 'POST', W, V.base);
  const old = { ...V.base, date: '2026-12-25', captured_at: '2026-12-25T07:00:00+01:00', resting_hr_date: '2026-12-25' };
  assert.equal((await call(env, 'POST', W, old)).status, 409);
}));
test('POST : date périmée / champ interdit / aucune mesure → refus sans écho de valeurs', async () => withNow(async () => {
  const env = mkEnv();
  for (const c of V.cases.filter(c => !c.ok)) {
    const r = await call(env, 'POST', W, build(c));
    assert.ok([400, 422].includes(r.status), c.name + ' ' + r.status);
    const t = await r.text();
    assert.ok(!/412|48\.5|apple_health|latitude|weight/.test(t), 'écho de valeur : ' + c.name);
  }
}));
test('POST : JSON invalide → 400 ; trop volumineux → 413', async () => withNow(async () => {
  const env = mkEnv();
  assert.equal((await call(env, 'POST', W, '{pas du json')).status, 400);
  assert.equal((await call(env, 'POST', W, JSON.stringify({ ...V.base, x: 'a'.repeat(3000) }))).status, 413);
}));

test('jetons : sans jeton / invalide → 401 ; inversés → 401 (écriture ≠ lecture)', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  assert.equal((await call(env, 'POST', null, V.base)).status, 401);
  assert.equal((await call(env, 'GET', null)).status, 401);
  assert.equal((await call(env, 'POST', 'jeton-invalide-0123456789abcdef', V.base)).status, 401);
  assert.equal((await call(env, 'POST', R, V.base)).status, 401, 'jeton de lecture ne peut pas écrire');
  assert.equal((await call(env, 'GET', W)).status, 401, 'jeton d\'écriture ne peut pas lire');
  assert.equal((await call(env, 'DELETE', W)).status, 401, 'jeton d\'écriture ne peut pas effacer');
  assert.equal(kv.puts.length, 0);
}));
test('jetons : en-tête mal formé (Basic, sans Bearer) → 401', async () => {
  const env = mkEnv();
  const r = await worker.fetch(new Request('https://x.test/forme', { headers: { Authorization: 'Basic ' + R } }), env);
  assert.equal(r.status, 401);
});
test('configuration : jetons identiques / courts / KV absente → 503', async () => {
  assert.equal((await call(mkEnv(fakeKV(), { HEALTH_READ_TOKEN: W }), 'GET', W)).status, 503);
  assert.equal((await call(mkEnv(fakeKV(), { HEALTH_WRITE_TOKEN: 'court' }), 'GET', R)).status, 503);
  assert.equal((await call(mkEnv(undefined, { FORME: undefined }), 'GET', R)).status, 503);
});
test('rotation : liste de jetons séparés par des virgules', async () => {
  const env = mkEnv(fakeKV(), { HEALTH_READ_TOKEN: R + ',r_second_jeton_0123456789abcdef01' });
  assert.equal((await call(env, 'GET', 'r_second_jeton_0123456789abcdef01')).status, 200);
  assert.equal((await call(env, 'GET', R)).status, 200);
});

test('GET : latest null si rien ; renvoie l\'agrégat ; DELETE purge', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  assert.deepEqual(await (await call(env, 'GET', R)).json(), { latest: null });
  await call(env, 'POST', W, V.base);
  const g = await call(env, 'GET', R);
  assert.equal(g.headers.get('Cache-Control'), 'no-store');
  assert.equal((await g.json()).latest.sleep_minutes, 412);
  assert.equal((await call(env, 'DELETE', R)).status, 204);
  assert.deepEqual(await (await call(env, 'GET', R)).json(), { latest: null });
  assert.equal(kv.m.size, 0);
}));
test('GET : champs stockés = liste blanche uniquement (aucun champ parasite)', async () => withNow(async () => {
  const kv = fakeKV(), env = mkEnv(kv);
  await call(env, 'POST', W, V.base);
  const keys = Object.keys(JSON.parse(kv.m.get('latest').v)).sort();
  assert.deepEqual(keys, ['captured_at', 'date', 'hrv_count', 'hrv_sdnn_ms', 'resting_hr_bpm', 'resting_hr_date', 'sleep_minutes', 'source', 'type', 'version']);
}));

test('CORS : origine autorisée seulement ; pas de wildcard ; OPTIONS 204', async () => {
  const env = mkEnv();
  const ok = await call(env, 'GET', R, undefined, { Origin: ORIGIN });
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const bad = await call(env, 'GET', R, undefined, { Origin: 'https://evil.example' });
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null);
  const pre = await call(env, 'OPTIONS', null, undefined, { Origin: ORIGIN });
  assert.equal(pre.status, 204);
  assert.ok(!/POST/.test(pre.headers.get('Access-Control-Allow-Methods') || ''), 'le dépôt Raccourci n\'a pas besoin de CORS');
});
test('routes : autre chemin → 404 ; autre méthode → 405 (après auth)', async () => {
  const env = mkEnv();
  assert.equal((await worker.fetch(new Request('https://x.test/inbox'), env)).status, 404);
  assert.equal((await call(env, 'PUT', R, {})).status, 405);
});

test('aucune journalisation : pas de console.* ni de mesure/jeton dans la sortie', async () => withNow(async () => {
  const seen = []; const orig = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { orig[k] = console[k]; console[k] = (...a) => seen.push(a.join(' ')); }
  try {
    const env = mkEnv();
    await call(env, 'POST', W, V.base); await call(env, 'GET', R); await call(env, 'POST', W, '{x'); await call(env, 'GET', 'mauvais');
    await call(env, 'DELETE', R);
  } finally { for (const k in orig) console[k] = orig[k]; }
  assert.deepEqual(seen, []);
  const src = readFileSync(new URL('../forme/src/index.js', import.meta.url), 'utf8');
  assert.ok(!/console\./.test(src.replace(/\/\/.*$/gm, '')), 'console.* dans le code');
}));
test('erreur interne → 500 générique sans détail', async () => withNow(async () => {
  const kv = fakeKV(); kv.get = async () => { throw new Error('boom 412'); };
  const r = await call(mkEnv(kv), 'GET', R);
  assert.equal(r.status, 500); assert.ok(!/boom|412/.test(await r.text()));
}));
