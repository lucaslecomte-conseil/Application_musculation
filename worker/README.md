# Boîte de réception privée — Worker Cloudflare + KV (plan gratuit)

Facultatif. Permet à un assistant autorisé de **déposer** une séance (JSON v1) que la PWA **récupère** à l'ouverture ou au retour au premier plan. La séance arrive dans une boîte **locale** : jamais démarrée, jamais dans l'historique, jamais à la place d'un brouillon sans confirmation.

```
Assistant ──(jeton de DÉPÔT)──▶ Worker + KV ◀──(jeton de LECTURE)── PWA iPhone
              page /deposit        7 jours max          à l'ouverture / au premier plan
```

## Sécurité en bref

- **Deux jetons distincts**, stockés comme *secrets* Cloudflare (jamais dans le dépôt, le code client ou les journaux) : `DEPOSIT_TOKEN` (écrit seulement) et `READ_TOKEN` (lit et supprime). Le Worker refuse de démarrer s'ils sont identiques ou < 24 caractères.
- **Révocation immédiate** : modifier ou supprimer le secret dans Cloudflare. **Rotation sans coupure** : mettre plusieurs jetons séparés par des virgules, puis retirer l'ancien.
- Les séances sont conservées **7 jours maximum** (TTL KV fixé à l'écriture, non prolongé par un nouveau dépôt identique). 20 séances en attente au plus, 100 000 caractères au plus par séance.
- **Aucun journal** : le Worker n'écrit rien dans la console et `observability` est désactivée.
- Le jeton de **lecture** est saisi dans l'app (stocké dans le `localStorage` de l'appareil, comme la clé Groq). Le jeton de **dépôt** est saisi dans la page `/deposit` (en mémoire uniquement), jamais dans un chat.
- CORS limité à `ALLOWED_ORIGIN`. Jeton uniquement via l'en-tête `Authorization` (jamais dans l'URL).
- Les données de séance transitent et sont stockées chez Cloudflare (7 jours maximum). Rien n'est ajouté au dépôt public.

## Coût (plan gratuit)

