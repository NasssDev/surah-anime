# Charte du projet — Vidéos de sourates, style anime shonen

> Document de référence unique. Les sections 1 à 6 sont les **règles** : elles peuvent être
> copiées telles quelles dans le `CLAUDE.md` à la racine du dépôt. Les sections 7 et
> suivantes sont de la documentation de travail.
>
> Dernière mise à jour : juillet 2026. Les prix, modèles et endpoints évoluent — vérifier
> avant de s'engager financièrement.

---

## 1. La règle non négociable

**Le LLM n'écrit jamais un caractère arabe ni un mot de traduction. Il écrit du code.**

Le texte voyage ainsi, sans exception :

```
API officielle  →  fichier JSON versionné  →  props React  →  pixels
```

Claude Code touche au code, au style, au timing, au layout. Jamais au contenu.

Conséquence directe : si un rendu est faux un jour, c'est un bug de mise en page, jamais une
hallucination. C'est ce qui rend le « aucune faute admise » tenable structurellement, plutôt
que de reposer sur de la vigilance humaine à chaque itération.

**Corollaires :**

- Interdiction de reformuler une traduction « pour qu'elle rentre à l'écran ». Si ça déborde,
  on change la typo, la taille ou le découpage temporel — jamais le texte.
- Interdiction de retaper un verset « pour aller plus vite ». Aucun raccourci.
- Interdiction de corriger un caractère à la main. Si un caractère semble faux, c'est le
  fetch ou la police qui est en cause. On remonte à la source.

---

## 2. Contraintes religieuses (héritées du skill `surah-manga-prompting`)

Elles s'appliquent à **chaque** image et **chaque** plan animé, sans rappel nécessaire.

1. **Aucune représentation du divin, d'un ange ou d'un prophète.** Le sacré ne s'exprime que
   par la lumière, le ciel, le paysage, des motifs évoquant la calligraphie, l'atmosphère.
2. **Aucun œil visible** sur les personnages humains.
3. **Aucun œil visible** sur les animaux.
4. En cas de doute sur un élément potentiellement figuratif d'un être sacré : **on ne le
   représente pas**, on le suggère par la lumière ou le hors-champ.

