# E2E « état de forme » : vrai Worker forme (wrangler dev, workerd + KV LOCALE) + PWA dans Chrome en vue iPhone.
# SIMULÉ : pas de vrai Cloudflare, pas d'iPhone/Safari, pas d'Apple Watch ni de Raccourci. Toutes les valeurs sont FICTIVES.
# Prérequis : wrangler dev (forme/) sur 127.0.0.1:8788 avec HEALTH_WRITE_TOKEN/HEALTH_READ_TOKEN ci-dessous (--var),
#             ALLOWED_ORIGIN=http://127.0.0.1:8123, --persist-to /tmp/kv_forme ; journal wrangler dans /tmp/wr_forme.log.
import json, sys, threading, http.server, socketserver, functools, urllib.request, os, glob, sqlite3, datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
W = 'http://127.0.0.1:8788'
WT = 'hw_e2e_cccccccccccccccccccccccccccccccccc'   # jeton d'écriture FICTIF
RT = 'hr_e2e_dddddddddddddddddddddddddddddddddd'   # jeton de lecture FICTIF
SEANCE_RT = 'rd_e2e_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'  # jeton de lecture de la BOÎTE de séances (autre Worker)
SHOTS = os.environ.get('SHOTS', '/tmp/shots_forme'); os.makedirs(SHOTS, exist_ok=True)
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 8123), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
APP = 'http://127.0.0.1:8123/index.html'
res = []
def check(n, c, x=''):
    res.append(bool(c)); print('PASS' if c else 'FAIL', n, '' if c else x)

PAR = ZoneInfo('Europe/Paris')
now = datetime.datetime.now(PAR)
today = now.date().isoformat()
def day(off): return (now.date() + datetime.timedelta(days=off)).isoformat()
def payload(**kw):
    p = {"type": "etat_forme", "version": 1, "source": "apple_health", "date": today,
         "captured_at": now.isoformat(timespec='seconds'), "sleep_minutes": 437, "hrv_sdnn_ms": 47.3, "hrv_count": 11,
         "resting_hr_bpm": 53, "resting_hr_date": today}
    p.update(kw); return p
