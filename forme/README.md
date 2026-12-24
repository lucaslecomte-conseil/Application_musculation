# Passerelle « état de forme » (Apple Santé → Coach de Poche)

Petit Worker Cloudflare + KV, **distinct** du Worker `coach-de-poche-inbox` (boîte de séances) et de son KV.
Il garde **un seul agrégat quotidien** (sommeil, VFC SDNN, FC au repos) déposé par un Raccourci iPhone, pendant **48 h maximum**, pour que la PWA le lise.

```
Apple Watch → Apple Santé → Raccourci iPhone « État de forme » → ce Worker (KV, 48 h) → PWA Coach de Poche
```

> Statut : code écrit et testé en local (workerd + KV local). **Non déployé.** Aucun vrai iPhone / Apple Watch / Cloudflare n'a été utilisé pour ces tests.

## Ce que ça ne fait pas

- Pas d'historique dans le cloud (la clé `latest` est écrasée ; l'historique et la baseline 14 jours vivent **sur le téléphone**).
- Pas d'accès au fitness existant, aux séances, à la boîte de séances.
- Pas de journalisation : aucun `console.*`, observabilité désactivée, aucun jeton ni mesure dans les URL.
- Pas de lecture par Dot ou Claude : aucun jeton ne leur est donné. Une lecture minimale d'indicateurs par Dot ne serait envisagée que sur accord **séparé** de Lucas (jeton distinct, à créer à ce moment-là).

## Jeton d'écriture / jeton de lecture

| Secret Cloudflare | Rôle | Où il vit | Peut |
|---|---|---|---|
| `HEALTH_WRITE_TOKEN` | dépôt Apple Santé **seul** | dans le Raccourci iPhone (saisi une fois par Lucas) | `POST /forme` |
| `HEALTH_READ_TOKEN` | lecture PWA **seule** | dans l'app (réglages « État de forme ») | `GET /forme`, `DELETE /forme` |

Les deux doivent faire ≥ 24 caractères et être **différents entre eux et différents** des secrets de la boîte de séances (`DEPOSIT_TOKEN`, `READ_TOKEN`). Sinon le Worker répond 503. Plusieurs jetons séparés par des virgules sont acceptés pour la rotation (voir plus bas). Comparaison par empreinte SHA-256, en temps constant.

## API

Tout est en HTTPS, `Authorization: Bearer <jeton>`, réponses `Cache-Control: no-store`.

| Méthode | Jeton | Effet |
|---|---|---|
| `POST /forme` | écriture | valide strictement puis écrit l'agrégat (TTL 48 h). `201` stocké · `200 {duplicate:true}` identique (TTL non prolongé) · `400` format refusé (codes d'erreur sans écho des valeurs) · `409` rejeu (jour antérieur ou capture plus ancienne) · `413` trop gros (> 1 500 caractères) · `422` aucune mesure |
| `GET /forme` | lecture | `{ "latest": {…} }` ou `{ "latest": null }` |
| `DELETE /forme` | lecture | supprime l'agrégat (purge depuis l'app) |

CORS : seule l'origine `ALLOWED_ORIGIN` (`https://lucaslecomte-conseil.github.io`) est autorisée, pour `GET`/`DELETE`. Le Raccourci n'est pas un navigateur : il n'a pas besoin de CORS.

## JSON v1 « état de forme » (strict)

Exemple **fictif** :

```json
{
  "type": "etat_forme",
  "version": 1,
  "source": "apple_health",
  "date": "2026-12-26",
  "captured_at": "2026-12-26T06:58:12+01:00",
  "sleep_minutes": 412,
  "hrv_sdnn_ms": 48.5,
  "hrv_count": 14,
  "resting_hr_bpm": 54,
  "resting_hr_date": "2026-12-26"
}
```

| Champ | Type / plage | Règle |
|---|---|---|
| `type`, `version`, `source` | `"etat_forme"`, `1`, `"apple_health"` | obligatoires, valeurs exactes |
| `date` | `AAAA-MM-JJ` | jour **Europe/Paris** de la capture ; doit égaler la date Paris de `captured_at` |
| `captured_at` | ISO 8601 **avec fuseau** | pas dans le futur (> 10 min), pas plus vieux que 36 h |
| `sleep_minutes` | entier 30–960, ou absent/`null` | **minutes réellement dormies** de la dernière nuit (jamais « temps au lit ») |
| `hrv_sdnn_ms` + `hrv_count` | nombre 5–250 ms + entier 1–500, ou les deux absents/`null` | résumé des échantillons nocturnes valides ; **SDNN**, pas RMSSD ; l'un sans l'autre est refusé |
| `resting_hr_bpm` + `resting_hr_date` | nombre 30–120 + date (0 à 7 jours avant `date`), ou les deux absents/`null` | dernière valeur valide ; la date distingue la veille du jour courant |