**Méthode :** ces modèles gèrent mal les interdictions formulées en négatif (« pas d'yeux »).
On cadre en positif pour rendre les yeux naturellement invisibles — personnage de dos ou de
trois-quarts arrière, silhouette à contre-jour, visage détourné ou plongé dans l'ombre,
cadrage qui coupe au-dessus des épaules, capuche ou voile d'ombre. Bonus : c'est exactement
la grammaire visuelle de Jujutsu Kaisen et Demon Slayer. La contrainte devient un atout.

**Garde-fou automatique :** après génération, une passe de relecture visuelle (Claude regarde
l'image) valide « pas d'yeux visibles, aucune figure sacrée » avant que la scène ne parte à
l'animation. C'est un filtre, **pas une garantie** — validation humaine obligatoire avant
publication.

---

## 3. Les quatre sources de vérité

| Donnée | Source | Détail technique |
|---|---|---|
| Texte arabe (Hafs) | Quran Foundation API v4 | champ `text_qpc_hafs`, mot par mot |
| Police | CDN Quran Foundation | `UthmanicHafs1Ver18.woff2` |
| Traduction FR | quranenc.com | `GET /api/v1/translation/sura/{clé}/{sourate}` |
| Timings | Quran Foundation ou QUL | timestamps par verset **et** par mot |

**Clés de traduction retenues :** `french_rashid` (Rachid Maach) ou `french_hameedullah`
(Hamidullah, dans la révision supervisée par le Centre Rawwad — pas l'édition originale brute).

**Vérification croisée obligatoire.** Un test compare le texte arabe récupéré à une seconde
source indépendante : **Tanzil**, dont la vérification a combiné un contrôle par règles et une
relecture manuelle contre le Mushaf de Médine, avec calcul d'une somme de contrôle sur chaque
lettre et chaque diacritique. Si les deux sources divergent d'un seul signe, **le build
échoue**. Une trentaine de lignes de code, et le sujet est clos.

**Licence de la traduction (quranenc).** La rediffusion est autorisée sous conditions :
aucune modification, aucun ajout, aucune suppression ; source clairement citée ; numéro de
version mentionné ; mise à jour vers la dernière version publiée ; pas de publicité
inappropriée à l'affichage. Concrètement pour nous : crédit au générique de fin, numéro de
version stocké dans le JSON, et le contenu affiché est strictement verbatim.

---

## 4. L'audio : gapless, et intouchable

### 4.1 Toujours du gapless

Deux familles de récitations existent :

- **Gapped** (ayah par ayah) — 6 236 fichiers, un par verset. Concaténés, ils produisent des
  micro-coupures audibles entre les versets. **À éviter.**
- **Gapless** (sourate par sourate) — 114 fichiers, un par sourate, joués en continu sans
  interruption. **C'est notre format.**

Point crucial : **les données de segmentation existent pour les deux familles.** Pour le
gapless, on obtient le début et la fin de chaque verset *à l'intérieur* du fichier continu,
ainsi que les timestamps de chaque mot. Il n'y a donc aucun arbitrage entre continuité sonore
et précision de synchronisation.

Endpoint : `chapter_recitations/{reciter_id}/{chapter}?segments=true` → une seule URL mp3 pour
toute la sourate + la table complète des timestamps.

### 4.2 Si le récitateur n'est dans aucun catalogue

On apporte le fichier et on génère les timings. Par ordre de simplicité :

1. **QUL segment builder** — outil en ligne. Les timestamps sont générés par machine learning
   puis corrigés manuellement sur les cas limites.
2. **QuranCaption** — segmentation automatique verset par verset de n'importe quel audio,
   avec révision dans l'interface.
3. **`lafzize` / `cpfair/quran-align`** — génération de timestamps mot à mot en local.

Le format cible est toujours le même : `[index_du_mot, début_ms, fin_ms]`.

### 4.3 Aucune retouche audio, jamais

Remotion ré-encode l'audio par défaut. On contourne :

```bash
# 1. Rendu vidéo muet
npx remotion render Surah out/video.mp4 --muted

# 2. Collage de la piste d'origine SANS décodage
ffmpeg -i out/video.mp4 -i assets/audio/recitation.mp3 \
  -map 0:v -map 1:a -c:v copy -c:a copy final.mp4
```

`-c:a copy` copie le flux audio octet pour octet. Le résultat est bit à bit identique à la
source. **Si un jour un ré-encodage audio devient nécessaire** (exigence d'une plateforme,
par exemple), ce doit être une décision consciente, documentée dans le dépôt, jamais un effet
de bord.

### 4.4 Droits

La plupart des récitations sont librement diffusées. Vérifier tout de même les conditions du
récitateur retenu, et anticiper le fait que certains enregistrements célèbres sont revendiqués
par Content ID sur YouTube. À tester sur une vidéo non listée avant la première publication
publique.

### 4.5 Où écouter et choisir

**Pour filtrer sur ce qui nous intéresse** (gapless **et** segmenté) :
`https://qul.tarteel.ai/resources/recitation?tags[]=With+segments`
→ 59 récitations taguées « With segments ». Chaque carte indique « Surah by Surah » (gapless)
ou « Ayah by Ayah » (gapped). On ne retient que les premières. La liste consolidée est en
annexe A.

**Pour écouter :**

- **quranicaudio.com** — la source des fichiers gapless. Navigation par récitateur, écoute
  intégrale. C'est le lieu naturel pour se décider à l'oreille.
- **quran.com** — sélection du récitateur dans le lecteur, pratique pour comparer sur un même
  passage.

**Méthode de choix recommandée :** prendre trois candidats, écouter la **même** sourate courte
chez les trois (Al-Balad ou Ad-Duha, assez longues pour juger le souffle, assez courtes pour
comparer vite), et trancher sur le rythme plus que sur la beauté. Un récitateur au tempo
régulier produit des scènes de durée homogène — donc un montage plus lisible et une
mémorisation plus facile. Un mujawwad très orné donne de plus belles vidéos mais des durées de
verset très irrégulières, ce qui complique le rythme visuel.

---

## 5. Le montage : Remotion

### 5.1 Pourquoi Remotion et pas autre chose

Remotion rend chaque image via un Chromium headless, donc le texte arabe passe par
**HarfBuzz** — le moteur qui gère les ligatures et le positionnement des diacritiques. Les
harakat tombent au bon endroit sans effort particulier. Avec `ffmpeg drawtext` ou des
sous-titres `.ass`, on se bat contre le rendu RTL. Ce n'est pas un détail de confort : c'est
la différence entre un rendu typographiquement juste et un rendu approximatif.

Licence : gratuite pour un individu, une organisation à but non lucratif, ou une société
jusqu'à trois salariés. Usage commercial inclus.

### 5.2 Installation des skills officiels

```bash
npx skills add remotion-dev/skills
```

Fournit `/remotion-best-practices`, `/remotion-create`, `/remotion-markup`, `/remotion-render`,
`/remotion-captions`, `/remotion-docs`, `/remotion-interactivity`.

### 5.3 La police

Quran Foundation recommande de charger polices et données depuis leur CDN plutôt que de les
stocker localement, parce que les fichiers sont corrigés et mis à jour périodiquement. Mais
Remotion rend en headless : la police doit être chargée **avant** la première image, sinon
Chromium retombe sur une police système et le rendu est silencieusement faux.

**Compromis retenu :**

- Téléchargement de la police au moment du `fetch`, pas au moment du rendu.
- Verrouillage par hash dans le dépôt.
- Script de veille qui alerte si le CDN publie une nouvelle version.
- Chargement via `loadFont()` de `@remotion/fonts`, qui bloque le rendu jusqu'au chargement
  complet.

### 5.4 Le timeline

`timeline.json` est la pièce maîtresse. Produit par les scripts de fetch, il alimente **à la
fois** les props Remotion et le mux ffmpeg. Un seul objet, une seule vérité, aucune valeur
dupliquée entre le montage et l'encodage.

Conversion millisecondes → frames : `round(ms / 1000 * fps)`. À 30 fps la granularité est de
33 ms, largement suffisante pour du texte. 24 fps donne un rendu plus « cinéma anime » mais
complique la synchro fine — trancher tôt et ne plus y revenir.

**Fonctionnalité clé pour la mémorisation :** le surlignage mot à mot (karaoké) sur le texte
arabe, alimenté par les segments. C'est ce qui transforme la vidéo d'illustration en outil de
mémorisation. À prioriser.

---

## 6. La génération visuelle

### 6.1 Le principe : image fixe animée, pas clip généré

Un verset peut durer 25 secondes ; les clips générés font 8 secondes. **Ne pas générer trois
clips par verset** — coût, incohérence visuelle, et trois fois plus de risques sur la
contrainte « pas d'yeux ».

**Faire l'inverse :** une image fixe 4K par scène, animée dans Remotion — travelling lent,
parallaxe, respiration de lumière. C'est gratuit, de durée arbitraire, parfaitement
déterministe, et esthétiquement très proche des plans contemplatifs de Demon Slayer.

Veo est réservé aux **2 ou 3 plans « hero »** de la sourate. Le coût s'effondre et la cohérence
de série monte.

### 6.2 Fournisseur d'assets interchangeable

L'abonnement Google et l'API Gemini sont **deux compteurs distincts** : les crédits Flow
appartiennent à la route « app », l'usage API se budgète séparément, et Veo n'est accessible
sur l'API que sur le palier payant.

Le pipeline traite donc la génération visuelle comme un fournisseur remplaçable :

- **Mode manuel (par défaut au démarrage)** — les images et plans hero sont produits dans Flow
  à la main, couverts par l'abonnement, puis déposés dans `assets/scenes/` avec le nom attendu.
  Tout le reste du pipeline tourne seul.
- **Mode API** — bascule d'une variable d'environnement. `gemini-3-pro-image` (Nano Banana Pro)
  pour les images, Veo 3.1 pour les plans hero, qui accepte image de première frame, image de
  dernière frame et images de référence.

Ordres de grandeur si bascule API : environ 0,13 $ par image en 1K/2K et 0,24 $ en 4K côté
Nano Banana Pro ; Veo est facturé à la seconde de vidéo générée. **Vérifier la page tarifaire
officielle avant tout engagement.**

Point de vigilance : Veo génère un audio natif. Il doit être systématiquement écarté au
montage — l'audio de la vidéo finale ne vient que de la récitation.

### 6.3 Hygiène des exports Flow (mode manuel)

Tout asset déposé dans `assets/scenes/` passe par un contrôle systématique, **sans exception** :

```bash
# Retirer la piste audio — sans toucher à l'image
ffmpeg -i flow_export.mp4 -an -c:v copy assets/scenes/scene_03.mp4
```

`-an` supprime l'audio, `-c:v copy` recopie la vidéo sans la ré-encoder : aucune perte de
qualité, opération instantanée. On ne dépend donc **pas** de la présence d'une option « sans
audio » dans l'interface de Flow, qui peut apparaître ou disparaître au fil des versions. Le
script d'ingestion fait ce nettoyage automatiquement et refuse tout fichier contenant encore
une piste audio.

**À vérifier une fois, avant de construire quoi que ce soit autour :** la présence d'un
filigrane Veo visible sur les exports Flow, qui dépend du palier d'abonnement. S'il est
présent, il conditionne les cadrages et l'emplacement des sous-titres — autant le savoir avant
d'avoir composé dix scènes.

### 6.4 Génération locale / open source — verdict

**Un Mac de 2014 ne peut pas faire ce travail.** Les modèles ouverts de qualité comparable
demandent en pratique de 6 à 24 Go de VRAM sur GPU dédié ; une machine Intel de 2014 n'a ni
GPU exploitable, ni accélération Metal moderne, ni une version de macOS encore supportée par
la chaîne d'outils. La génération sur CPU existe techniquement mais se compte en minutes par
image, pour un résultat très en deçà.

**Mais le sujet mérite d'être gardé en tête pour plus tard**, parce que notre cas d'usage est
précisément celui où l'open source est fort :

- L'anime est **le** domaine où l'écosystème SDXL excelle. Les familles de checkpoints
  spécialisés anime (Pony, Illustrious) produisent du stylisé souvent supérieur aux modèles
  généralistes, et SDXL reste l'option la plus légère (~6-8 Go) et la mieux outillée.
- **Argument décisif pour nos contraintes religieuses :** « pas d'yeux visibles » est un
  problème de *contrôle*, pas de qualité. ControlNet et les LoRA permettent d'**imposer** une
  silhouette, une pose, un contre-jour — au lieu d'espérer que le modèle obéisse à une
  consigne textuelle. C'est structurellement plus fiable que le prompt seul.

**Conclusion pratique :** rester en manuel via Flow aujourd'hui. Si le besoin de volume ou de
contrôle fin se fait sentir, la bonne réponse n'est pas d'acheter une machine mais de louer
une GPU à l'heure pour les sessions de génération. La décision se prendra sur des chiffres
réels, pas par anticipation.

### 6.5 Cache

Chaque asset est mis en cache par hash du prompt. Rien ne se régénère sans changement explicite
du prompt. C'est la seule protection sérieuse contre l'explosion des coûts et contre la dérive
visuelle d'une sourate à l'autre.

---

## 7. Structure du dépôt

```
surah-anime/
├── CLAUDE.md                    # sections 1 à 6 de ce document
├── .claude/skills/
│   ├── (remotion-*)             # npx skills add remotion-dev/skills
│   ├── surah-plan/              # découpe la sourate en scènes
│   ├── surah-manga-prompting/   # existant, étendu au prompt de mouvement
│   └── surah-qc/                # relecture contraintes + vérif timeline
├── data/
│   ├── fetch-quran.ts           # texte arabe, mot par mot
│   ├── fetch-translation.ts     # quranenc
│   ├── fetch-timings.ts         # segments gapless
│   ├── verify.ts                # croisement Tanzil — bloquant
│   └── timeline.json            # LA source de vérité
├── assets/
│   ├── audio/                   # LECTURE SEULE. Intouchable.
│   ├── fonts/                   # police verrouillée par hash
│   └── scenes/                  # images + clips, cache par hash de prompt
├── remotion/                    # composition, pilotée par timeline.json
└── out/
```

Les scripts de `data/` sont **déterministes** : aucun appel LLM. C'est ce qui garantit la
règle de la section 1.

---

## 8. Écarté, et pourquoi

| Outil | Pourquoi non |
|---|---|
| **video-use** (browser-use) | Monteur pour rushes parlés : transcrit, coupe les mots de remplissage, découpe aux frontières de parole. Toute sa logique consiste à décider où couper dans un audio — or notre audio est intouchable et notre découpage est déjà écrit. On paierait une API de transcription pour réinventer une donnée exacte qui existe déjà. |
| **HeyGen** | Avatars et jumeaux numériques à partir d'une photo. Hors sujet, et incompatible avec la contrainte « pas d'yeux visibles ». |
| **FireRed OpenStoryline** | Montage de rushes existants. Même inadéquation que video-use. |
| **Whisper / forced alignment** | Inutile : les timings officiels existent, mot à mot, pour une soixantaine de récitateurs. Estimer ce qui est déjà donné, c'est ajouter du risque pour rien. |
| **ffmpeg drawtext / libass** | Rendu RTL et diacritiques fragiles. Voir 5.1. |

---

## 9. Références à consulter, pas à copier

- **QuranCaption** (zonetecde) — le plus éprouvé du domaine, utilisé par des centaines de
  chaînes dont des francophones. Se présente comme libre et gratuit ; vérifier le fichier
  LICENSE pour les termes exacts. Sa gestion des traductions tronquées quand un verset est
  coupé en deux est une vraie leçon de design.
- **quran-video-maker-ffmpeg** (ashaltu) — CLI C++, **GPL-3**, explicitement en développement
  actif et déconseillé en production. A résolu proprement le découpage des versets longs en
  segments timés.

**Distinction juridique pratique :** *utiliser* un binaire GPL n'oblige à rien. *Copier son
code* dans le nôtre obligerait à ouvrir le projet entier. On regarde les idées, on n'importe
pas les lignes.

### 9.1 Brief d'analyse à confier à Claude Code

Ces projets ont buté sur des problèmes que nous rencontrerons. Plutôt que de les redécouvrir,
on demande à Claude Code de lire leur code et de répondre à ces questions précises. À faire
**avant** d'écrire la composition Remotion.

**Sur le texte et la typographie :**

1. Comment gèrent-ils un verset trop long pour tenir à l'écran ? Découpage en segments timés,
   réduction de la taille, défilement ? Quel critère déclenche le découpage ?
2. Comment la traduction est-elle tronquée quand un verset est coupé en deux à l'écran ? C'est
   le point où l'on risque de violer notre règle « verbatim, aucune modification ».
3. Quelle est leur stratégie de retour à la ligne pour l'arabe, et où placent-ils la coupure
   quand un mot ne rentre pas ?
4. Comment mesurent-ils la largeur du texte avant de décider de la mise en page ? (Chez nous
   ce sera `@remotion/layout-utils`, mais leur logique de décision est transposable.)

**Sur le timing :**

5. Que font-ils du Bismillah et du Ta'awwudh, qui ne sont pas des versets mais occupent du
   temps audio au début ?
6. Comment gèrent-ils le silence entre deux versets dans un enregistrement gapless — le
   sous-titre reste-t-il affiché, disparaît-il, y a-t-il un fondu ?
7. Comment traitent-ils un récitateur qui répète un verset ou une portion de verset ?

**Sur le rendu :**

8. Quelles polices utilisent-ils pour la traduction, et comment gèrent-ils le mélange
   chiffres latins / texte arabe sur une même ligne ?
9. Quels réglages d'encodage retiennent-ils, et pourquoi ?

Le livrable attendu de cette analyse : un fichier `notes-projets-reference.md` dans le dépôt,
une réponse par question, avec le lien vers le fichier source concerné. Pas de code copié.

---

## 10. Ordre d'attaque

1. **Al-Fatiha en entier avant toute chose.** 7 versets, une quarantaine de secondes. On
   traverse le pipeline complet en une soirée et on voit où ça casse. Assets produits à la
   main dans Flow pour ce premier passage.
2. Verrouiller la vérification croisée Tanzil et la faire échouer volontairement une fois,
   pour s'assurer qu'elle mord.
3. Verrouiller la chaîne audio (rendu muet + mux) et vérifier l'identité bit à bit.
4. Implémenter le surlignage mot à mot.
5. Seulement ensuite : industrialiser, cacher, éventuellement basculer en mode API.

---

## 11. Décisions ouvertes

- [ ] **Récitateur** — détermine les timings disponibles. Husary murattal est le plus lisible
      pour la mémorisation ; Alafasy pour l'émotion. Si le choix se porte hors catalogue,
      prévoir la génération de timings (section 4.2).
- [ ] **Traduction** — Rachid Maach ou Hamidullah.
- [ ] **Format** — 16:9 YouTube (cohérent avec le skill actuel) ou vertical Shorts/Reels.
      Change la hiérarchie typographique des deux sous-titres, qui est le vrai point dur du
      design.
- [ ] **Framerate** — 24 fps (rendu anime) ou 30 fps (synchro plus simple, standard YouTube).
- [ ] **Affichage des notes de bas de page** de la traduction : à l'écran, en description, ou
      nulle part.

---

## Annexe A — Récitations gapless avec données de segmentation

Intersection « Surah by Surah » **et** « With segments » dans le catalogue QUL, relevée en
juillet 2026. Le numéro est l'ID de la ressource QUL :
`https://qul.tarteel.ai/resources/recitation/{id}`

**Murattal, Hafs — les candidats les plus adaptés à la mémorisation :**

| ID | Récitateur |
|---|---|
| 316 | Mahmoud Khaleel Al-Husary |
| 368 | Mahmoud Khaleel Al-Husary (Ijazah) |
| 334 | Mahmoud Khalil Al-Husary (Muallim) |
| 396 | Muhammad Siddiq al-Minshawi |
| 411 | Mishari Rashid al-`Afasy |
| 414 | Mishari Rashid al-`Afasy (Streaming) |
| 407 | Abdur-Rahman as-Sudais |
| 317 | Sa`ud ash-Shuraym |
| 315 | Abu Bakr al-Shatri |
| 335 | Saad al-Ghamdi |
| 333 | Hani ar-Rifai |
| 408 | Abdul Basit Abdul Samad |
| 422 | Yasser ad-Dussary |
| 419 | Muhammad Jibreel |
| 420 | Khalid Al-Jalil |
| 389 | Khalifah Taniji |
| 461 | Ahmad Alnufais |
| 421 | Hady Toure |

**Mujawwad (plus orné, durées de verset plus irrégulières) :**

| ID | Récitateur |
|---|---|
| 406 | Abdul Basit Abdul Samad |
| 395 | Muhammad Siddiq al-Minshawi |

**Autres gapless segmentés (tags incomplets, à vérifier à l'écoute) :**

404 Abdullah Ali Jabir · 415 Abdullah Awad al-Juhani · 416 Abdullah Basfar ·
409 Abdullah Matroud · 405 Maher al-Muaiqly · 351 Yasser ad-Dussary · 388 Bandar Baleela ·
320 Salah al-Budair · 362 Salah Bukhatir · 356 Nasser Al Qatami · 336 Fares Abbad ·
341 Ahmad Nauina · 346 Mostafa Ismaeel · 348 Mohammad Al-Tablawi · 372 Mahmood Ali Al-Bana ·
370 Akram Al-Alaqmi · 371 Ali Hajjaj Alsouasi · 361 Sahl Yasin · 321 Aziz Alili ·
314 Muhammad Siddiq al-Minshawi (avec enfants)

**Écarter :** les entrées contenant une traduction audio anglaise (Ibrahim Walk, Naeem Sultan,
Pickthall, Saheeh Intl) — la piste contient une voix de traduction par-dessus la récitation.

*Liste à revérifier avant de démarrer une nouvelle série : QUL ajoute régulièrement des
segmentations.*