D'après la documentation Cloudflare (à revérifier à l'activation) : Workers Free = 100 000 requêtes/jour ; KV gratuit = 100 000 lectures/jour, 1 000 écritures/jour, 1 000 opérations liste/jour, 1 Go. Une séance par jour reste très loin des limites ; au-delà, les opérations échouent (pas de facturation automatique sur le plan gratuit).
Sources : [KV pricing](https://developers.cloudflare.com/kv/platform/pricing) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

## Activation (≈ 15 min, par Lucas, depuis son ordinateur)

Les libellés du tableau de bord Cloudflare évoluent : en cas de doute, suivre la [documentation Workers](https://developers.cloudflare.com/workers/).

1. **Compte** : créer un compte gratuit sur <https://dash.cloudflare.com/sign-up>. Ne choisir aucune offre payante.
2. **Espace KV** : *Storage & databases → KV → Create* → nom `coach-inbox`.
3. **Worker** : *Workers & Pages → Create → Worker* → nom `coach-de-poche-inbox` → *Deploy* (code d'exemple), puis *Edit code*, remplacer tout le contenu par `worker/src/index.js` de ce dépôt → *Deploy*.
4. **Liaison KV** : Worker → *Settings → Bindings → Add → KV namespace* → nom de variable **`INBOX`**, espace `coach-inbox`.
5. **Variable** : *Settings → Variables and Secrets* → type *Text* : `ALLOWED_ORIGIN` = `https://lucaslecomte-conseil.github.io`.
6. **Deux secrets** (type *Secret*) : `DEPOSIT_TOKEN` et `READ_TOKEN`. Générer chacun avec `openssl rand -hex 24` (ou un gestionnaire de mots de passe), **valeurs différentes**. Ne les coller dans aucun chat ni fichier du dépôt.
7. **Journaux** : vérifier que les journaux/observabilité du Worker sont désactivés.
8. **Adresse** : noter l'URL du Worker (`https://coach-de-poche-inbox.<sous-domaine>.workers.dev`).
9. **Test** : ouvrir `<URL>/deposit` : la page de dépôt s'affiche. `<URL>/inbox` sans jeton doit répondre `401`.
10. **Sur l'iPhone, dans l'app installée sur l'écran d'accueil** : accueil → *☁️ Boîte de réception* → coller l'URL et le `READ_TOKEN` → *Enregistrer et tester* (« Connectée »). L'app installée et Safari ont chacun leur stockage : configurer **l'app où l'on s'entraîne**.

(Alternative CLI : `cd worker && npx wrangler kv namespace create INBOX`, reporter l'id dans `wrangler.toml`, `npx wrangler secret put DEPOSIT_TOKEN`, `npx wrangler secret put READ_TOKEN`, `npx wrangler deploy`.)

## Déposer une séance

**Via le navigateur de l'assistant (sans jeton dans le chat)** : ouvrir `<URL>/deposit`. **Lucas saisit lui-même** le `DEPOSIT_TOKEN` dans le champ « Jeton de dépôt » (champ masqué, conservé en mémoire seulement), l'assistant colle le JSON v1 et la date, puis *Déposer*. Réponse « Déposée » ou erreur explicite (401 jeton, 400 format, 413 taille, 429 trop de séances).

**Via HTTP** (si l'assistant sait appeler une API avec un jeton secret configuré par Lucas hors chat) :

```
POST <URL>/inbox
Authorization: Bearer <DEPOSIT_TOKEN>
Content-Type: application/json

{"date":"2026-12-25","seance":{"version":1,"nom":"Bras","exercices":[ … ]}}
```

`date` : de hier à +7 jours (UTC). Réponse `201 {id, date, duplicate:false}`. Un dépôt **identique** renvoie `200 {duplicate:true}` sans rien changer.

**Secours** : dans le tableau de bord, *KV → coach-inbox → Add entry*, clé `inbox:<AAAA-MM-JJ>-<12 caractères hexadécimaux>`, valeur `{"id":"<même identifiant>","date":"AAAA-MM-JJ","receivedAt":0,"seance":{…v1…}}`, avec une expiration de 604800 s.

`page /deposit` : sans secret intégré. Pour la désactiver, définir la variable `DEPOSIT_PAGE` = `off`.

## Comportement côté app

- Synchronisation **uniquement** à l'ouverture, au retour au premier plan et au retour du réseau (iOS ne permet pas la synchronisation en arrière-plan d'une PWA ; pas de notification push). Hors connexion : rien ne se passe, l'import manuel reste disponible.
- Chaque séance reçue est **supprimée du serveur** (accusé de réception) et gardée dans la boîte locale, 7 jours maximum. Une séance déjà reçue ou ouverte n'est **pas réimportée** (déduplication par identifiant). Pour renvoyer volontairement un contenu identique, changer la date ou une valeur.
- *Voir l'aperçu* réutilise exactement la validation et l'aperçu de l'import manuel. Si un brouillon est en cours, une confirmation est demandée avant de le remplacer ; annuler le conserve.
- *Ignorer* supprime la séance de l'appareil (confirmation demandée). *Déconnecter* efface l'adresse et le jeton.
- Jeton refusé (révoqué) : l'état affiche « Jeton refusé » dans les réglages de la boîte.

## Tests

```bash
node --test                      # 16 tests du Worker, KV simulée en mémoire
```

Test de bout en bout (vrai Worker dans le runtime local `workerd` de wrangler, KV **locale**, PWA dans Chrome en vue iPhone) :

```bash
cd worker && npx wrangler dev --local --port 8787 --persist-to /tmp/kv \
  --var ALLOWED_ORIGIN:http://127.0.0.1:8123 \
  --var DEPOSIT_TOKEN:dep_e2e_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --var READ_TOKEN:rd_e2e_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
python3 tests/e2e_inbox.py       # jetons de test, sans valeur hors de cet essai
```

Non couverts : le vrai Cloudflare, un vrai iPhone / l'app installée sous Safari.
