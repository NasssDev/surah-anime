# Skill « nouvelle-sourate » — conception

Date : 2026-08-02
Statut : validé pour implémentation
Sourate de validation : 100 (Al-'Ādiyāt, 11 versets)

## Objet

Rejouer sur n'importe quelle sourate la boucle complète menée à bien sur la 105 :
données → découpage → images → montage → rendu → mux audio.

Réduire l'action manuelle à : **déposer les images générées dans
`assets/scenes/<n>/`**. Tout le reste est soit scripté, soit conduit par le skill.

## Ce que la boucle 105 a demandé, et son sort ici

| étape faite à la main sur la 105 | sort |
|---|---|
| télécharger le MP3 du récitateur | scripté (`fetch-audio.ts`) |
| recopier `scenes.json` d'une autre sourate | scripté (`scaffold-scenes.ts`) |
| convertir JPEG 2752×1536 → PNG 1920×1080 | scripté (`normalize-assets.ts`) |
| remplir blocs / assets / justifications | proposé par le skill, validé par l'utilisateur |
| contrôle visuel des contraintes religieuses | **retiré** — décision utilisateur du 2026-08-02 |
| rendu, mux, contrôle d'intégrité audio | conduit par le skill |
| notes de bas de page → description YouTube | scripté (`build-description.ts`) |

## Architecture

### Emplacement

`.claude/skills/nouvelle-sourate/SKILL.md`, à la **racine** du dépôt.

La boucle traverse les deux projets npm (racine pour les données, `remotion/`
pour le rendu). `surah-manga-prompting` reste dans `remotion/.claude/skills/`,
son périmètre est purement visuel.

### Quatre scripts déterministes

Tous dans `data/`, donc soumis à `data/CLAUDE.md` : **aucun appel LLM**, sourate
et récitateur en paramètres, chemins via `lib/paths.ts` uniquement, gestion
d'erreur explicite sur chaque appel réseau, aucun échec silencieux.

#### `data/fetch-audio.ts` → `npm run audio`

Interroge `api.quran.com /api/qdc/audio/reciters/{id}/audio_files?chapter=N`,
récupère `audio_url`, télécharge vers `assets/audio/<récitateur>/<n>.mp3`.

- Refuse d'écraser un fichier existant : sort en code 0 avec un message
  « déjà présent, inchangé ». L'audio est une source, pas un artefact.
- Écrit d'abord dans `<n>.mp3.part`, renomme après succès. Un téléchargement
  interrompu ne laisse jamais un MP3 tronqué que `fetch-timings` mesurerait.
- Vérifie par ffprobe que le fichier obtenu contient bien un flux audio avant
  de le renommer.

Dépendance : aucune. Se lance avant `timings`.

#### `data/scaffold-scenes.ts` → `npm run scaffold`

Écrit `data/<n>/scenes.json` : le bloc `_lisezMoi` (identique à celui de la 105,
seul le numéro de sourate change) et une scène par verset, champs éditoriaux
vides.

- Nombre de versets lu dans `quran.json`, sinon `timings.json`. Jamais codé en dur.
- **Refuse d'écraser** un `scenes.json` existant : c'est un fichier éditorial,
  l'écraser détruirait un travail humain. Sort en code 1 avec le chemin.
- Une scène par verset est un **point de départ**, pas le découpage final. Le
  regroupement par sens est fait à l'étape 3 du skill.

#### `data/normalize-assets.ts` → `npm run assets`

Parcourt `assets/scenes/<n>/`. Pour chaque `.jpeg` / `.jpg` / `.png` qui n'est
pas déjà au format cible, produit un PNG 1920×1080 :
`scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080`.

- Les fichiers d'origine sont **conservés**, jamais supprimés ni écrasés.
- Un PNG déjà en 1920×1080 est laissé strictement tel quel.
- **Signale chaque recadrage** avec le ratio source et le nombre de pixels
  perdus. Un recadrage silencieux est un piège : c'est le cadrage de l'image
  qui change, donc l'intention du plan.
- Ne touche jamais aux `.mp4` — c'est le rôle de `ingest.ts`.

#### `data/build-description.ts` → `npm run description`

Écrit `out/<n>-description.txt` : notes de bas de page verbatim, crédit
quranenc, clé et numéro de version de la traduction, récitateur et source audio.

Ferme la boucle sur le champ `footnotes`, aujourd'hui porté jusqu'au composant
et consommé par personne. Satisfait aussi la licence quranenc (crédit + version
au générique).

### Le skill

Procédure ordonnée, avec des **arrêts fermes**. Le skill ne franchit jamais un
arrêt de lui-même.

```
1. npm run fetch  (SURAH=N)
   puis npm run verify -- N
   ARRÊT si verify échoue sur un signe d'annotation non listé.
   Décision humaine. Ne JAMAIS élargir ANNOTATION_MARKS pour débloquer.

2. npm run audio -- N
   puis npm run timings -- N
   ARRÊT si le garde-fou de concordance (±1000 ms) saute.
   Ne jamais recaler, ajuster ni interpoler.

3. npm run scaffold -- N
   Le skill propose : regroupement des versets par SENS, blocs thématiques,
   une intention de plan par scène.
   ARRÊT — validation utilisateur obligatoire avant toute génération d'image.

4. L'utilisateur génère les images (skill surah-manga-prompting) et les dépose
   dans assets/scenes/<n>/.
   npm run assets -- N
   npm run ingest -- N   (si des .mp4 sont présents)
   npm run scenes -- N

5. ARRÊT — décision sur uncovered.leadIn (Basmala) et uncovered.tail.
   Par défaut : noir. Toute autre option est un choix explicite.

6. npm run timeline -- N
   cd remotion && npx remotion render Surah ../out/<n>-video.mp4 --muted
   ffmpeg mux -c:v copy -c:a copy → out/<n>-final.mp4
   npm run description -- N
```

### Contrôles de sortie, automatiques

Exécutés par le skill après le mux, résultats affichés :

1. **Intégrité audio** — md5 du PCM décodé, source vs final. Doivent être
   identiques. Comparer les fichiers octet à octet est un faux test : le
   conteneur MP4 ne transporte ni les tags ID3 ni la pochette du MP3, l'écart de
   taille est attendu et sans rapport avec le signal.
2. **Police** — extraction d'une frame portant du texte arabe. Le marqueur de
   fin de verset doit s'afficher avec le glyphe orné KFGQPC, absent de toute
   police système. Détecte le repli silencieux de Chromium.
3. **Couverture** — `timeline.json` couvre bien tous les versets, et la durée
   du rendu correspond à celle du MP3.

### Pièges consignés dans le skill

- **`delayRender()` jamais au niveau module.** Remotion remet
  `remotion_delayRenderHandles` à `[]` à l'initialisation de son module ; un
  handle créé hors du cycle de vie React en est retiré avant d'être libéré,
  `continueRender` saute alors son `clearTimeout` et le minuteur avorte le rendu
  28 s plus tard — bien après que la ressource soit chargée. Créer le handle
  dans un initialiseur `useState`. Voir `remotion/src/font.ts`.
- **`<Audio>` de Remotion ré-encode.** Preview uniquement. Le rendu final est
  `--muted` puis muxé.
- **Notes de bas de page jamais à l'écran.** Filtrage à l'affichage
  (`stripFootnoteCalls`), `translation.json` inchangé — licence verbatim.
- **Le découpage suit le sens, jamais la durée.**

## Ce que ce skill ne garantit pas

Énoncé explicitement dans le SKILL.md, pour que l'utilisateur ne prenne pas un
enchaînement réussi pour une garantie :

1. **`verify` échouera sur certaines sourates, par conception.**
   `ANNOTATION_MARKS` est volontairement minimale. Un signe de tajwid non listé
   fait échouer bruyamment et exige une décision humaine documentée. Sur le
   juz 30, le cas se présentera.
2. **Le garde-fou de concordance audio peut bloquer** sur une sourate donnée si
   les segments publiés ne correspondent pas à la prise gapless. Inconnu tant
   qu'on n'a pas essayé, sourate par sourate.
3. **La conformité religieuse des images n'est pas contrôlée.** Retiré à la
   demande de l'utilisateur le 2026-08-02 : la génération et la validation des
   images sont son ressort. Aucun garde-fou automatique ne la remplace.
4. **Le découpage proposé est une proposition.** Il engage une lecture du sens
   de la sourate et doit être relu.

## Validation

Sourate 100 (Al-'Ādiyāt, 11 versets), boucle complète, images comprises.

11 versets contre 5 : le regroupement par sens devient une décision réelle et
non un artefact de longueur. La sourate a deux mouvements nets (le galop des
coursiers, puis le réquisitoire) qui exercent la logique de blocs.

Ce qui casse pendant cette validation est corrigé dans les scripts ou dans le
skill, pas contourné à la main.
