#!/usr/bin/env tsx
/**
 * verify.ts — vérification croisée du texte arabe. BLOQUANT.
 *
 * Compare data/<sourate>/quran.json (champ textUthmani) au texte
 * Uthmani de Tanzil, récupéré indépendamment, caractère par caractère,
 * diacritiques inclus.
 *
 *   Tanzil : https://tanzil.net/download/
 *   Texte «Uthmani text as in Madina Mushaf», sortie txt-2 (sura|aya|texte).
 *
 * Une seule divergence suffit à faire sortir le script en code non nul.
 * Rien n'est arrondi, rien n'est ignoré, rien n'est normalisé en silence.
 *
 * ─── Sur quel champ porte la comparaison ────────────────────────────────────
 *
 * Le projet REND avec `text_qpc_hafs` (encodage KFGQPC, exigé par la police
 * UthmanicHafs) mais VÉRIFIE avec `text_uthmani`.
 *
 * Raison : KFGQPC et Tanzil encodent les mêmes signes avec des points de code
 * différents (sukun U+0652 vs U+06E1, kasratan U+064D vs U+0656…). Comparer
 * l'un à l'autre produit des dizaines de divergences sur un texte pourtant
 * juste — mesuré sur la sourate 105 : 24 divergences, dont 0 textuelle.
 * Un contrôle structurellement incapable de passer finit contourné, ou sa table
 * de variantes devient une liste blanche qui masque les vraies erreurs.
 * `text_uthmani` suit la même convention que Tanzil : la comparaison redevient
 * du caractère contre caractère, et toute divergence redevient un signal.
 *
 * ─── Écarts STRUCTURELS traités explicitement ───────────────────────────────
 *
 * Journalisés, dérivés des données, jamais écrits à la main :
 *
 *   1. Tanzil préfixe la Basmala au verset 1 de chaque sourate sauf 1 et 9.
 *      L'API ne le fait pas. Le préfixe est retiré en utilisant la ligne «1|1»
 *      de Tanzil elle-même comme référence.
 *   2. Le texte des versets inclut la marque de fin de verset (mot de
 *      char_type_name === "end"). La comparaison porte donc sur les mots de
 *      type "word" uniquement, joints par une espace.
 *   3. Deux signes d'annotation sont retirés DES DEUX CÔTÉS, comptés et
 *      journalisés : tatweel (allongement typographique) et petit mîm de
 *      tajwid. Voir ANNOTATION_MARKS — la liste est volontairement minimale.
 *
 * Script DÉTERMINISTE : fetch + comparaison. Aucun appel LLM.
 *
 * Usage : tsx data/verify.ts [numéro de sourate]   (défaut : 105)
 * Sortie : 0 si tout correspond, 1 sinon.
 */

import { readFile } from 'node:fs/promises';

import { parseCli, quranJsonPath } from './lib/paths.ts';

// ─── Paramètres ──────────────────────────────────────────────────────────────

const { chapter: CHAPTER } = parseCli();

const QURAN_JSON_PATH = quranJsonPath(CHAPTER);

const TANZIL_URL =
  'https://tanzil.net/pub/download/index.php?quranType=uthmani&outType=txt-2&agree=true';

/** Nombre de versets du Coran. Garde-fou contre un téléchargement tronqué. */
const TOTAL_VERSES = 6236;

/** Sourates sans Basmala préfixée dans Tanzil : Al-Fatiha (la compte comme v.1) et At-Tawba. */
const NO_BASMALA_PREFIX = new Set([1, 9]);

const REQUEST_TIMEOUT_MS = 60_000;

/** Nombre de caractères de contexte affichés de part et d'autre d'une divergence. */
const CONTEXT_CHARS = 8;

// ─── Table des divergences d'encodage connues ────────────────────────────────

/**
 * KFGQPC (text_qpc_hafs) et Tanzil encodent certains signes avec des points de
 * code Unicode différents pour un même signe rendu à l'écran.
 *
 * Cette table N'AUTORISE RIEN. Elle sert uniquement à étiqueter le rapport
 * d'erreur, pour distinguer d'un coup d'œil «même lettre, deux conventions
 * Unicode» de «lettre réellement différente». Une divergence étiquetée
 * ENCODING_VARIANT fait échouer la vérification exactement comme une autre.
 *
 * Ne jamais transformer cette table en liste d'exceptions sans une décision
 * humaine explicite, documentée dans le dépôt et re-validée visuellement.
 */
interface EncodingVariant {
  tanzil: number;
  qpc: number;
  note: string;
}

