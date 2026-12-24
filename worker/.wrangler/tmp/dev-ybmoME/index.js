var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
var TTL_SECONDS = 7 * 24 * 3600;
var MAX_BODY = 1e5;
var MAX_PENDING = 20;
var MIN_TOKEN_LEN = 24;
var ID_RE = /^\d{4}-\d{2}-\d{2}-[a-f0-9]{12}$/;
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var enc = new TextEncoder();
async function sha256hex(s) {
  const b = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
__name(sha256hex, "sha256hex");
function sameHex(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
__name(sameHex, "sameHex");
var tokenList = /* @__PURE__ */ __name((v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean), "tokenList");
async function tokenOk(authHeader, configured) {
  const m = /^Bearer (\S+)$/.exec(authHeader || "");
  if (!m) return false;
  const given = await sha256hex(m[1]);
  let ok = false;
  for (const t of tokenList(configured)) {
    if (t.length < MIN_TOKEN_LEN) continue;
    if (sameHex(given, await sha256hex(t))) ok = true;
  }
  return ok;
}
__name(tokenOk, "tokenOk");
function configError(env) {
  const dep = tokenList(env.DEPOSIT_TOKEN), rd = tokenList(env.READ_TOKEN);
  if (!env.INBOX) return "KV INBOX non li\xE9e";
  if (!dep.some((t) => t.length >= MIN_TOKEN_LEN) || !rd.some((t) => t.length >= MIN_TOKEN_LEN)) return "jetons absents ou trop courts (min. " + MIN_TOKEN_LEN + " caract\xE8res)";
  if (dep.some((t) => rd.includes(t))) return "DEPOSIT_TOKEN et READ_TOKEN doivent \xEAtre diff\xE9rents";
  return null;
}
__name(configError, "configError");
function corsHeaders(req, env) {
  const h = { "Vary": "Origin" };
  const origin = req.headers.get("Origin");
  if (origin && env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
  }
  return h;
}
__name(corsHeaders, "corsHeaders");
var SEC = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
var json = /* @__PURE__ */ __name((obj, status, extra) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...SEC, ...extra } }), "json");
function todayUTC() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
}
__name(todayUTC, "todayUTC");
function addDays(iso, n) {
  const d = /* @__PURE__ */ new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
__name(addDays, "addDays");
function validDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = /* @__PURE__ */ new Date(s + "T00:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
__name(validDate, "validDate");
var src_default = {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Max-Age": "600", ...SEC } });
    try {
      return await route(req, env, cors);
    } catch (e) {
      return json({ error: "Erreur interne" }, 500, cors);
    }
  }
};
async function route(req, env, cors) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/deposit" && req.method === "GET") {
    if (env.DEPOSIT_PAGE === "off") return json({ error: "Introuvable" }, 404, cors);
    return depositPage();
  }
  const isInbox = path === "/inbox" || /^\/inbox\/[^/]+$/.test(path);
  if (!isInbox) return json({ error: "Introuvable" }, 404, cors);
  const bad = configError(env);
  if (bad) return json({ error: "Service non configur\xE9" }, 503, cors);
  const auth = req.headers.get("Authorization");
  if (path === "/inbox" && req.method === "POST") {
    if (!await tokenOk(auth, env.DEPOSIT_TOKEN)) return json({ error: "Non autoris\xE9" }, 401, cors);
    return deposit(req, env, cors);
  }
  if (path === "/inbox" && req.method === "GET") {
    if (!await tokenOk(auth, env.READ_TOKEN)) return json({ error: "Non autoris\xE9" }, 401, cors);
    return list(env, cors);
  }
  if (path.startsWith("/inbox/") && req.method === "DELETE") {
    if (!await tokenOk(auth, env.READ_TOKEN)) return json({ error: "Non autoris\xE9" }, 401, cors);
    const id = decodeURIComponent(path.slice(7));
    if (!ID_RE.test(id)) return json({ error: "Identifiant invalide" }, 400, cors);
    await env.INBOX.delete("inbox:" + id);
    return new Response(null, { status: 204, headers: { ...cors, ...SEC } });
  }
  return json({ error: "M\xE9thode non autoris\xE9e" }, 405, cors);
}
__name(route, "route");
async function deposit(req, env, cors) {
  const len = parseInt(req.headers.get("Content-Length") || "0", 10);
  if (len > MAX_BODY) return json({ error: "Corps trop volumineux" }, 413, cors);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: "Corps trop volumineux" }, 413, cors);
  let body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    return json({ error: "JSON invalide" }, 400, cors);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Corps : objet { date, seance } attendu" }, 400, cors);
  const { date, seance } = body;
  if (!validDate(date)) return json({ error: "date : format AAAA-MM-JJ attendu" }, 400, cors);
  const t = todayUTC();
  if (date < addDays(t, -1) || date > addDays(t, 7)) return json({ error: "date : doit \xEAtre entre hier et dans 7 jours" }, 400, cors);
  if (!seance || typeof seance !== "object" || Array.isArray(seance) || seance.version !== 1) return json({ error: "seance : JSON v1 attendu (version = 1)" }, 400, cors);
  if (!Array.isArray(seance.exercices) || !seance.exercices.length || seance.exercices.length > 40) return json({ error: "seance.exercices : 1 \xE0 40 exercices attendus" }, 400, cors);
  const id = date + "-" + (await sha256hex(JSON.stringify(seance))).slice(0, 12);
  const key = "inbox:" + id;
  if (await env.INBOX.get(key)) return json({ id, date, duplicate: true }, 200, cors);
  const pending = await env.INBOX.list({ prefix: "inbox:", limit: MAX_PENDING + 1 });
  if (pending.keys.length >= MAX_PENDING) return json({ error: "Trop de s\xE9ances en attente (" + MAX_PENDING + ")" }, 429, cors);
  await env.INBOX.put(key, JSON.stringify({ id, date, receivedAt: Date.now(), seance }), { expirationTtl: TTL_SECONDS });
  return json({ id, date, duplicate: false, expiresInSeconds: TTL_SECONDS }, 201, cors);
}
__name(deposit, "deposit");
async function list(env, cors) {
  const res = await env.INBOX.list({ prefix: "inbox:", limit: MAX_PENDING });
  const items = [];
  for (const k of res.keys) {
    const raw = await env.INBOX.get(k.name);
    if (!raw) continue;
    try {
      const v = JSON.parse(raw);
      if (v && ID_RE.test(v.id) && v.seance && typeof v.seance === "object") items.push({ id: v.id, date: v.date, receivedAt: v.receivedAt, seance: v.seance });
    } catch (e) {
    }
  }
  items.sort((a, b) => (a.date + a.id).localeCompare(b.date + b.id));
  return json({ items }, 200, cors);
}
__name(list, "list");
function depositPage() {
  const nonceBytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...nonceBytes));
  const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Coach de Poche \u2014 d\xE9p\xF4t de s\xE9ance</title>
