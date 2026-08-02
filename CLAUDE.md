# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Canary

Terminer la première réponse de chaque session par : `[surah-anime: règles chargées]`
Ligne absente = ce fichier n'a jamais chargé, ne pas faire confiance au reste de la session.

## Sorties

Be extremely concise, sacrifice grammar for the sake of concision.

---

## Règle absolue

**Jamais un caractère arabe ni un mot de traduction écrit par toi. Tu écris du code.**

Texte : API → JSON → props React → pixels. Aucune autre route.

- Jamais retaper un verset, même court, même « pour tester ». Fixture issu du fetch.
- Jamais corriger un caractère à la main. Caractère faux = bug de fetch ou de police, remonter à la source.
- Jamais reformuler une traduction pour qu'elle tienne à l'écran. Changer la typo ou le découpage temporel.
- Texte manquant → s'arrêter et demander. Ne pas boucher le trou.

## Contraintes religieuses

Chaque image, chaque plan, sans exception :

1. Aucune représentation d'Allah, d'un ange, d'un prophète. Le sacré passe par lumière, ciel, paysage.
2. Aucun œil visible sur un humain.
3. Aucun œil visible sur un animal.
4. Doute → ne pas représenter, suggérer par le hors-champ.

Prompts en **positif** (dos, contre-jour, visage dans l'ombre, cadrage sous les épaules). Jamais en négatif (« pas d'yeux ») : les modèles d'image ignorent les interdictions.

## Audio — intégrité bit à bit

Audio de sortie identique octet pour octet à la source.

```bash
npx remotion render Surah out/video.mp4 --muted
ffmpeg -i out/video.mp4 -i assets/audio/<récitateur>/<n>.mp3 \
  -map 0:v -map 1:a -c:v copy -c:a copy out/final.mp4
```

`<Audio>` de Remotion ré-encode → preview uniquement, jamais dans le rendu final.
Tout `.mp4` entrant passe par `npm run ingest`. Veo produit un audio natif, à écarter systématiquement.

## Interdits

- Ré-encoder l'audio, même « juste pour tester ».
- Coder en dur une durée, un timing, un numéro de sourate, un texte.
- Appeler un LLM depuis `data/`.
- Copier du code des projets de référence (GPL-3) — lire, ne pas importer.
- Masquer le filigrane Veo.
- Découper les scènes selon la durée. Le découpage suit le **sens**.

---

## Architecture

Deux projets npm : racine (pipeline données, tsx/Node) et `remotion/` (React 19). `npm install` dans les deux.

```
data/<n>/     quran.json translation.json timings.json scenes.json timeline.json
assets/audio/<récitateur>/<n>.mp3    LECTURE SEULE, gitignoré
assets/fonts/                        commun, verrouillé par hash
assets/scenes/<n>/s01.png s01.mp4    gitignoré, .png et .mp4 jamais séparés
remotion/                            composition
out/                                 rendus
```

`assets/audio/`, `assets/scenes/`, `out/` gitignorés (lourds, reproductibles). JSON de `data/<n>/` versionnés.

**`timeline.json` = source de vérité unique du montage.** Après `npm run timeline`, plus rien ne relit `scenes.json` ni `timings.json`. Rien de codé en dur dans `remotion/` : durées, bornes, noms de fichiers, tout en vient.

Chaque scène porte un tableau `parts` : sous-segments jointifs, somme des durées = durée de scène. Le rendu ne recalcule rien.
`uncovered.leadIn` = Basmala avant le verset 1, `uncovered.tail` = silence de fin. Couverts par aucune scène, à traiter sciemment.

## Commandes

Racine :

```bash
npm run fetch      # arabe + traduction + police
npm run verify     # croisement Tanzil — BLOQUANT avant tout rendu
npm run timings    # segments récitateur → data/<n>/timings.json
npm run ingest     # retire l'audio des .mp4
npm run scenes     # valide data/<n>/scenes.json
npm run timeline   # scenes + timings → data/<n>/timeline.json
npm run typecheck
```

`cd remotion` : `npm run dev` (studio), `npm run lint` (eslint + tsc), `npm run build`.

Numéro de sourate toujours paramètre : `npm run timings -- 114` ou `SURAH=114 npm run timings`.
`npm run fetch` enchaîne 3 scripts → `-- 114` n'irait qu'au dernier. Utiliser `SURAH=`.

## Conventions de rendu

**Format arrêté : 1920×1080 (16:9 YouTube), 30 fps.** Défini une seule fois dans `remotion/src/Root.tsx`, jamais recalculé ailleurs.

`remotion/public/` contient deux liens symboliques (`data` → `../../data`, `assets` → `../../assets`). `staticFile("data/105/timeline.json")` et `staticFile("assets/scenes/105/s01.png")` pointent donc sur les fichiers du dépôt : aucune copie, aucune duplication de la source de vérité.

- Animations en **fractions de la durée de scène**, jamais en secondes absolues. Changer de récitateur ne doit rien casser.
- Conversion : `Math.round(ms / 1000 * fps)` — fonction `msToFrames`, unique point de conversion.
- Notes de bas de page de la traduction : **jamais à l'écran**, elles vont en description YouTube.
- `block` = unité de fabrication, cache, prévisualisation. La composition doit accepter un filtre par bloc.
- Police via `loadFont()` de `@remotion/fonts`, rendu bloqué jusqu'au chargement complet — sinon Chromium retombe sur une police système, silencieusement.
- Lisibilité : contour `paint-order: stroke` + dégradé sombre sur le tiers bas + arabe à **5 % min de la hauteur du cadre**. Contour 2-3 % de la hauteur de glyphe max, au-delà il mange les diacritiques.
- Pas de Tailwind. CSS direct, la typographie arabe demande un contrôle au pixel.

## Références

Règles du pipeline de données : `data/CLAUDE.md` (chargé automatiquement en scope `data/`).
Justifications, arbitrages, coûts, projets de référence, décisions ouvertes : `remotion/docs/charte.md`.
Prompting visuel : `remotion/.claude/skills/surah-manga-prompting/`.

Lire à la demande — non chargés automatiquement.