const KNOWN_ENCODING_VARIANTS: readonly EncodingVariant[] = [
  { tanzil: 0x0652, qpc: 0x06e1, note: 'sukun : ARABIC SUKUN vs SMALL HIGH DOTLESS HEAD OF KHAH' },
  { tanzil: 0x064d, qpc: 0x0656, note: 'kasratan vs SUBSCRIPT ALEF' },
  { tanzil: 0x064d, qpc: 0x0650, note: 'kasratan vs KASRA' },
  { tanzil: 0x0649, qpc: 0x064a, note: 'ALEF MAKSURA vs YEH' },
];

/** Noms Unicode des points de code rencontrés dans la table ci-dessus. */
const CODEPOINT_NAMES = new Map<number, string>([
  [0x0650, 'ARABIC KASRA'],
  [0x0652, 'ARABIC SUKUN'],
  [0x064d, 'ARABIC KASRATAN'],
  [0x0649, 'ARABIC LETTER ALEF MAKSURA'],
  [0x064a, 'ARABIC LETTER YEH'],
  [0x0656, 'ARABIC SUBSCRIPT ALEF'],
  [0x06e1, 'ARABIC SMALL HIGH DOTLESS HEAD OF KHAH'],
  [0x0020, 'SPACE'],
  [0x00a0, 'NO-BREAK SPACE'],
]);

function describeCodepoint(codepoint: number | null): string {
  if (codepoint === null) return '<fin de chaîne>';
  const hex = `U+${codepoint.toString(16).toUpperCase().padStart(4, '0')}`;
  const name = CODEPOINT_NAMES.get(codepoint);
  return name ? `${hex} ${name}` : hex;
}

function classify(tanzil: number | null, qpc: number | null): EncodingVariant | null {
  if (tanzil === null || qpc === null) return null;
  return (
    KNOWN_ENCODING_VARIANTS.find((v) => v.tanzil === tanzil && v.qpc === qpc) ?? null
  );
}

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class VerifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VerifyError';
  }
}

function fail(message: string): never {
  throw new VerifyError(message);
}

// ─── Chargement du JSON local ────────────────────────────────────────────────

interface LocalWord {
  position: number;
  charType: string;
  /** Encodage KFGQPC — sert au rendu, PAS à cette comparaison. */
  text: string;
  /** Encodage Uthmani — la même convention que Tanzil. C'est lui qu'on compare. */
  textUthmani: string;
}

interface LocalVerse {
  verseNumber: number;
  verseKey: string;
  textQpcHafs: string;
  words: LocalWord[];
}

interface LocalFile {
  chapter: number;
  verses: LocalVerse[];
}

