# data/ — pipeline de données

Règles du pipeline. Chargé quand des fichiers de `data/` sont en scope.

## Déterminisme

Tous les scripts de `data/` : fetch + parsing + écriture. **Aucun appel LLM, jamais.**
C'est ce qui garantit la règle absolue du CLAUDE.md racine autrement que par la vigilance.

Gestion d'erreur explicite sur chaque appel réseau : timeout, statut HTTP, corps de réponse dans le message. Rien n'échoue en silence.

## Paramétrage

Numéro de sourate et récitateur : **toujours paramètres, jamais codés en dur**.

Chemins, parsing CLI et registre des récitateurs vivent **uniquement** dans `lib/paths.ts`.
Ajouter un récitateur = une entrée dans `RECITERS` (slug local, id quran.com, slug attendu dans l'URL du MP3). Rien d'autre à toucher.

```bash
tsx data/<script>.ts 114
tsx data/<script>.ts --chapter 114 --reciter alili
SURAH=114 RECITER=alili tsx data/<script>.ts
```

## Sources

| Donnée | Source |
|---|---|
| Arabe Hafs | api.quran.com v4, `text_qpc_hafs` + `text_uthmani` — route publique par défaut |
| Police | `UthmanicHafs1Ver18.woff2`, CDN Quran Foundation |
| Traduction FR | quranenc.com, `french_rashid` (Rachid Maach) |
| Segments | api.quran.com `/api/qdc/audio/reciters/{id}/audio_files?segments=true` (publique) |

Toutes les routes retenues sont **publiques**. Aucun identifiant à gérer, donc rien qui expire.
`QURAN_SOURCE=foundation` bascule sur la route OAuth2 de Quran Foundation (mêmes champs, mêmes contrôles). `TRANSLATION_KEY=` surcharge la traduction — la valeur par défaut est un choix éditorial, pas un réglage.

### Rendu et vérification n'utilisent pas le même champ

`text_qpc_hafs` (KFGQPC) → **rendu**, c'est ce qu'attend la police UthmanicHafs.
`text_uthmani` → **vérification**, même convention d'encodage que Tanzil.

KFGQPC et Tanzil encodent les mêmes signes avec des points de code différents (sukun U+0652 vs U+06E1, kasratan U+064D vs U+0656…). Les comparer donne 24 divergences sur la sourate 105 pour un texte pourtant juste, dont 0 textuelle. Un contrôle incapable de passer finit contourné.

**Ne pas « réparer » ça en élargissant `KNOWN_ENCODING_VARIANTS`** : cette table étiquette le diagnostic, elle n'autorise rien.

Choix de la source de segments documenté en tête de `fetch-timings.ts`. QUL (ressource 321) répond **401**, l'API Quran Foundation ne renvoie pas de segments sur `chapter_recitations`. Ne pas y revenir sans relire ce commentaire.

Mot à mot indisponible chez Aziz Alili : `segments` revient vide → `wordSegments: null`. Rien n'est interpolé. Le karaoké mot à mot attend une autre source.

Gapless uniquement (« Surah by Surah »). Le gapped produit des coupures audibles.
Licence quranenc : verbatim obligatoire, crédit + numéro de version au générique.

## Garde-fou de concordance audio — non contournable

`fetch-timings.ts` mesure le MP3 par ffprobe avant toute écriture et le compare à la durée couverte par les segments. Écart > 1000 ms → code 1, rien n'est écrit.

Un récitateur a souvent plusieurs enregistrements en circulation ; des segments d'une autre prise décaleraient tout le montage.
**Ne jamais ajuster, recaler ni interpoler pour faire passer ce contrôle.** Vidéo silencieusement désynchronisée = pire qu'un échec.

Même logique ailleurs : `verify.ts` (croisement Tanzil) est bloquant, une seule divergence suffit. `fetch-font.ts` ne remplace jamais la police — hash différent → écrit un `.new` à côté, sort en **code 2**, décision humaine requise.

### Signes d'annotation retirés avant comparaison

`verify.ts` retire des **deux côtés**, en les comptant et en les journalisant, les signes sans valeur orthographique : tatweel (U+0640) et petit mîm de tajwid (U+06E2).

`ANNOTATION_MARKS` est **volontairement minimale** : uniquement ce qui a été observé et justifié. Un signe non listé rencontré sur une autre sourate DOIT échouer bruyamment et faire l'objet d'une décision — ne pas l'ajouter par réflexe pour faire passer un build.

## scenes.json est éditorial

Écrit **à la main** par l'utilisateur. Aucun script ne le génère ni ne le réécrit.
`validate-scenes.ts` le rend seulement vérifiable. Uniquement des numéros de versets, jamais de texte.

Invariants, chacun échouant en erreur explicite au premier problème :

- sourate couverte entièrement, chaque verset une fois, sans trou ni chevauchement
- versets d'une scène contigus (bornes = début du premier → fin du dernier)
- ids uniques et séquentiels `s01`, `s02`, …
- chaque `.png` et `.mp4` référencé existe sur le disque
- **toute scène `veo` a aussi son `.png` jumeau, même radical** — il prolonge le clip
- `clip` présent ssi `type === "veo"`

Nombre de versets de référence : `quran.json`, sinon `timings.json`. Jamais codé en dur.
`build-timeline.ts` appelle `validateScenes()` et refuse de construire si elle échoue.

## Plan hybride

Clips Veo ~8 s, scène possiblement plus longue. `build-timeline.ts` mesure la durée réelle du clip par ffprobe (jamais supposée) :

- clip **plus court** que la scène → deux sous-segments : clip, puis `.png` jumeau pour le reste (`stillFillMs`)
- clip **plus long** → un seul sous-segment tronqué à la durée de scène (`clipTrimmedMs`)

## Implémentation

- Imports internes avec extension `.ts` (`./lib/paths.ts`), autorisée par `allowImportingTsExtensions`. Le `tsconfig.json` racine exclut `remotion/`.
- `validate-scenes.ts` est CLI **et** bibliothèque : ne s'exécute que si `process.argv[1]` vaut son propre chemin.
- Mesures ffprobe partagées dans `lib/media.ts`. Ne pas dupliquer.