- **Donnée absente = `null` (ou clé omise), jamais `0`.** Un `0` est refusé.
- Au moins une des trois mesures est requise.
- **Champ inconnu refusé** (poids, GPS, identité, ECG, SpO2… ne peuvent pas passer, même par erreur).
- Aucun échantillon brut : seulement ces agrégats, calculés sur l'iPhone.

Rejeu / doublons : un dépôt identique renvoie `duplicate` sans prolonger la durée de vie ; un dépôt plus récent du même jour remplace ; un jour antérieur ou une capture plus ancienne est refusé (`409`).

## Coût (plan gratuit, à reconfirmer dans ton compte)

Limites publiées par Cloudflare (docs consultées le 24/12/2026) :

- Workers Free : **100 000 requêtes/jour au total pour le compte** (partagées avec `coach-de-poche-inbox`), CPU 10 ms/appel.
- KV Free : 100 000 lectures/jour, **1 000 écritures/jour**, 1 000 suppressions/jour, 1 000 listes/jour, 1 Go ; max **1 écriture/seconde sur la même clé**.

Usage prévu : ~1–3 écritures/jour et quelques lectures à chaque ouverture de l'app, soit **moins de 1 %** des limites. Coût : **0 €**. Si une limite était dépassée, Cloudflare renvoie une erreur (pas de facturation sur le plan gratuit) ; l'app affiche « Service indisponible » et la séance préparée reste telle quelle.

## Créer le Worker et le KV (aucun déploiement n'a été fait)

À faire **par Lucas** dans le tableau de bord Cloudflare, après accord. Comme pour la boîte de séances, sans ligne de commande.

1. **KV** : Stockage et bases de données → KV → *Créer un espace de noms* → nom `coach-forme` (**distinct** de `coach-inbox`). Choisir la juridiction **UE** si l'option est proposée à la création (elle ne peut pas être changée ensuite).
2. **Worker** : Calcul → Workers → *Créer* → nom `coach-de-poche-forme` (Hello World), *Déployer*, puis *Modifier le code* : remplacer tout le contenu par `forme/src/index.js` de ce dépôt (fichier unique, sans dépendance), *Déployer*.
3. **Liaison KV** : Worker → Paramètres → Liaisons → *Ajouter* → KV → variable **`FORME`** → espace `coach-forme`.
4. **Variable** (non secrète) : `ALLOWED_ORIGIN` = `https://lucaslecomte-conseil.github.io` (origine seule, sans chemin).
5. **Secrets** (type *Secret*, jamais en clair) : `HEALTH_WRITE_TOKEN` et `HEALTH_READ_TOKEN`, deux valeurs aléatoires **différentes** de ≥ 24 caractères (gestionnaire de mots de passe), également différentes de celles de la boîte de séances. **Ne les colle jamais dans une conversation.**
6. **Journaux** : Paramètres → Observabilité / Journaux / Traces → tout désactiver.
7. **Test sans donnée** : ouvrir `https://coach-de-poche-forme.<ton-sous-domaine>.workers.dev/forme` dans un navigateur → doit répondre `Non autorisé` (401). Ne rien déposer de réel à cette étape.
8. **Brancher** : Lucas saisit lui-même le jeton d'écriture dans le Raccourci et le jeton de lecture dans l'app (Accueil → « État de forme »).

### Révocation, rotation, déconnexion

- **Révoquer** : changer la valeur du secret dans Cloudflare → l'ancien jeton cesse de fonctionner immédiatement.
- **Rotation sans coupure** : mettre `ancien,nouveau` (séparés par une virgule) dans le secret, mettre à jour l'appareil, puis retirer l'ancien.
- **Dans l'app** : « Supprimer la copie cloud » (DELETE), « Effacer mes données locales » (mesures, baseline, ressenti), « Déconnecter » (retire le jeton **et** les données locales).
- **Effacement local seul ≠ effacement total** : il ne supprime pas la copie cloud et une synchro ultérieure peut la recharger. Pour tout effacer : supprimer la copie cloud, puis effacer en local, puis déconnecter (et couper l'automatisation du Raccourci). Une réponse en vol pendant une déconnexion, un effacement ou un changement de configuration est ignorée par l'app.
- **Expiration** : sans nouveau dépôt, l'agrégat disparaît tout seul au bout de 48 h.

## Tests

```
node --test tests/forme.test.mjs tests/worker.test.mjs        # unitaires (KV simulé)
python3 tests/e2e_forme.py                                    # E2E : vrai Worker local (workerd + KV local) + PWA dans Chrome vue iPhone
```

Voir l'en-tête de `tests/e2e_forme.py` pour lancer `wrangler dev` (ports 8787 boîte de séances / 8788 forme, jetons fictifs). Toutes les valeurs de test sont fictives (`tests/forme-vectors.json`).