<style nonce="${nonce}">
body{font-family:system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;background:#0a0a0a;color:#eee}
label{display:block;margin:14px 0 6px;font-size:13px;color:#aaa}
input,textarea{width:100%;box-sizing:border-box;background:#1a1a1a;color:#eee;border:1px solid #333;border-radius:8px;padding:10px;font-size:16px}
textarea{min-height:240px;font-family:ui-monospace,monospace}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:10px;background:#c8f135;color:#0a0a0a;font-weight:600;font-size:16px}
#out{margin-top:14px;padding:10px;border-radius:8px;white-space:pre-wrap}.ok{background:#1d3318}.ko{background:#3a1717}
small{color:#888}
</style></head><body>
<h1>D\xE9p\xF4t de s\xE9ance</h1>
<p><small>Le jeton de d\xE9p\xF4t se saisit ici uniquement. Il reste en m\xE9moire dans cette page et n'est envoy\xE9 qu'\xE0 ce service.</small></p>
<label for="t">Jeton de d\xE9p\xF4t</label><input id="t" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
<label for="d">Date de la s\xE9ance</label><input id="d" type="date">
<label for="j">JSON v1 de la s\xE9ance</label><textarea id="j" spellcheck="false" autocapitalize="off" placeholder='{"version":1,"nom":"\u2026","exercices":[\u2026]}'></textarea>
<button id="b" type="button">D\xE9poser</button><div id="out" role="status"></div>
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
    out.textContent=r.ok?(j.duplicate?'D\xE9j\xE0 d\xE9pos\xE9e (id '+j.id+').':'D\xE9pos\xE9e (id '+j.id+'). Conserv\xE9e 7 jours maximum.'):('Refus\xE9 ('+r.status+') : '+(j.error||'erreur'));
  }catch(e){out.className='ko';out.textContent='R\xE9seau indisponible.'}
});
<\/script></body></html>`;
  return new Response(html, { status: 200, headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    "X-Frame-Options": "DENY",
    ...SEC
  } });
}
__name(depositPage, "depositPage");

// ../../build/wr/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../build/wr/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-C9mm0a/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = src_default;

// ../../build/wr/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-C9mm0a/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