async function loadLocal(): Promise<LocalFile> {
  let raw: string;
  try {
    raw = await readFile(QURAN_JSON_PATH, 'utf8');
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(
      `Impossible de lire ${QURAN_JSON_PATH}\n` +
        `  cause : ${reason}\n` +
        `  Lancer d'abord : npm run fetch  (ou tsx data/fetch-quran.ts)`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(`${QURAN_JSON_PATH} : JSON invalide — ${reason}`);
  }

  const file = parsed as Partial<LocalFile>;
  if (typeof file.chapter !== 'number' || !Array.isArray(file.verses)) {
    fail(
      `${QURAN_JSON_PATH} : structure inattendue ` +
        `(champs "chapter" et "verses" requis).`,
    );
  }
  if (file.verses.length === 0) {
    fail(`${QURAN_JSON_PATH} : aucun verset.`);
  }

  file.verses.forEach((verse, index) => {
    if (typeof verse.verseNumber !== 'number') {
      fail(`${QURAN_JSON_PATH} : verset ${index + 1} sans "verseNumber".`);
    }
    if (!Array.isArray(verse.words) || verse.words.length === 0) {
      fail(`${QURAN_JSON_PATH} : verset ${verse.verseNumber} sans découpage mot à mot.`);
    }
  });

  return file as LocalFile;
}

/**
 * Texte de comparaison : mots de type "word" joints par une espace.
 * On garde aussi, pour chaque index de caractère, la position du mot d'origine,
 * afin de pointer précisément le mot fautif dans le rapport.
 */
function joinWords(verse: LocalVerse): {
  text: string;
  wordAt: (number | null)[];
  removed: Map<number, number>;
} {
  const words = verse.words.filter((word) => word.charType === 'word');
  if (words.length === 0) {
    fail(`Verset ${verse.verseKey} : aucun mot de type "word" dans le JSON local.`);
  }

  let text = '';
  const wordAt: (number | null)[] = [];
  const removed = new Map<number, number>();

  words.forEach((word, index) => {
    if (index > 0) {
      text += ' ';
      wordAt.push(null);
    }
    if (typeof word.textUthmani !== 'string' || word.textUthmani.length === 0) {
      fail(
        `Verset ${verse.verseKey}, mot ${word.position} : champ "textUthmani" absent.\n` +
          `  Le JSON local date d'avant la séparation rendu / vérification.\n` +
          `  Relancer : tsx data/fetch-quran.ts ${verse.verseKey.split(':')[0]}`,
      );
    }
    for (const char of Array.from(word.textUthmani)) {
      // Filtré ici pour que `wordAt` reste aligné caractère par caractère.
      if (ANNOTATION_MARKS.has(char.codePointAt(0) as number)) {
        const codepoint = char.codePointAt(0) as number;
        removed.set(codepoint, (removed.get(codepoint) ?? 0) + 1);
        continue;
      }
      text += char;
      wordAt.push(word.position);
    }
  });

  return { text, wordAt, removed };
}

/**
 * Retire les signes qui ne font pas partie du texte : allongement typographique
 * et annotations de tajwid. Appliqué AUX DEUX CÔTÉS, compté, et journalisé.
 *
 * Ce n'est pas une liste d'exceptions : rien de ce qui porte de l'information
 * orthographique n'y figure, et tout signe non listé fait toujours échouer la
 * vérification. Un nouveau signe rencontré sur une autre sourate DOIT donc
 * échouer bruyamment et faire l'objet d'une décision, pas être ajouté par
 * réflexe.
 */
const ANNOTATION_MARKS = new Map<number, string>([
  [0x0640, 'ARABIC TATWEEL — allongement purement typographique, aucune valeur orthographique'],
  [0x06e2, 'ARABIC SMALL HIGH MEEM ISOLATED FORM — annotation de tajwid (iqlab), absente de Tanzil'],
]);

function stripAnnotations(text: string): { text: string; removed: Map<number, number> } {
  const removed = new Map<number, number>();
  let out = '';

  for (const char of Array.from(text)) {
    const codepoint = char.codePointAt(0) as number;
    if (ANNOTATION_MARKS.has(codepoint)) {
      removed.set(codepoint, (removed.get(codepoint) ?? 0) + 1);
      continue;
    }
    out += char;
  }

  return { text: out, removed };
}

// ─── Récupération Tanzil ─────────────────────────────────────────────────────

async function fetchTanzil(): Promise<Map<string, string>> {
  let response: Response;
  try {
    response = await fetch(TANZIL_URL, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(
      `Tanzil : échec réseau sur ${TANZIL_URL}\n` +
        `  cause : ${reason}\n` +
        `  (timeout ${REQUEST_TIMEOUT_MS} ms)`,
    );
  }

  if (!response.ok) {
    fail(
      `Tanzil : HTTP ${response.status} ${response.statusText}\n  URL : ${TANZIL_URL}`,
    );
  }

  const body = (await response.text()).replace(/^﻿/, '');
  const verses = new Map<string, string>();

  for (const line of body.split('\n')) {
    const trimmed = line.replace(/\r$/, '');
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;

    const first = trimmed.indexOf('|');
    const second = trimmed.indexOf('|', first + 1);
    if (first === -1 || second === -1) continue;

    const sura = Number(trimmed.slice(0, first));
    const aya = Number(trimmed.slice(first + 1, second));
    if (!Number.isInteger(sura) || !Number.isInteger(aya)) continue;

    verses.set(`${sura}:${aya}`, trimmed.slice(second + 1));
  }

  if (verses.size !== TOTAL_VERSES) {
    fail(
      `Tanzil : ${verses.size} versets analysés, ${TOTAL_VERSES} attendus.\n` +
        `  Téléchargement tronqué ou format de sortie modifié. On ne compare pas\n` +
        `  contre une source douteuse. URL : ${TANZIL_URL}`,
    );
  }

  return verses;
}

// ─── Comparaison ─────────────────────────────────────────────────────────────

interface Divergence {
  index: number;
  wordPosition: number | null;
  tanzil: number | null;
  qpc: number | null;
  variant: EncodingVariant | null;
}

function contextOf(chars: string[], index: number): string {
  const start = Math.max(0, index - CONTEXT_CHARS);
  const end = Math.min(chars.length, index + CONTEXT_CHARS + 1);
  const window = chars.slice(start, end);
  const codes = window
    .map((char, offset) => {
      const point = char.codePointAt(0) ?? 0;
      const hex = `U+${point.toString(16).toUpperCase().padStart(4, '0')}`;
      return start + offset === index ? `[${hex}]` : hex;
    })
    .join(' ');
  return codes;
}

/** Compare deux chaînes point de code par point de code. */
function compare(
  tanzilText: string,
  qpcText: string,
  wordAt: (number | null)[],
): Divergence[] {
  const t = Array.from(tanzilText);
  const q = Array.from(qpcText);
  const divergences: Divergence[] = [];
  const max = Math.max(t.length, q.length);

  for (let i = 0; i < max; i += 1) {
    const a = t[i]?.codePointAt(0) ?? null;
    const b = q[i]?.codePointAt(0) ?? null;
    if (a === b) continue;
    divergences.push({
      index: i,
      wordPosition: wordAt[i] ?? null,
      tanzil: a,
      qpc: b,
      variant: classify(a, b),
    });
  }

  return divergences;
}

/**
 * Longueurs différentes : la comparaison positionnelle décale tout après le
 * point d'insertion. On localise alors la zone divergente par préfixe et
 * suffixe communs, ce qui la borne exactement sans inventer d'alignement.
 */
function localizeRegion(
  tanzilText: string,
  qpcText: string,
): { prefix: number; tanzilRegion: string[]; qpcRegion: string[] } {
  const t = Array.from(tanzilText);
  const q = Array.from(qpcText);

  let prefix = 0;
  while (prefix < t.length && prefix < q.length && t[prefix] === q[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < t.length - prefix &&
    suffix < q.length - prefix &&
    t[t.length - 1 - suffix] === q[q.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return {
    prefix,
    tanzilRegion: t.slice(prefix, t.length - suffix),
    qpcRegion: q.slice(prefix, q.length - suffix),
  };
}

function codepointList(chars: string[]): string {
  if (chars.length === 0) return '<vide>';
  return chars
    .map((char) => `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`)
    .join(' ');
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<number> {
  const local = await loadLocal();
  const chapter = local.chapter;

  console.log(
    `[verify] sourate ${chapter} — ${local.verses.length} versets dans ${QURAN_JSON_PATH}`,
  );
  console.log(`[verify] source croisée : Tanzil (Uthmani, Madina Mushaf)`);

  const tanzil = await fetchTanzil();
  console.log(`[verify] Tanzil : ${tanzil.size} versets téléchargés`);

  // Référence de Basmala : la ligne 1|1 de Tanzil, jamais une chaîne écrite ici.
  const basmala = tanzil.get('1:1');
  if (basmala === undefined) {
    fail(`Tanzil : verset 1:1 introuvable, impossible de dériver la Basmala.`);
  }

  const tanzilCount = [...tanzil.keys()].filter(
    (key) => Number(key.split(':')[0]) === chapter,
  ).length;

  if (tanzilCount !== local.verses.length) {
    console.error(
      `\n[verify] ÉCHEC — nombre de versets différent pour la sourate ${chapter}\n` +
        `  Quran Foundation : ${local.verses.length}\n` +
        `  Tanzil           : ${tanzilCount}\n`,
    );
    return 1;
  }

  const structural: string[] = [];
  const annotationsRemoved = new Map<number, number>();
  let totalDivergences = 0;
  let variantDivergences = 0;

  for (const verse of local.verses) {
    const key = `${chapter}:${verse.verseNumber}`;
    let tanzilText = tanzil.get(key);

    if (tanzilText === undefined) {
      console.error(`\n[verify] ÉCHEC — verset ${key} absent de Tanzil.\n`);
      return 1;
    }

    // Écart structurel connu : Basmala préfixée au verset 1.
    if (verse.verseNumber === 1 && !NO_BASMALA_PREFIX.has(chapter)) {
      const prefix = `${basmala} `;
      if (tanzilText.startsWith(prefix)) {
        tanzilText = tanzilText.slice(prefix.length);
        structural.push(`${key} : Basmala préfixée retirée du texte Tanzil`);
      } else {
        console.error(
          `\n[verify] ÉCHEC — verset ${key} : Basmala attendue en préfixe du texte\n` +
            `  Tanzil, mais absente. Le format de la source a changé : la comparaison\n` +
            `  n'est plus fiable, on s'arrête plutôt que de deviner.\n`,
        );
        return 1;
      }
    }

    const { text: qpcText, wordAt, removed: removedLocal } = joinWords(verse);

    // Même retrait des deux côtés, sinon la comparaison serait biaisée.
    const { text: tanzilStripped, removed: removedTanzil } = stripAnnotations(tanzilText);
    tanzilText = tanzilStripped;

    for (const [codepoint, count] of removedLocal) {
      annotationsRemoved.set(
        codepoint,
        (annotationsRemoved.get(codepoint) ?? 0) + count,
      );
    }
    for (const [codepoint, count] of removedTanzil) {
      annotationsRemoved.set(
        codepoint,
        (annotationsRemoved.get(codepoint) ?? 0) + count,
      );
    }

    if (tanzilText === qpcText) {
      console.log(`[verify] ${key} — identique (${Array.from(qpcText).length} caractères)`);
      continue;
    }

    const tLen = Array.from(tanzilText).length;
    const qLen = Array.from(qpcText).length;

    console.error(`\n[verify] DIVERGENCE — verset ${key}`);

    if (tLen !== qLen) {
      const { prefix, tanzilRegion, qpcRegion } = localizeRegion(tanzilText, qpcText);
      totalDivergences += Math.max(tanzilRegion.length, qpcRegion.length);
      console.error(
        `  longueurs différentes : Tanzil ${tLen} caractères, ` +
          `Quran Foundation ${qLen} caractères\n` +
          `  zone divergente à partir de la position ${prefix} (0-indexée)\n` +
          `    Tanzil           : ${codepointList(tanzilRegion)}\n` +
          `    Quran Foundation : ${codepointList(qpcRegion)}\n` +
          `  (positions non alignables : aucune correspondance caractère à ` +
          `caractère n'est supposée)`,
      );
      continue;
    }

    const divergences = compare(tanzilText, qpcText, wordAt);
    totalDivergences += divergences.length;
    variantDivergences += divergences.filter((d) => d.variant !== null).length;

    const qpcChars = Array.from(qpcText);

    for (const divergence of divergences) {
      const label = divergence.variant
        ? `VARIANTE D'ENCODAGE CONNUE — ${divergence.variant.note}`
        : 'DIVERGENCE TEXTUELLE';
      const word =
        divergence.wordPosition === null
          ? 'séparateur'
          : `mot ${divergence.wordPosition}`;

      console.error(
        `  position ${divergence.index} (0-indexée), ${word} — ${label}\n` +
          `    Tanzil           : ${describeCodepoint(divergence.tanzil)}\n` +
          `    Quran Foundation : ${describeCodepoint(divergence.qpc)}\n` +
          `    contexte (QF)    : ${contextOf(qpcChars, divergence.index)}`,
      );
    }
  }

  if (structural.length > 0) {
    console.log(`\n[verify] normalisations structurelles appliquées :`);
    for (const note of structural) console.log(`  - ${note}`);
    console.log(
      `  (marque de fin de verset exclue : comparaison sur les mots ` +
        `char_type_name === "word")`,
    );
  }

  if (annotationsRemoved.size > 0) {
    console.log(`\n[verify] signes d'annotation retirés des DEUX côtés avant comparaison :`);
    for (const [codepoint, count] of annotationsRemoved) {
      const hex = `U+${codepoint.toString(16).toUpperCase().padStart(4, '0')}`;
      console.log(`  - ${hex} × ${count} — ${ANNOTATION_MARKS.get(codepoint)}`);
    }
    console.log(
      `  Aucun de ces signes ne porte d'information orthographique.\n` +
        `  Tout autre signe non listé fait toujours échouer la vérification.`,
    );
  }

  if (totalDivergences === 0) {
    console.log(
      `\n[verify] ✔ SUCCÈS — sourate ${chapter} : les ${local.verses.length} versets ` +
        `sont identiques\n` +
        `         caractère par caractère, diacritiques inclus, entre\n` +
        `         Quran Foundation (text_uthmani) et Tanzil (Uthmani).\n`,
    );
    return 0;
  }

  console.error(
    `\n[verify] ✘ ÉCHEC — ${totalDivergences} divergence(s) sur la sourate ${chapter}\n` +
      `         dont ${variantDivergences} étiquetée(s) « variante d'encodage connue »\n` +
      `         et ${totalDivergences - variantDivergences} divergence(s) textuelle(s).\n\n` +
      `         Une variante d'encodage connue fait échouer la vérification au même\n` +
      `         titre qu'une divergence textuelle : l'étiquette sert au diagnostic,\n` +
      `         elle n'autorise rien. Aucune différence n'est ignorée ni arrondie.\n\n` +
      `         Ne rien corriger à la main dans data/${chapter}/quran.json.\n` +
      `         Remonter à la source : paramètres du fetch, ou choix du texte Tanzil.\n`,
  );
  return 1;
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[verify] ÉCHEC\n${message}\n`);
    process.exit(1);
  });
