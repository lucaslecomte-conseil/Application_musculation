// Tests du Worker avec une KV simulée en mémoire (simulé : pas le vrai Cloudflare).
// Lancer : node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const DEP = 'dep_' + 'a'.repeat(40), RD = 'rd_' + 'b'.repeat(40);
const ORIGIN = 'https://lucaslecomte-conseil.github.io';

function fakeKV() {
  const m = new Map(); const calls = { put: [] };
  return {
    m, calls,
    async get(k) { const e = m.get(k); return e ? e.v : null; },
    async put(k, v, o) { calls.put.push({ k, o }); m.set(k, { v, ttl: o && o.expirationTtl }); },
    async delete(k) { m.delete(k); },
    async list({ prefix, limit }) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).slice(0, limit || 1000).map(name => ({ name })) }; },
  };
}
const mkEnv = (o = {}) => ({ INBOX: fakeKV(), DEPOSIT_TOKEN: DEP, READ_TOKEN: RD, ALLOWED_ORIGIN: ORIGIN, ...o });
const today = () => new Date().toISOString().slice(0, 10);
const S = { version: 1, nom: 'Bras', exercices: [{ nom: 'Reverse Curl', chargeMode: 'total', series: [{ reps: 10, kg: 20 }] }] };
const req = (method, path, { token, body, headers } = {}) => new Request('https://w.example' + path, {
  method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = (env, r) => worker.fetch(r, env);

// Aucun journal : on espionne la console pendant toute la suite
const logged = [];
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const o = console[k]; console[k] = (...a) => { logged.push(a.join(' ')); }; }
test.after(() => assert.equal(logged.filter(l => !/^(TAP|# |ok |not ok)/.test(l)).filter(l => l.includes(DEP) || l.includes(RD)).length, 0));

test('dépôt valide → 201, TTL 7 jours, id déterministe', async () => {
  const env = mkEnv();
  const r = await call(env, req('POST', '/inbox', { token: DEP, body: { date: today(), seance: S } }));
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.match(j.id, /^\d{4}-\d{2}-\d{2}-[a-f0-9]{12}$/);
  assert.equal(env.INBOX.calls.put[0].o.expirationTtl, 7 * 24 * 3600);
  assert.equal(j.duplicate, false);
});
test('dépôt identique → 200 duplicate, pas de nouvelle écriture (TTL non prolongé)', async () => {
  const env = mkEnv(); const b = { date: today(), seance: S };
  await call(env, req('POST', '/inbox', { token: DEP, body: b }));
  const r = await call(env, req('POST', '/inbox', { token: DEP, body: b }));
  assert.equal(r.status, 200); assert.equal((await r.json()).duplicate, true);
  assert.equal(env.INBOX.calls.put.length, 1);
});
test('sans jeton / mauvais jeton / mauvais rôle → 401', async () => {
  const env = mkEnv(); const body = { date: today(), seance: S };
  assert.equal((await call(env, req('POST', '/inbox', { body }))).status, 401);
  assert.equal((await call(env, req('POST', '/inbox', { token: 'x'.repeat(40), body }))).status, 401);
  assert.equal((await call(env, req('POST', '/inbox', { token: RD, body }))).status, 401);      // lecture ≠ dépôt
  assert.equal((await call(env, req('GET', '/inbox', { token: DEP }))).status, 401);             // dépôt ≠ lecture
  assert.equal((await call(env, req('GET', '/inbox'))).status, 401);
  assert.equal((await call(env, req('DELETE', '/inbox/' + today() + '-aaaaaaaaaaaa', { token: DEP }))).status, 401);
  assert.equal(env.INBOX.calls.put.length, 0);
});
test('jeton dans l’URL (?token=) ignoré', async () => {
  const env = mkEnv();
  assert.equal((await call(env, req('GET', '/inbox?token=' + RD))).status, 401);
});
test('lecture : liste triée, contenu intact', async () => {
  const env = mkEnv();
  await call(env, req('POST', '/inbox', { token: DEP, body: { date: today(), seance: S } }));
  const r = await call(env, req('GET', '/inbox', { token: RD }));
  assert.equal(r.status, 200); assert.equal(r.headers.get('Cache-Control'), 'no-store');
  const j = await r.json(); assert.equal(j.items.length, 1); assert.deepEqual(j.items[0].seance, S);
});
test('entrée KV invalide ajoutée à la main → ignorée, pas de crash', async () => {
  const env = mkEnv(); env.INBOX.m.set('inbox:zzz', { v: 'pas du json' });
  const r = await call(env, req('GET', '/inbox', { token: RD }));
  assert.equal(r.status, 200); assert.deepEqual((await r.json()).items, []);
});
test('suppression (ack) avec jeton de lecture ; id invalide → 400', async () => {
  const env = mkEnv();
  const { id } = await (await call(env, req('POST', '/inbox', { token: DEP, body: { date: today(), seance: S } }))).json();
  assert.equal((await call(env, req('DELETE', '/inbox/..%2Fx', { token: RD }))).status, 400);
  assert.equal((await call(env, req('DELETE', '/inbox/' + id, { token: RD }))).status, 204);
  assert.deepEqual((await (await call(env, req('GET', '/inbox', { token: RD }))).json()).items, []);
});
test('validations de dépôt', async () => {
  const env = mkEnv(); const d = today();
  const post = body => call(env, req('POST', '/inbox', { token: DEP, body }));
  assert.equal((await post('{pas json')).status, 400);
  assert.equal((await post([1])).status, 400);
  assert.equal((await post({ date: '2026-02-30', seance: S })).status, 400);
  assert.equal((await post({ date: '2020-01-01', seance: S })).status, 400);
  assert.equal((await post({ date: '2099-01-01', seance: S })).status, 400);
  assert.equal((await post({ date: d, seance: { ...S, version: 2 } })).status, 400);
  assert.equal((await post({ date: d, seance: { version: 1, exercices: [] } })).status, 400);
  assert.equal((await post({ date: d })).status, 400);
  assert.equal(env.INBOX.calls.put.length, 0);
});
test('corps trop volumineux → 413', async () => {
  const env = mkEnv();
  const big = { date: today(), seance: { ...S, nom: 'x'.repeat(100001) } };
  assert.equal((await call(env, req('POST', '/inbox', { token: DEP, body: big }))).status, 413);
});
test('plafond de 20 séances en attente → 429', async () => {
  const env = mkEnv();
  for (let i = 0; i < 20; i++) await call(env, req('POST', '/inbox', { token: DEP, body: { date: today(), seance: { ...S, nom: 'S' + i } } }));
  const r = await call(env, req('POST', '/inbox', { token: DEP, body: { date: today(), seance: { ...S, nom: 'S20' } } }));
  assert.equal(r.status, 429);
});
test('configuration invalide → 503 sans fuite', async () => {
  for (const env of [mkEnv({ READ_TOKEN: DEP }), mkEnv({ DEPOSIT_TOKEN: 'court' }), mkEnv({ READ_TOKEN: undefined }), mkEnv({ INBOX: undefined })]) {
    const r = await call(env, req('GET', '/inbox', { token: RD }));
    assert.equal(r.status, 503); assert.ok(!(await r.text()).includes(DEP));
  }
});
test('rotation : plusieurs jetons acceptés, ancien révoqué en le retirant', async () => {
  const NEW = 'new_' + 'c'.repeat(40);
  let env = mkEnv({ DEPOSIT_TOKEN: DEP + ',' + NEW });
  assert.equal((await call(env, req('POST', '/inbox', { token: NEW, body: { date: today(), seance: S } }))).status, 201);
  env = mkEnv({ DEPOSIT_TOKEN: NEW });
  assert.equal((await call(env, req('POST', '/inbox', { token: DEP, body: { date: today(), seance: S } }))).status, 401);
});
test('CORS : seule l’origine autorisée est acceptée ; préflight sans jeton', async () => {
  const env = mkEnv();
  let r = await call(env, req('OPTIONS', '/inbox', { headers: { Origin: ORIGIN } }));
  assert.equal(r.status, 204); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  r = await call(env, req('OPTIONS', '/inbox', { headers: { Origin: 'https://evil.example' } }));
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  r = await call(env, req('GET', '/inbox', { token: RD, headers: { Origin: 'https://evil.example' } }));
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
});
test('page /deposit : sans secret, CSP avec nonce, désactivable', async () => {
  const env = mkEnv();
  const r = await call(env, req('GET', '/deposit'));
  assert.equal(r.status, 200);
  const html = await r.text(), csp = r.headers.get('Content-Security-Policy');
  assert.ok(!html.includes(DEP) && !html.includes(RD));
  assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'nonce-/); assert.match(csp, /frame-ancestors 'none'/);
  assert.equal((await call(mkEnv({ DEPOSIT_PAGE: 'off' }), req('GET', '/deposit'))).status, 404);
});
test('routes inconnues 404, méthode non autorisée 405', async () => {
  const env = mkEnv();
  assert.equal((await call(env, req('GET', '/'))).status, 404);
  assert.equal((await call(env, req('GET', '/admin'))).status, 404);
  assert.equal((await call(env, req('PUT', '/inbox', { token: RD }))).status, 405);
});
test('erreur interne : message générique, aucun détail', async () => {
  const env = mkEnv(); env.INBOX.list = async () => { throw new Error('secret interne ' + DEP); };
  const r = await call(env, req('GET', '/inbox', { token: RD }));
  assert.equal(r.status, 500); assert.ok(!(await r.text()).includes('secret'));
});
