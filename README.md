# Coach de Poche

Application web (PWA) de suivi de musculation, en un seul fichier `index.html`, hébergée sur GitHub Pages.
Les données restent sur l'appareil (IndexedDB + localStorage) : pas de backend, pas de synchronisation.

## Importer une séance (JSON)

Sur l'accueil : **📥 Importer une séance** → coller le JSON → **Aperçu** → **Ouvrir la séance**.

- La séance s'ouvre **modifiable**, toutes les séries **non cochées**, et est sauvegardée en brouillon (elle survit à un rechargement).
- Elle n'entre dans l'**historique** que lorsque tu l'enregistres avec le bouton habituel de fin de séance.
- Si une séance est déjà en cours, l'import demande confirmation avant de la remplacer.
- Si le JSON est invalide, l'aperçu liste les problèmes (exercice non reconnu, champ manquant, valeur hors limites…) et rien n'est créé.

## Format JSON v1

```json
{
  "version": 1,
  "nom": "Bras",
  "exercices": [
    {
      "nom": "Reverse Curl",
      "chargeMode": "total",
      "series": [
        { "reps": 10, "kg": 20 },
        { "reps": 8, "kg": 22.5 }
      ]
    }
  ]
}
```

### Champs

| Niveau | Champ | Obligatoire | Description |
|---|---|---|---|
| Séance | `version` | oui | Toujours `1`. |
| Séance | `nom` | non | Nom affiché (80 car. max). Conservé à l'enregistrement. Défaut : « Séance importée ». |
| Séance | `exercices` | oui | Liste ordonnée (1 à 40). L'ordre est conservé. |
| Exercice | `nom` | oui | Nom **exactement** comme dans la bibliothèque (voir plus bas). Majuscules, accents et ponctuation sont tolérés (`reverse curl` = `Reverse Curl`). |
| Exercice | `series` | oui | Liste de séries (1 à 30), **une charge par série possible** (pyramide, dégressif…). |
| Exercice | `chargeMode` | recommandé pour haltères/poulie | `"total"` : le `kg` est le poids total soulevé. `"par_haltere"` : le `kg` est le poids **d'un seul haltère** (affiché `2×20`). Si absent : haltères → par haltère, poulie → total (un avertissement est affiché). `par_haltere` est refusé pour les autres outils. |
| Exercice | `phase` | non | `"warmup"` (échauffement), `"main"` (défaut) ou `"finisher"`. |
| Exercice | `tag` | non | `"superset"`, `"dropset"` ou `"myset"`. |
| Exercice | `muscle` + `outil` | seulement si l'exercice est inconnu | Les deux ensemble créent un exercice « nouveau » pour cette séance (sans l'ajouter à la bibliothèque). `outil` ∈ `Barre`, `Haltères`, `Poulie`, `Machine`, `Barre EZ`, `Poids corps`, `Cardio`, `Autre`. |

### Séries selon le type d'exercice

