# surah-anime

Vidéos illustrant les sourates du Coran, style anime shonen, pour faciliter la mémorisation.
Audio de récitation préexistant + sous-titres arabe (Hafs) et français officiels.

## Règle absolue

**Tu n'écris JAMAIS un caractère arabe ni un mot de traduction. Tu écris du code.**

Le texte va de l'API au JSON aux props React aux pixels. Aucune autre route.

- Ne retape jamais un verset, même court, même « pour tester ». Utilise un fixture issu du fetch.
- Ne corrige jamais un caractère à la main. Si un caractère semble faux, le bug est dans le fetch ou la police — remonte à la source.
- Ne reformule jamais une traduction pour qu'elle tienne à l'écran. Change la typo ou le découpage temporel.
- Si un texte manque pour avancer, arrête-toi et demande. Ne bouche pas le trou.

## Contraintes religieuses

Appliquer à chaque image et chaque plan, sans exception :

1. Aucune représentation d'Allah, d'un ange ou d'un prophète. Le sacré passe par la lumière, le ciel, le paysage.
2. Aucun œil visible sur un personnage humain.
3. Aucun œil visible sur un animal.
4. En cas de doute, ne pas représenter — suggérer par le hors-champ.

Formuler les prompts en **positif** (dos, contre-jour, visage dans l'ombre, cadrage sous les épaules), jamais en négatif (« pas d'yeux ») : les modèles d'image ignorent les interdictions.

## Commandes

```bash
npm run fetch          # texte + traduction + police → data/
npm run verify         # croisement Tanzil — BLOQUANT, doit passer avant tout
npm run timings        # segments du récitateur → data/timeline.json
npm run ingest         # nettoie assets/scenes/ (retire l'audio des .mp4)
npm run preview        # studio Remotion
npm run render         # rendu muet + mux audio original → out/
```

`npm run verify` doit passer avant tout rendu. S'il échoue, on ne contourne pas.

## Architecture

```
data/          scripts de fetch — DÉTERMINISTES, aucun appel LLM
  scenes.json    découpage éditoriale (validé par l'humain)
  timeline.json  SOURCE DE VÉRITÉ unique : scènes + timings fusionnés
assets/audio/  LECTURE SEULE
assets/fonts/  police verrouillée par hash
assets/scenes/ s01.png, s01.mp4, s02.png… (cache par hash de prompt)
remotion/      composition, pilotée uniquement par timeline.json
out/           rendus
docs/          documentation de référence
```

Rien n'est codé en dur dans `remotion/`. Tout vient de `timeline.json`.

## Conventions

- **Durées** : les animations s'expriment en **fractions de la durée de scène**, jamais en secondes absolues. Changer de récitateur ne doit rien casser.
- **Type de scène** : le champ `type` (`veo` | `still`) de `scenes.json` décide si on joue le `.mp4` ou si on anime le `.png`. Modifiable sans régénération.
- **Image fixe systématique** : chaque scène a son `.png`, y compris les scènes en `veo`. C'est le fallback et la matière du plan hybride au-delà de 8 s.
- **Bloc** : le champ `block` est l'unité de fabrication, de cache et de prévisualisation. La composition doit accepter un filtre par bloc.
- **Police** : charger via `loadFont()` de `@remotion/fonts`. Le rendu doit bloquer jusqu'au chargement, sinon Chromium retombe silencieusement sur une police système.
- **Lisibilité du texte** : contour (`paint-order: stroke`) + dégradé sombre sur le tiers bas + arabe à **5 % minimum de la hauteur du cadre**. Contour à 2-3 % de la hauteur de glyphe max, au-delà il mange les diacritiques.
- **Conversion temps** : `Math.round(ms / 1000 * fps)`.
- Pas de Tailwind. CSS direct, la typographie arabe demande un contrôle au pixel.

## Audio — intégrité absolue

L'audio de sortie doit être **bit à bit identique** à la source.

```bash
npx remotion render Surah out/video.mp4 --muted
ffmpeg -i out/video.mp4 -i assets/audio/<n>.mp3 \
  -map 0:v -map 1:a -c:v copy -c:a copy out/final.mp4
```

Ne jamais utiliser `<Audio>` dans le rendu final (Remotion ré-encode). Preview uniquement.

Tout `.mp4` entrant dans `assets/scenes/` passe par `ffmpeg -an -c:v copy`. Refuser tout fichier contenant encore une piste audio.

## Sources de données

| Donnée | Source |
|---|---|
| Arabe Hafs | Quran Foundation API v4, champ `text_qpc_hafs` |
| Police | `UthmanicHafs1Ver18.woff2` (CDN Quran Foundation) |
| Traduction | quranenc.com — `/api/v1/translation/sura/{clé}/{sourate}` |
| Timings | Quran Foundation `chapter_recitations?segments=true`, ou QUL |

Récitations **gapless uniquement** (« Surah by Surah »). Le gapped produit des coupures audibles.

Licence quranenc : verbatim obligatoire, crédit + numéro de version dans le générique.

## Interdits

- Ré-encoder l'audio, même « juste pour tester ».
- Coder en dur une durée, un timing, ou un texte dans `remotion/`.
- Appeler un LLM depuis les scripts de `data/`.
- Copier du code depuis les projets de référence (GPL-3) — on lit, on n'importe pas.
- Masquer ou contourner le filigrane Veo.
- Découper les scènes selon la durée. Le découpage suit le **sens** ; les durées tombent où elles tombent.

## Documentation

- Charte complète et justifications : @docs/charte.md
- Direction artistique (invariants de série / variables de bloc) : @docs/direction-artistique.md (à venir)

Ces fichiers ne sont pas chargés automatiquement. Les lire quand le sujet le demande.