def api(method, path, token=None, body=None):
    r = urllib.request.Request(W + path, method=method, data=None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode()),
                               headers={**({'Authorization': 'Bearer ' + token} if token else {}), 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(r) as x: t = x.read().decode(); return x.status, (json.loads(t) if t else None)
    except urllib.error.HTTPError as e:
        t = e.read().decode(); return e.code, (json.loads(t) if t else None)
def reset(): api('DELETE', '/forme', RT)
def deposit(**kw): return api('POST', '/forme', WT, payload(**kw))

# graine locale fictive : n jours de baseline (HRV ~50 ms, FC repos ~54 bpm)
def seed_hist(n, hrv=50.0, rhr=54):
    return [{"d": day(-i), "s": 430, "h": hrv + (i % 3), "c": 12, "r": rhr + (i % 2), "rd": day(-i)} for i in range(1, n + 1)]
SEED_INBOX = [{"id": today + '-0123456789ab', "date": today, "receivedAt": int(now.timestamp() * 1000), "seance": {"version": 1, "nom": "TITAN fictif", "exercices": [
    {"nom": "Reverse Curl", "chargeMode": "total", "series": [{"reps": 10, "kg": 20}] * 4},
    {"nom": "Reverse Curl", "chargeMode": "total", "series": [{"reps": 10, "kg": 20}] * 3},
    {"nom": "Reverse Curl", "chargeMode": "total", "phase": "warmup", "series": [{"reps": 10, "kg": 10}] * 2}]}}]

UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, user_agent=UA)
    errors, dialogs, reqs = [], [], []
    def mk():
        pg = ctx.new_page(); pg.set_default_timeout(8000)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('request', lambda r: reqs.append((r.method, r.url)) if r.url.startswith(W) else None)
        pg.on('dialog', lambda d: (dialogs.append(d.message), d.accept()))
        return pg
    def load(pg):
        pg.goto(APP); pg.wait_for_function('typeof db !== "undefined" && db'); pg.wait_for_timeout(700)
    def mt(pg, label): pg.locator('#forme-modal').get_by_role('button', name=label, exact=True).tap()
    def sync(pg): pg.evaluate('(()=>{ formeLastSync=0; syncForme(true); })()'); pg.wait_for_timeout(900)
    def ls(pg, k, v): pg.evaluate('([k,v])=>localStorage.setItem(k,JSON.stringify(v))', [k, v])
    card = lambda pg: pg.inner_text('#forme-card') if pg.locator('#forme-card .forme-card').count() else ''
    hist = lambda pg: pg.evaluate('async()=>(await dbAll()).map(s=>s.name)')
    reset()

    # ── 0. non configuré : rien d'affiché, aucun appel réseau
    pg = mk(); load(pg)
    pg.evaluate('''async()=>{await dbPut({id:'old',startTime:Date.now()-1e8,name:'Pecs',exercices:[],duration:1,photos:[],notes:''});localStorage.setItem('groq_key','KEEP');await loadHome()}''')
    check('non configuré : aucune carte, aucun appel Worker, texte facultatif', card(pg) == '' and 'Non configuré' in pg.inner_text('#forme-cfg-sub') and not reqs, str(reqs))

    # ── 1. Worker : jetons inversés / invalides / champs interdits / TTL / doublon (API réelle)
    check('POST sans jeton → 401', api('POST', '/forme', None, payload())[0] == 401)
    check('jeton de LECTURE ne peut pas écrire → 401', api('POST', '/forme', RT, payload())[0] == 401)
    check('jeton d\'ÉCRITURE ne peut pas lire → 401', api('GET', '/forme', WT)[0] == 401)
    check('jeton d\'ÉCRITURE ne peut pas effacer → 401', api('DELETE', '/forme', WT)[0] == 401)
    check('jeton de la boîte de séances refusé par la passerelle forme', api('GET', '/forme', SEANCE_RT)[0] == 401)
    for name, kw in [('champ interdit (poids)', {'weight_kg': 70}), ('champ interdit (GPS)', {'latitude': 1.0}), ('sommeil en texte', {'sleep_minutes': '437'}),
                     ('VFC hors plage', {'hrv_sdnn_ms': 900}), ('date périmée', {'date': day(-5), 'captured_at': (now - datetime.timedelta(days=5)).isoformat(timespec='seconds'), 'resting_hr_date': day(-5)})]:
        code, j = deposit(**kw)
        check('refus : ' + name + ' → 400', code == 400 and 'latest' not in str(j), f'{code} {j}')
    check('rien n\'a été stocké après ces refus', api('GET', '/forme', RT)[1] == {'latest': None})
    code, j = api('POST', '/forme', WT, json.dumps(payload()).encode() + b' ' * 2000)
    check('corps trop volumineux → 413', code == 413, code)
    code, j = deposit()
    check('dépôt valide → 201 (TTL 48 h annoncé)', code == 201 and j.get('expiresInSeconds') == 172800, f'{code} {j}')
    check('dépôt identique → 200 duplicate', api('POST', '/forme', WT, payload())[1].get('duplicate') is True)
    code, j = api('POST', '/forme', WT, payload(captured_at=(now - datetime.timedelta(minutes=30)).isoformat(timespec='seconds')))
    check('capture plus ancienne le même jour (rejeu) → 409', code == 409, f'{code} {j}')
    # TTL réel dans le KV local (miniflare sqlite) : expiration ≈ maintenant + 48 h
    exp = None
    for f in glob.glob('/tmp/kv_forme/**/*.sqlite', recursive=True):
        try:
            for row in sqlite3.connect(f).execute('select key, expiration from _mf_entries'):
                if row[0] == 'latest': exp = row[1]
        except Exception: pass
    import time as _t
    if exp is not None:
        exp = exp / 1000 if exp > 1e12 else exp
        check('TTL réel dans le KV local ≈ 48 h', 47.5 * 3600 < exp - _t.time() <= 48 * 3600 + 5, exp - _t.time())
    else: check('TTL réel dans le KV local (lecture sqlite miniflare)', False, 'expiration introuvable')
    reset()

    # ── 2. configuration dans l'app
    pg.tap('#btn-forme-cfg')
    pg.fill('#forme-url', 'http://example.com'); pg.fill('#forme-token', RT); mt(pg, 'Enregistrer et tester')
    check('refus d\'une adresse http non locale', 'Adresse invalide' in pg.inner_text('#forme-status') and pg.evaluate('localStorage.getItem("forme_cfg")') is None)
    pg.fill('#forme-url', W); pg.fill('#forme-token', 'court'); mt(pg, 'Enregistrer et tester')
    check('refus d\'un jeton trop court', 'trop court' in pg.inner_text('#forme-status'))
    for bad, nom in [(WT, 'jeton d\'ÉCRITURE saisi à la place de la lecture'), (SEANCE_RT, 'jeton de la boîte de séances')]:
        pg.fill('#forme-token', bad); mt(pg, 'Enregistrer et tester'); pg.wait_for_timeout(900)
        check(nom + ' → « Jeton refusé »', 'refusé' in pg.inner_text('#forme-status'), pg.inner_text('#forme-status'))
    pg.fill('#forme-token', RT); mt(pg, 'Enregistrer et tester'); pg.wait_for_timeout(1200)
    check('bon jeton, aucune donnée → connecté, pas de donnée récente', 'aucune donnée récente' in pg.inner_text('#forme-status'), pg.inner_text('#forme-status'))
    pg.evaluate('closeFormeCfg()')
    check('état « Indisponible » : séance préparée conservée telle quelle', 'Indisponible' in card(pg) and 'reste telle quelle' in pg.inner_text('#forme-sugg'), card(pg))
    pg.screenshot(path=f'{SHOTS}/F1_indisponible.png')

    # ── 3. données fraîches, baseline en construction → normal, aucune comparaison
    ls(pg, 'inbox', SEED_INBOX); pg.evaluate('renderInbox()')
    code, _ = deposit(); sync(pg)
    t = card(pg)
    check('carte : sommeil 7h17, VFC 47 ms, FC repos 53 bpm', '7h17' in t and '47 ms' in t and '53 bpm' in t, t)
    check('qualité visible : source, heure de capture, nombre d\'échantillons VFC', 'Apple Santé' in t and 'capté' in t and '11 échantillons' in t, t)
    check('baseline en construction : pas de comparaison, état Normal', 'en construction 0/7' in t and 'Normal' in t, t)
    check('suggestion normale : aucun ajustement', 'Aucun ajustement' in pg.inner_text('#forme-sugg'))
    pg.screenshot(path=f'{SHOTS}/F2_normal_baseline_en_construction.png')

    # ── 4. baseline 9 jours + deux signaux objectifs concordants → prudence ; séance non modifiée
    ls(pg, 'forme_hist', seed_hist(9))
    reset(); deposit(sleep_minutes=330, hrv_sdnn_ms=38.0, hrv_count=12, resting_hr_bpm=60)
    snap0 = pg.evaluate('JSON.stringify([localStorage.getItem("inbox"),localStorage.getItem("cs_draft"),CS])'); h0 = hist(pg)
    sync(pg); t = card(pg)
    check('baseline 14 j visible (VFC ~51 ms, FC repos ~54 bpm)', 'VFC 5' in t and 'FC repos 5' in t and 'construction' not in t, t)
    check('plusieurs signaux concordants → Prudence', 'Prudence' in t and 'VFC basse' in t and 'FC repos haute' in t and 'sommeil court' in t, t)
    sg = pg.inner_text('#forme-sugg')
    check('suggestion : −10 % charge, −1 série (≈ 7 au lieu de 9), repos +30 s, nom de la séance', '−10 %' in sg and '7 séries au lieu de 9' in sg and '+30 s' in sg and 'TITAN fictif' in sg, sg)
    check('jamais de hausse de charge suggérée', not any(w in sg.lower() for w in ['augment', 'hausse', 'monte', '+5', '+10 %']), sg)
    check('rien n\'est modifié automatiquement (boîte, brouillon, séance en cours, historique)', pg.evaluate('JSON.stringify([localStorage.getItem("inbox"),localStorage.getItem("cs_draft"),CS])') == snap0 and hist(pg) == h0 == ['Pecs'])
    pg.screenshot(path=f'{SHOTS}/F3_prudence.png')

    # ── 5. une seule mesure isolée → pas d'ajustement ; jamais de hausse
    reset(); deposit(hrv_sdnn_ms=38.0); sync(pg)
    check('une seule mesure atypique → Normal, aucun ajustement', 'Normal' in card(pg) and 'isolé' in card(pg) and 'Aucun ajustement' in pg.inner_text('#forme-sugg'), card(pg))
    reset(); deposit(hrv_sdnn_ms=80.0, hrv_count=12, sleep_minutes=500, resting_hr_bpm=48); sync(pg)
    check('excellentes mesures → toujours aucune hausse suggérée', 'Aucun ajustement' in pg.inner_text('#forme-sugg') and 'augment' not in pg.inner_text('#forme-sugg').lower())
    reset(); deposit(hrv_sdnn_ms=30.0, hrv_count=2); sync(pg)
    check('VFC avec 2 échantillons seulement → écartée (qualité)', 'trop peu d\'échantillons' in card(pg) and 'VFC basse' not in card(pg), card(pg))

    # ── 6. le ressenti prime
    reset(); deposit(sleep_minutes=330, hrv_sdnn_ms=38.0, hrv_count=12, resting_hr_bpm=60); sync(pg)
    for k in ['fatigue', 'sommeil', 'courb', 'douleur']: pg.locator(f'.forme-opt[data-k="{k}"][data-v="0"]').tap()
    check('ressenti entièrement bon + 3 signaux objectifs (limite) → Prudence', 'Prudence' in card(pg))
    reset(); deposit(sleep_minutes=330, hrv_sdnn_ms=38.0, hrv_count=12, resting_hr_bpm=53); sync(pg)
    check('ressenti entièrement bon + 2 signaux objectifs → Normal, « le ressenti prime »', 'Normal' in card(pg) and 'ressenti' in card(pg).lower() and 'prime' in card(pg), card(pg))
    reset(); deposit(); sync(pg)
    pg.locator('.forme-opt[data-k="douleur"][data-v="1"]').tap()
    check('douleur gênante + mesures parfaites → Prudence', 'Prudence' in card(pg) and 'Douleur gênante' in pg.inner_text('#forme-sugg'))
    pg.locator('.forme-opt[data-k="douleur"][data-v="2"]').tap()
    check('douleur vive → conseil prudent non médical (professionnel de santé), pas de diagnostic', 'professionnel de santé' in pg.inner_text('#forme-sugg') and 'diagnostic' not in card(pg).lower())
    pg.locator('.forme-opt[data-k="douleur"][data-v="2"]').tap()   # re-tap = désélection
    pg.locator('.forme-opt[data-k="fatigue"][data-v="2"]').tap(); pg.locator('.forme-opt[data-k="courb"][data-v="2"]').tap()
    check('fatigue forte + courbatures fortes → Prudence', 'Prudence' in card(pg))
    check('ressenti stocké localement (jour courant, pas d\'envoi réseau)', pg.evaluate('JSON.parse(localStorage.getItem("forme_felt")).date') == today and all(m == 'GET' or m == 'DELETE' for m, u in reqs))
    # ressenti d'un autre jour ignoré
    ls(pg, 'forme_felt', {"date": day(-1), "fatigue": 2, "sommeil": 2, "courb": 2, "douleur": 2}); pg.evaluate('renderForme()')
    check('ressenti de la veille ignoré', 'Prudence' not in card(pg), card(pg))
    pg.screenshot(path=f'{SHOTS}/F4_ressenti.png')

    # ── 7. donnée périmée / permission refusée / aucune mesure
    reset()
    ls(pg, 'forme_latest', {"type": "etat_forme", "version": 1, "source": "apple_health", "date": day(-1), "captured_at": (now - datetime.timedelta(days=1)).isoformat(timespec='seconds'), "sleep_minutes": 400, "hrv_sdnn_ms": 45.0, "hrv_count": 10, "resting_hr_bpm": 55, "resting_hr_date": day(-1)})
    ls(pg, 'forme_felt', {"date": "1999-01-01"}); pg.evaluate('renderForme()')
    check('donnée de la veille → périmée, Indisponible, séance inchangée', 'Indisponible' in card(pg) and 'périmée' in card(pg) and 'reste telle quelle' in pg.inner_text('#forme-sugg'), card(pg))
    code, j = deposit(sleep_minutes=None, hrv_sdnn_ms=None, hrv_count=None, resting_hr_bpm=None, resting_hr_date=None)
    check('permissions refusées (toutes valeurs null) → 422, rien stocké', code == 422 and api('GET', '/forme', RT)[1] == {'latest': None}, f'{code} {j}')
    reset(); deposit(sleep_minutes=None, hrv_sdnn_ms=None, hrv_count=None); sync(pg)
    t = card(pg)
    check('sommeil/VFC absents = « — » (jamais 0), FC repos seule suffit', '—' in t and '0h00' not in t and '53 bpm' in t, t)
    reset(); deposit(resting_hr_date=day(-1), sleep_minutes=None, hrv_sdnn_ms=None, hrv_count=None); sync(pg)
    check('FC repos de la veille signalée « (veille) »', '(veille)' in card(pg), card(pg))

    # ── 8. source multiple : une seule donnée agrégée, aucun champ parasite stocké
    reset(); deposit(); got = api('GET', '/forme', RT)[1]['latest']
    check('agrégat stocké = liste blanche exacte (aucun champ parasite)', sorted(got) == sorted(['type', 'version', 'source', 'date', 'captured_at', 'sleep_minutes', 'hrv_sdnn_ms', 'hrv_count', 'resting_hr_bpm', 'resting_hr_date']), sorted(got))

    # ── 9. réseau absent : l'app ne casse pas, la dernière donnée reste affichée
    sync(pg); before = card(pg)
    ctx.set_offline(True); pg.evaluate('(()=>{ formeLastSync=0; syncForme(true); })()'); pg.wait_for_timeout(1500)
    check('réseau absent : statut « Hors connexion », carte conservée, aucune erreur JS', pg.evaluate('formeStatus') == 'Hors connexion' and card(pg) == before and not errors, pg.evaluate('formeStatus'))
    ctx.set_offline(False)

    # ── 10. revalidation côté app : donnée corrompue reçue du serveur refusée
    bad = {"type": "etat_forme", "version": 1, "source": "apple_health", "date": today, "captured_at": now.isoformat(timespec='seconds'), "sleep_minutes": 437, "poids": 80}
    ok_client = pg.evaluate('(o)=>formeValidate(o, Date.now()).ok', bad)
    check('validation côté app : champ inconnu refusé', ok_client is False)
    v = json.load(open(os.path.join(ROOT, 'tests', 'forme-vectors.json'))); vnow = int(datetime.datetime.fromisoformat(v['now']).timestamp() * 1000)
    bad_cases = []
    for c in v['cases']:
        o = dict(v['base']); o.update(c.get('patch', {}))
        for k in c.get('remove', []): o.pop(k, None)
        exp_ok = c['ok'] or c.get('code') == 'captured_at_perime'  # l'app n'applique pas la limite d'âge : elle affiche « périmée »
        r = pg.evaluate('([o,n])=>formeValidate(o,n)', [o, vnow])
        if r['ok'] != exp_ok or (not exp_ok and c['code'] not in r['errors']): bad_cases.append((c['name'], r))
    check(f'vecteurs partagés ({len(v["cases"])} cas) : l\'app valide comme le Worker', not bad_cases, str(bad_cases))

    # ── 10b. réponse tardive après déconnexion / effacement / changement de config : jamais de repeuplement
    held = []
    def hold(route):
        if route.request.method == 'GET': held.append(route)
        else: route.continue_()
    def release(i=0):
        held.pop(i).continue_(); pg.wait_for_timeout(900)
    KEYS = ['forme_latest', 'forme_hist', 'forme_felt']
    nokeys = lambda ks: all(pg.evaluate(f'localStorage.getItem("{k}")') is None for k in ks)
    def start_delayed():
        reset(); deposit(); pg.evaluate('([u,t])=>localStorage.setItem("forme_cfg",JSON.stringify({url:u,token:t}))', [W, RT])
        for k in KEYS: pg.evaluate(f'localStorage.removeItem("{k}")')
        pg.evaluate('renderForme()'); held.clear()
        pg.evaluate('(()=>{ formeLastSync=0; syncForme(true); })()')
        for _ in range(40):
            if held: break
            pg.wait_for_timeout(100)
        return bool(held)
    pg.route('**/forme', hold)
    check('réponse retardée : requête bien retenue', start_delayed())
    pg.evaluate('clearFormeCfg()'); release()
    check('déconnexion pendant la réponse : rien n\'est réécrit (mesures, baseline, jeton), carte masquée',
          nokeys(KEYS + ['forme_cfg']) and card(pg) == '' and 'Données reçues' not in pg.evaluate('formeStatus'), pg.evaluate('formeStatus'))
    check('synchro suivante possible après reconnexion (verrou libéré)', pg.evaluate('formeSyncing') is False)
    check('start_delayed : effacement local', start_delayed())
    pg.evaluate('clearFormeLocal()'); release()
    check('effacement local pendant la réponse : mesures/baseline non repeuplées', nokeys(KEYS))
    pg.evaluate('(()=>{ formeLastSync=0; syncForme(true); })()')
    for _ in range(40):
        if held: break
        pg.wait_for_timeout(100)
    release()
    check('(documenté) une synchro ultérieure recharge la copie cloud tant qu\'elle existe', pg.evaluate('localStorage.getItem("forme_latest")') is not None)
    check('start_delayed : changement de config', start_delayed())
    pg.evaluate('closeFormeCfg(); openFormeCfg()'); pg.fill('#forme-url', W); pg.fill('#forme-token', RT); mt(pg, 'Enregistrer et tester')
    for _ in range(40):
        if len(held) >= 2: break
        pg.wait_for_timeout(100)
    check('changement de config : ancienne requête + nouvelle requête retenues', len(held) == 2, len(held))
    release(0)
    check('ancienne réponse (ancienne config) ignorée', nokeys(['forme_latest', 'forme_hist']))
    release(0)
    check('réponse de la nouvelle config appliquée', pg.evaluate('localStorage.getItem("forme_latest")') is not None and 'Connectée' in pg.evaluate('formeStatus'), pg.evaluate('formeStatus'))
    check('aucune mesure ni jeton dans le statut d\'erreur', not any(x in pg.evaluate('formeStatus') for x in ['437', '47.3', RT]))
    pg.unroute('**/forme', hold); pg.evaluate('closeFormeCfg()')
    check('aucune erreur JS pendant ces scénarios', not errors, errors)

    # ── 11. effacement, purge cloud, déconnexion
    reset(); deposit(); sync(pg)
    check('historique local alimenté (baseline)', pg.evaluate('getFormeHist().some(x=>x.d===%r)' % today))
    pg.tap('#btn-forme-cfg'); mt(pg, 'Supprimer la copie cloud'); pg.wait_for_timeout(800)
    check('purge cloud depuis l\'app → serveur vide', api('GET', '/forme', RT)[1] == {'latest': None} and 'supprimée' in pg.inner_text('#forme-status'))
    mt(pg, 'Effacer mes données locales'); pg.wait_for_timeout(300)
    check('effacement local : mesures, baseline, ressenti supprimés ; jeton conservé', all(pg.evaluate(f'localStorage.getItem("{k}")') is None for k in ['forme_latest', 'forme_hist', 'forme_felt']) and pg.evaluate('localStorage.getItem("forme_cfg")') is not None)
    deposit(); sync(pg)
    mt(pg, 'Déconnecter'); pg.wait_for_timeout(300)
    check('déconnexion : jeton + toutes les données locales supprimés, carte masquée', all(pg.evaluate(f'localStorage.getItem("{k}")') is None for k in ['forme_cfg', 'forme_latest', 'forme_hist', 'forme_felt']) and card(pg) == '')
    n_reqs = len(reqs); pg.evaluate('(()=>{ formeLastSync=0; syncForme(true); })()'); pg.wait_for_timeout(500)
    check('après déconnexion : plus aucun appel réseau', len(reqs) == n_reqs)

    # ── 12. confidentialité : méthodes, URL, journaux, données non liées
    check('la PWA n\'utilise que GET/DELETE (jamais POST/PUT vers la passerelle)', all(m in ('GET', 'DELETE') for m, u in reqs), set(m for m, u in reqs))
    check('aucune mesure ni jeton dans les URL', all('?' not in u and not any(s in u for s in ['437', '47.3', RT, WT]) for m, u in reqs))
    check('clé Groq et historique de séances intacts', pg.evaluate('localStorage.getItem("groq_key")') == 'KEEP' and hist(pg) == ['Pecs'])
    log = open('/tmp/wr_forme.log', errors='ignore').read() if os.path.exists('/tmp/wr_forme.log') else ''
    leaks = [s for s in [WT, RT, SEANCE_RT, '"sleep_minutes"', '47.3', 'hrv_sdnn', 'resting_hr'] if s in log]
    check('journal wrangler : aucune mesure ni jeton (journal lu : %d octets)' % len(log), len(log) > 0 and not leaks, leaks)
    check('aucune erreur JS pendant tout le parcours', not errors, errors)
    pg.close(); ctx.close(); b.close()

print(f'\n{sum(res)}/{len(res)} checks')
sys.exit(0 if all(res) else 1)
