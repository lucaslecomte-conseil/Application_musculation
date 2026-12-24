# Test de bout en bout : vrai Worker (wrangler dev, workerd + KV LOCALE) + PWA dans Chrome en vue iPhone.
# Simulé : pas de vrai Cloudflare, pas de vrai iPhone/Safari. Voir worker/README.md.
# Prérequis : wrangler dev sur 127.0.0.1:8787 avec ALLOWED_ORIGIN=http://127.0.0.1:8123 et les jetons ci-dessous.
import json, sys, threading, http.server, socketserver, functools, urllib.request, os
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
W = 'http://127.0.0.1:8787'
DEP = 'dep_e2e_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
RD = 'rd_e2e_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 8123), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
APP = 'http://127.0.0.1:8123/index.html'
res = []
def check(n, c, x=''):
    res.append(bool(c)); print('PASS' if c else 'FAIL', n, '' if c else x)

import datetime
today = datetime.date.today().isoformat()
def api(method, path, token=None, body=None):
    r = urllib.request.Request(W + path, method=method, data=None if body is None else json.dumps(body).encode(),
                               headers={**({'Authorization': 'Bearer ' + token} if token else {}), 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(r) as x: t = x.read().decode(); return x.status, (json.loads(t) if t else None)
    except urllib.error.HTTPError as e:
        t = e.read().decode(); return e.code, (json.loads(t) if t else None)
def seance(nom, kg=20): return {"version":1,"nom":nom,"exercices":[{"nom":"Reverse Curl","chargeMode":"total","series":[{"reps":10,"kg":kg},{"reps":8,"kg":kg+2.5}]}]}
def deposit(nom, kg=20, date=None): return api('POST', '/inbox', DEP, {"date": date or today, "seance": seance(nom, kg)})
def server_items(): return api('GET', '/inbox', RD)[1]['items']

UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, is_mobile=True, has_touch=True, user_agent=UA)
    errors, dialogs, st = [], [], {'accept': True}
    reqs = []
    def mk():
        pg = ctx.new_page(); pg.set_default_timeout(8000)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('request', lambda r: reqs.append(r.url) if r.url.startswith(W) else None)
        pg.on('dialog', lambda d: (dialogs.append(d.message), d.accept() if st['accept'] else d.dismiss()))
        return pg
    def load(pg, url=APP):
        pg.goto(url); pg.wait_for_function('typeof db !== "undefined" && db'); pg.wait_for_timeout(700)
    hist = lambda pg: pg.evaluate('async()=>(await dbAll()).map(s=>s.name)')

    # ── 0. non configuré : aucun appel réseau vers le Worker
    pg = mk(); load(pg)
    pg.evaluate('''async()=>{await dbPut({id:'old',startTime:Date.now()-1e8,name:'Pecs',exercices:[],duration:1,photos:[],notes:''});await bodyPut({id:'b1',date:Date.now(),weight:75});localStorage.setItem('groq_key','KEEP');await loadHome()}''')
    check('non configurée : texte facultatif, aucun appel Worker', 'Non configurée' in pg.inner_text('#inbox-cfg-sub') and not reqs, str(reqs))

    # ── 1. dépôt serveur puis configuration dans l'app
    code, j = deposit('Jambes du jour')
    check('dépôt réel (Worker local) → 201', code == 201, str(j))
    pg.tap('#btn-inbox-cfg')
    pg.fill('#inbox-url', 'http://example.com'); pg.fill('#inbox-token', RD); pg.tap('text=Enregistrer et tester')
    check('refus d\'une adresse http non locale', 'Adresse invalide' in pg.inner_text('#inbox-status') and pg.evaluate('localStorage.getItem("inbox_cfg")') is None)
    pg.fill('#inbox-url', W); pg.fill('#inbox-token', 'court'); pg.tap('text=Enregistrer et tester')
    check('refus d\'un jeton trop court', 'trop court' in pg.inner_text('#inbox-status'))
    pg.fill('#inbox-token', 'x' * 40); pg.tap('text=Enregistrer et tester'); pg.wait_for_timeout(800)
    check('mauvais jeton → « Jeton refusé »', 'refusé' in pg.inner_text('#inbox-status'))
    pg.fill('#inbox-token', RD); pg.tap('text=Enregistrer et tester'); pg.wait_for_timeout(1200)
    check('bon jeton → connectée', 'Connectée' in pg.inner_text('#inbox-status'), pg.inner_text('#inbox-status'))
    pg.evaluate('closeInboxCfg()')
    check('carte « Séance prête » affichée', 'Jambes du jour' in pg.inner_text('#inbox-card') and 'pas encore démarrée' in pg.inner_text('#inbox-card'))
    pg.screenshot(path='/home/claude/build/shots/I1_inbox_card.png')
    check('copie serveur supprimée après réception (ack)', server_items() == [])
    check('rien dans l\'historique, aucun brouillon', hist(pg) == ['Pecs'] and pg.evaluate('CS') is None and pg.evaluate('localStorage.getItem("cs_draft")') is None)

    # ── 2. déduplication
    pg.reload(); pg.wait_for_function('typeof db !== "undefined" && db'); pg.wait_for_timeout(900)
    check('rechargement : une seule carte', pg.locator('.inbox-item').count() == 1)
    deposit('Jambes du jour')   # même contenu redéposé (l'ack a libéré la clé côté serveur)
    pg.evaluate('inboxLastSync=0; syncInbox(false)'); pg.wait_for_timeout(1000)
    check('redépôt identique : pas de doublon (id déjà vu)', pg.locator('.inbox-item').count() == 1 and server_items() == [])

    # ── 3. mode hors connexion : boîte locale + import manuel OK
    # (l'app n'a pas de service worker : on coupe le réseau app ouverte, on ne recharge pas la page)
    ctx.set_offline(True)
    pg.evaluate('inboxLastSync=0; syncInbox(true)'); pg.wait_for_timeout(1500)
    check('hors connexion : statut « Hors connexion », séance locale toujours là, pas d\'erreur', pg.evaluate('inboxStatus') == 'Hors connexion' and pg.locator('.inbox-item').count() == 1 and not errors, pg.evaluate('inboxStatus'))
    pg.tap('#btn-import'); pg.fill('#imp-text', json.dumps(seance('Manuel'))); pg.locator('#imp-step-input').get_by_role('button', name='Aperçu', exact=True).tap()
    check('hors connexion : import manuel fonctionne', pg.locator('#imp-step-preview').is_visible())
    pg.evaluate('closeImportModal()')
    ctx.set_offline(False)

    # ── 4. aperçu depuis la boîte → séance modifiable non cochée, brouillon, retrait de la boîte
    pg.tap('text=Voir l\'aperçu')
    check('aperçu depuis la boîte (même validation)', pg.locator('#imp-step-preview').is_visible() and '2×' not in pg.inner_text('#imp-preview') and '22.5 kg total' in pg.inner_text('#imp-preview'))
    pg.screenshot(path='/home/claude/build/shots/I2_inbox_preview.png')
    pg.tap('#imp-confirm')
    cs = pg.evaluate('CS')
    check('séance ouverte non cochée + brouillon', cs['name']=='Jambes du jour' and all(not s['done'] for s in cs['exercices'][0]['series']) and pg.evaluate('localStorage.getItem("cs_draft")') is not None)
    check('retirée de la boîte une fois ouverte', pg.evaluate('getInbox().length') == 0)
    check('historique inchangé tant que non enregistrée', hist(pg) == ['Pecs'])

    # ── 5. brouillon en cours : jamais remplacé automatiquement ni sans confirmation
    deposit('Dos du lendemain', 30, (datetime.date.today()+datetime.timedelta(days=1)).isoformat())
    pg.evaluate('goTo("s-home"); inboxLastSync=0; syncInbox(false)'); pg.wait_for_timeout(1000)
    check('nouvelle séance reçue pendant un brouillon : carte ajoutée, brouillon intact', pg.locator('.inbox-item').count() == 1 and pg.evaluate('CS.name') == 'Jambes du jour')
    pg.tap('text=Voir l\'aperçu')
    check('aperçu signale le brouillon', 'déjà en cours' in pg.inner_text('#imp-preview') and 'Remplacer' in pg.inner_text('#imp-confirm'))
    st['accept'] = False; dialogs.clear(); pg.tap('#imp-confirm')
    check('refus → brouillon conservé, séance reste dans la boîte', len(dialogs)==1 and pg.evaluate('CS.name')=='Jambes du jour' and pg.evaluate('getInbox().length')==1)
    pg.evaluate('closeImportModal()')
    st['accept'] = True
    # reprise au premier plan (visibilitychange)
    deposit('Pecs bis', 40)
    pg.evaluate('''()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'});inboxLastSync=0;document.dispatchEvent(new Event('visibilitychange'))}''')
    pg.wait_for_timeout(1000)
    check('retour au premier plan → récupération', pg.locator('.inbox-item').count() == 2)
    # accepter le remplacement
    pg.locator('.inbox-item >> nth=0').get_by_text("Voir l'aperçu").tap(); pg.tap('#imp-confirm')
    check('accepté → brouillon remplacé', pg.evaluate('CS.name') in ('Dos du lendemain', 'Pecs bis') and pg.evaluate('getInbox().length') == 1)

    # ── 6. contenu hostile ou invalide
    pg.evaluate('localStorage.removeItem("cs_draft"); CS=null; clearInterval(sTI); goTo("s-home"); closeImportModal()')
    pg.evaluate('window.__x=0')
    api('POST', '/inbox', DEP, {"date": today, "seance": {"version":1,"nom":"<img src=x onerror=window.__x=1>","exercices":[{"nom":"Reverse Curl","chargeMode":"total","series":[{"reps":5,"kg":1}]}]}})
    api('POST', '/inbox', DEP, {"date": today, "seance": {"version":1,"nom":"Inconnue","exercices":[{"nom":"Zzz Exo","series":[{"reps":5}]}]}})
    pg.evaluate('inboxLastSync=0; syncInbox(false)'); pg.wait_for_timeout(1000)
    check('nom HTML affiché en texte, aucun script exécuté', pg.evaluate('window.__x') == 0 and pg.locator('#inbox-card img').count() == 0 and '<img' in pg.inner_text('#inbox-card'))
    pg.locator('.inbox-item', has_text='Inconnue').get_by_text("Voir l'aperçu").tap()
    check('séance invalide → erreur claire, rien créé, reste dans la boîte', 'non reconnu' in pg.inner_text('#imp-errors') and pg.evaluate('CS') is None)
    pg.evaluate('closeImportModal()')
    pg.locator('.inbox-item', has_text='Inconnue').get_by_text('Ignorer').tap()
    check('Ignorer (avec confirmation) la retire', 'Inconnue' not in pg.inner_text('#inbox-card'))
    pg.locator('.inbox-item', has_text='<img').get_by_text("Voir l'aperçu").tap()
    check('nom hostile refusé par la validation', 'interdits' in pg.inner_text('#imp-errors') and pg.evaluate('window.__x') == 0)
    pg.evaluate('closeImportModal()')

    # ── 7. péremption locale 7 jours
    pg.evaluate('''()=>{const a=getInbox();a.forEach(x=>x.receivedAt=Date.now()-8*24*3600*1000);localStorage.setItem('inbox',JSON.stringify(a))}''')
    check('éléments locaux > 7 jours purgés', pg.evaluate('getInbox().length') == 0)

    # ── 8. page de dépôt (navigateur de Dot) : jeton saisi dans la page, jamais stocké
    dp = mk(); con = []
    dp.on('console', lambda m: con.append(m.text) if m.type in ('error','warning') else None)
    dp.goto(W + '/deposit')
    csp = dp.evaluate('document.querySelector("meta[http-equiv=Content-Security-Policy]")')  # CSP via en-tête, pas meta
    dp.fill('#t', DEP); dp.fill('#j', json.dumps(seance('Via la page de dépôt', 50)))
    dp.tap('#b'); dp.wait_for_timeout(800)
    check('page de dépôt : séance déposée', 'Déposée' in dp.inner_text('#out'), dp.inner_text('#out'))
    dp.fill('#t', 'x'*40); dp.fill('#j', json.dumps(seance('Refusée', 51))); dp.tap('#b'); dp.wait_for_timeout(500)
    check('page de dépôt : mauvais jeton refusé', 'Refusé (401)' in dp.inner_text('#out'))
    dp.fill('#j', '{pas json'); dp.tap('#b')
    check('page de dépôt : JSON invalide signalé', 'JSON invalide' in dp.inner_text('#out'))
    check('page de dépôt : jeton non stocké', dp.evaluate('localStorage.length + sessionStorage.length') == 0 and not any('Content Security' in c for c in con), str(con))
    names = [i['seance']['nom'] for i in server_items()]
    check('séance de la page de dépôt présente côté serveur', 'Via la page de dépôt' in names and 'Refusée' not in names, str(names))
    pg.evaluate('inboxLastSync=0; syncInbox(false)'); pg.wait_for_timeout(1000)
    check('…et reçue dans l\'app', 'Via la page de dépôt' in pg.inner_text('#inbox-card'))

    # ── 9. enregistrement final : seulement à ce moment dans l'historique ; données intactes
    pg.tap('text=Voir l\'aperçu'); pg.tap('#imp-confirm'); pg.evaluate('finishSession()'); pg.evaluate('saveSession()'); pg.wait_for_timeout(500)
    check('historique +1 uniquement après Enregistrer', hist(pg) == ['Pecs', 'Via la page de dépôt'] or set(hist(pg)) == {'Pecs', 'Via la page de dépôt'}, str(hist(pg)))
    check('mesures et clé Groq intactes', pg.evaluate('async()=>(await bodyAll()).length') == 1 and pg.evaluate('localStorage.getItem("groq_key")') == 'KEEP')
    check('aucune erreur JS', not errors, str(errors))
    b.close()
log = open('/home/claude/build/wr/wr.log', encoding='utf-8', errors='ignore').read() if os.path.exists('/home/claude/build/wr/wr.log') else ''
check('jetons absents des journaux du Worker', DEP not in log and RD not in log)
print(f'\n{sum(res)}/{len(res)} OK'); sys.exit(0 if all(res) else 1)
