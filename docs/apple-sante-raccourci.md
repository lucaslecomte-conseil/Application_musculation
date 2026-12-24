# Raccourci iPhone « État de forme » — guide pas à pas

But : à ton réveil, l'iPhone résume **trois** données d'Apple Santé (sommeil, VFC, FC au repos) et envoie **un petit JSON** à ta passerelle privée ([`forme/`](../forme/README.md)). Le calcul se fait sur l'iPhone ; aucun échantillon brut ne sort.

> **Honnêteté d'abord.**
> - Ce guide n'a **pas** été exécuté sur un vrai iPhone ni avec une vraie Apple Watch. Les noms exacts des actions et des filtres (en français) sont à confirmer dans ton app Raccourcis.
> - Je ne fournis **pas** de fichier `.shortcut` à importer : je ne peux ni le fabriquer ni le tester ici, et un raccourci non vérifié qui lit ta santé serait une mauvaise idée. Tu le construis en ~10 minutes, avec le guide ci-dessous.
> - **Zéro interaction n'est pas garanti.** Apple indique que les données HealthKit sont protégées et indisponibles quand l'appareil est verrouillé ([`errorDatabaseInaccessible`](https://developer.apple.com/documentation/healthkit/hkerror/errordatabaseinaccessible) : « *when your app queries for HealthKit data while the device is locked* »). Au réveil, l'automatisation peut donc échouer si l'iPhone est encore verrouillé. Prévois le bouton manuel (étape 8).

## Avant de commencer

- Apple Watch : porte-la la nuit, **batterie ≥ 30 % au coucher** et au moins 1 h de port, suivi du sommeil activé (guide Apple : [Suivre son sommeil avec l'Apple Watch](https://support.apple.com/guide/watch/track-your-sleep-crpxel1lvun9/watchos)). Les nuits sans montre → pas de donnée → l'app affichera « Indisponible » et **ta séance préparée restera telle quelle**.
- Fuseau de l'iPhone : **Paris**. (Le Worker refuse une `date` différente de la date Paris de la capture.)
- Tu auras besoin de l'adresse du Worker (`…/forme`) et du **jeton d'écriture** (`HEALTH_WRITE_TOKEN`). Tu les saisis **toi-même** dans le Raccourci ; ne les envoie à personne (ni Dot, ni Claude, ni conversation).

## Ce que tu envoies (rappel)

Seulement : `date`, `captured_at`, `sleep_minutes`, `hrv_sdnn_ms`, `hrv_count`, `resting_hr_bpm`, `resting_hr_date`, `source`. **Une mesure absente s'omet** (le Worker la lira comme `null`) : ne mets jamais `0`.

## Construction

Ouvre **Raccourcis → + (nouveau raccourci)** et nomme-le « État de forme ».

### 1. Sommeil — minutes réellement dormies

Action **Rechercher des échantillons Santé** (*Find Health Samples* — [aide Apple](https://support.apple.com/guide/shortcuts/intro-to-find-and-filter-actions-apd3c845e881/ios)).

**Voie sûre (recommandée au début) : saisie du total affiché dans Santé.**
Dans Santé → Sommeil, relève « Temps endormi » de la nuit. Dans le Raccourci : *Demander une entrée* (nombre) « Minutes dormies cette nuit ? » (ex. 7 h 12 = 432). C'est le chiffre que **Santé** affiche : il ne somme pas « Au lit » et ne compte pas deux fois les phases qui se recouvrent.

**Voie automatique (à n'activer qu'après vérification) :**
- Type : **Sommeil**. Filtres : *Date de début* **dans les dernières 24 heures** ; *Source* = **ton Apple Watch** (si le filtre est proposé) ; *Valeur* = **Cœur (Core), Profond (Deep), REM, Endormi** — **pas** « Au lit » ni « Éveillé ».
- Puis **Calculer des statistiques → Somme** de la *durée* (en minutes).
- Pourquoi ces précautions : « Au lit » + phases, ou plusieurs sources (iPhone, Watch, autre app) **se recouvrent** ; les additionner donne un total faux. Les phases de l'Apple Watch ne se recouvrent pas entre elles, mais seulement si **une seule source** est retenue.
- **Vérification obligatoire** : pendant 3 matins, compare le résultat au « Temps endormi » de Santé. S'il diffère de plus de ~10 min, reste sur la voie sûre.
- Fenêtre : **24 h** (borne basse conseillée), à lancer **juste après le réveil**. 36 h n'est pas recommandé : lancé l'après-midi, il pourrait inclure la fin de la nuit précédente et la compter deux fois. Le Worker refuse de toute façon > 16 h ou < 30 min.

### 2. VFC (SDNN) — résumé nocturne

**Rechercher des échantillons Santé** → Type **Variabilité de la fréquence cardiaque** ; *Date de début* **dans les dernières 12 heures** ; *Source* = ton Apple Watch ; *Valeur* **est supérieure à 0**.
Puis **Calculer des statistiques → Médiane** (=`hrv_sdnn_ms`) et **Nombre** (=`hrv_count`).
- Apple précise que HealthKit utilise la **VFC SDNN** : écart-type des intervalles entre battements normaux, en millisecondes ([doc Apple](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/heartratevariabilitysdnn)). Elle **n'est pas interchangeable avec la RMSSD** d'autres montres ou apps : l'app ne compare ta VFC **qu'à ta propre baseline** (14 jours, 7 observations valides minimum).
- Aucun échantillon → n'ajoute ni `hrv_sdnn_ms` ni `hrv_count`. Moins de 3 échantillons → l'app les affiche mais ne les utilise pas.

### 3. Fréquence cardiaque au repos

**Rechercher des échantillons Santé** → Type **Fréquence cardiaque au repos** ; trier par *Date de début* (plus récent d'abord) ; **limite : 1**.
Récupère sa **valeur** (bpm) et sa **date de début** formatée `aaaa-MM-dd` (*Formater la date* → format personnalisé). Si cette date est **hier**, c'est normal : Apple Santé calcule cette valeur plus tard dans la journée ; l'app l'affichera « (veille) ». Apple la décrit comme *une estimation de la fréquence cardiaque la plus basse au repos* ([doc Apple](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/restingheartrate)).

### 4. Autorisation Santé — trois types seulement

À la première exécution, iOS demande l'accès. **Autorise uniquement** : *Sommeil*, *Variabilité de la fréquence cardiaque*, *Fréquence cardiaque au repos*. Refuse tout le reste (poids, ECG, oxygène, localisation…). Tu peux revoir cela dans **Santé → ton profil → Apps → Raccourcis**.

### 5. Composer le JSON

Action **Dictionnaire**, puis *Définir la valeur du dictionnaire* pour chaque clé **présente** (utilise *Si … a une valeur* pour n'ajouter que ce qui existe) :

| Clé | Valeur |
|---|---|
| `type` | texte `etat_forme` |
| `version` | **nombre** `1` |
| `source` | texte `apple_health` |
| `date` | *Date actuelle* formatée `yyyy-MM-dd` |
| `captured_at` | *Date actuelle* formatée `yyyy-MM-dd'T'HH:mm:ssXXX` (donne p. ex. `+01:00`) |
| `sleep_minutes` | **nombre entier** (minutes) |
| `hrv_sdnn_ms`, `hrv_count` | nombres (ensemble) |
| `resting_hr_bpm`, `resting_hr_date` | nombre + texte `aaaa-MM-dd` (ensemble) |

Si **aucune** des trois mesures n'existe : *Afficher la notification* « Rien à envoyer » et **arrête** le raccourci.

### 6. Envoyer

Action **Obtenir le contenu de l'URL** :
- URL : `https://coach-de-poche-forme.<ton-sous-domaine>.workers.dev/forme`
- Méthode : **POST** · Corps de la requête : **JSON** → le dictionnaire.
- En-têtes : `Authorization` = `Bearer ` + **ton jeton d'écriture** (saisi par toi) ; `Content-Type` = `application/json`.

Puis une notification **sans valeurs** (« État de forme envoyé » / « Échec »). Réponses du Worker : `201` stocké, `200` doublon, `400` format refusé (liste de codes, jamais tes valeurs), `401` jeton refusé, `409` rejeu, `422` aucune mesure.

### 7. Déclencheur au réveil

Raccourcis → **Automatisation → + → Sommeil → Réveil** (*Se réveiller*) → **Exécuter immédiatement** → ton raccourci. Désactive « Notifier à l'exécution » si tu veux le silence.
- La montre doit avoir **synchronisé** avec l'iPhone ; ça peut prendre quelques minutes après le réveil.
- Si l'iPhone est **verrouillé**, la lecture Santé peut échouer (voir l'avertissement en haut). Rien ne casse : la séance préparée reste telle quelle.

### 8. Bouton manuel de secours

Ajoute le même raccourci à l'écran d'accueil (ou en widget). Après avoir **déverrouillé** l'iPhone, lance-le : il renvoie l'agrégat du jour ; le Worker accepte un dépôt plus récent le même jour et remplace l'ancien.

## Effacer ses données : local, cloud, déconnexion

Dans l'app (Accueil → « État de forme ») :
- **Effacer mes données locales** supprime sur l'iPhone les mesures, la baseline et le ressenti, mais **pas la copie cloud** (48 h maximum) : tant que la passerelle est connectée et que cette copie existe, **une actualisation ultérieure peut la recharger**.
- **Supprimer la copie cloud** efface l'agrégat stocké sur ta passerelle (la copie locale est conservée).
- **Déconnecter** retire le jeton et les données locales, mais ne supprime pas la copie cloud, qui expire seule au bout de 48 h.
- **Effacement total** : « Supprimer la copie cloud » → « Effacer mes données locales » → « Déconnecter » (dans cet ordre). Si un dépôt a lieu ensuite (le Raccourci reste actif), une nouvelle copie apparaîtra : désactive aussi l'automatisation.
- Une réponse du réseau encore en route au moment de la déconnexion, de l'effacement ou d'un changement de configuration est **ignorée** : elle ne repeuple pas les données.

## Sécurité du jeton d'écriture

- Il est **lisible dans le Raccourci** : **ne partage jamais** ce raccourci (lien iCloud, AirDrop, export).
- Il ne permet **que d'écrire** un agrégat ; il ne peut rien lire ni supprimer. S'il fuit : change le secret `HEALTH_WRITE_TOKEN` dans Cloudflare, puis ressaisis-le dans le Raccourci.
- Rien de réel ne doit être copié dans GitHub, Notion, une conversation ou un journal.

## Sources officielles

- Shortcuts — [Intro to Find and Filter actions](https://support.apple.com/guide/shortcuts/intro-to-find-and-filter-actions-apd3c845e881/ios) (la liste des actions *Find* inclut *Find Health Samples*).
- HealthKit — [`errorDatabaseInaccessible`](https://developer.apple.com/documentation/healthkit/hkerror/errordatabaseinaccessible), [`heartRateVariabilitySDNN`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/heartratevariabilitysdnn), [`restingHeartRate`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/restingheartrate).
- Apple Watch — [Track your sleep](https://support.apple.com/guide/watch/track-your-sleep-crpxel1lvun9/watchos).