| Type (déduit de l'exercice) | Champs d'une série |
|---|---|
| Musculation (barre, haltères, poulie, machine…) | `reps` (entier 1–200, obligatoire), `kg` (0–1000, optionnel : s'il manque, la charge reste à remplir) |
| Poids du corps | `reps` **ou** `duree` (secondes), pas les deux ; même choix pour toutes les séries d'un exercice |
| Cardio | une seule ligne utilisée : `duree` (minutes, obligatoire), `vitesse` (km/h), `inclinaison` (%) |

Les nombres peuvent être écrits `22.5` ou `"22,5"`. Les champs inconnus sont ignorés avec un avertissement. Les textes ne doivent pas contenir `< > " \` ni de caractères de contrôle.

### Exemple complet

```json
{
  "version": 1,
  "nom": "Pull + bras",
  "exercices": [
    { "nom": "Tapis de course", "phase": "warmup", "series": [{ "duree": 10, "vitesse": 5, "inclinaison": 8 }] },
    { "nom": "Reverse Curl", "chargeMode": "par_haltere", "series": [{ "reps": 12, "kg": 10 }, { "reps": 10, "kg": 12 }, { "reps": 8, "kg": 14 }] },
    { "nom": "Gainage", "muscle": "Abdos", "outil": "Poids corps", "phase": "finisher", "series": [{ "duree": 45 }, { "duree": 45 }] }
  ]
}
```

### Prompt à donner à ChatGPT

> Génère ma séance au format JSON v1 de Coach de Poche, **uniquement le JSON** (un bloc de code, sans commentaire). Clés autorisées : `version` (=1), `nom`, `exercices[]` avec `nom`, `chargeMode` (`"total"` ou `"par_haltere"` : kg d'un seul haltère), `phase` (`warmup`/`main`/`finisher`), `tag` (`superset`/`dropset`/`myset`), `series[]` avec `reps` et `kg` (une charge par série). Poids du corps : `reps` ou `duree` (secondes). Cardio : `duree` (min), `vitesse`, `inclinaison`. Utilise **exactement** les noms d'exercices de la liste ci-dessous ; sinon ajoute `muscle` et `outil`. Indique toujours `chargeMode` pour les haltères et la poulie.

<details>
<summary>Exercices reconnus (bibliothèque intégrée)</summary>

- **Cardio** : Tapis de course (Cardio), Vélo elliptique (Cardio), Vélo stationnaire (Cardio), Rameur (Cardio), Stairmaster (Cardio)
- **Mobilité** : Scapular Wall Slide (Poids corps), Band Pull-Apart (Poids corps), Open Book Rotation (Poids corps), Quadruped Scap Push-Up (Poids corps), Child's Pose Lat Reach (Poids corps), 90/90 Hip Switch (Poids corps), Adductor Rock Back (Poids corps), World's Greatest Stretch (Poids corps), Deep Squat Hold (Poids corps), Knee-to-Wall (Poids corps), Couch Stretch (Poids corps), Pec Doorway Stretch (Poids corps), Lat Stretch sur banc (Poids corps), Respiration finale (Poids corps)
- **Quadriceps** : Bodyweight Squat (Poids corps), Squat barre (Barre), Presse à cuisses (Machine), Fentes marchées (Haltères)
- **Pectoraux** : Bench Press (Barre), Développé couché (Barre), Incline DB Press (Haltères), Chest Press Machine (Machine), Chest Fly Machine (Machine), DB Pullover (Haltères), Pompes (Poids corps)
- **Épaules** : Shoulder Press (Haltères), Développé militaire (Barre), Lateral Raise (Haltères), Front Raise (Haltères), Rear Delt Fly (Haltères), Face Pull (Poulie)
- **Dos** : Lat Pulldown (Poulie), Lat Pulldown (Face Away) (Poulie), Scapular Pulldown (Poulie), Seated Row Machine (Machine), DB Row Bilatéral (Haltères), Rowing barre (Barre), Face Away Cable Pullover (Poulie), Straight Arm Pulldown (Poulie), Traction (Poids corps), Back Extension (Machine), Dead Hang (Poids corps)
- **Biceps** : Curl Câble (Poulie), Curl Machine (Machine), Curl barre (Barre), Incline DB Curl (Haltères), Hammer Curl (Haltères)
- **Triceps** : Triceps Pushdown Corde (Poulie), Skull Crusher EZ (Barre EZ), Seated Triceps Machine (Machine), Dips (Poids corps), Dips Assistés (Machine)
- **Ischiojambiers** : Leg curl (Machine)
- **Dos/Ischio** : Soulevé de terre (Barre)
- **Fessiers** : Hip thrust (Barre)
- **Mollets** : Mollets debout (Machine)
- **Abdominaux** : Cable Crunch (Poulie), Crunch Machine (Machine), Pallof Press (Poulie), Cable Side Bend (Poulie), Gainage (Poids corps), Planche (Poids corps), Touche épaules (Poids corps), Touche chevilles (Poids corps), Mountain Climbers (Poids corps), Rameur (calisthenie) (Poids corps), Lateral Plank (Poids corps)
- **Avant-bras** : Reverse Curl (Haltères), Wrist Curl (Haltères)

Tes exercices personnalisés (ceux créés dans l'app) sont aussi reconnus par leur nom.
</details>

## Boîte de réception privée (facultatif)

Un assistant autorisé peut déposer la séance du jour sur un petit service privé (Cloudflare Worker + KV, plan gratuit) ; l'app l'affiche en **« 📬 Séance prête »** à l'ouverture, **non cochée**, sans la démarrer ni toucher à l'historique ni à un brouillon. Activation, sécurité, coûts et mode de dépôt : voir [`worker/README.md`](worker/README.md). Sans configuration, l'app n'effectue aucune requête réseau supplémentaire.

## État de forme Apple Santé (facultatif)

Bloc « 💓 État de forme » sur l'accueil : sommeil réellement dormi, VFC (SDNN) et fréquence cardiaque au repos de la nuit, lus depuis Apple Santé par un **Raccourci iPhone** et transmis via une **passerelle privée séparée** (Worker + KV Cloudflare, 48 h, aucun historique cloud).

- **Aucun diagnostic, aucun score médical.** Trois états : *Normal*, *Prudence*, *Indisponible*. Ton **ressenti** (fatigue, sommeil perçu, courbatures, douleur — facultatif, local) et la **douleur priment** sur les mesures. Une mesure isolée ne déclenche rien ; aucune hausse de charge n'est jamais suggérée.
- Les comparaisons se font **uniquement à ta baseline** (14 jours, 7 observations valides minimum), calculée sur le téléphone, effaçable.
- La suggestion (charge / séries / repos) est un **texte** : elle ne modifie, ne démarre ni ne coche aucune séance et ne touche pas à l'historique. Données absentes → la séance préparée la veille reste telle quelle.
- Guide Raccourci : [`docs/apple-sante-raccourci.md`](docs/apple-sante-raccourci.md) · Passerelle, JSON v1, création du Worker/KV, coûts : [`forme/README.md`](forme/README.md).

## Mise en ligne

Le fichier `index.html` à la racine est servi tel quel par GitHub Pages. Après une mise à jour : recharger la page (sur iPhone, fermer puis rouvrir Safari / l'app installée).

## Confidentialité

La clé Groq (coach IA) est stockée uniquement dans le `localStorage` de l'appareil, jamais dans le dépôt.
