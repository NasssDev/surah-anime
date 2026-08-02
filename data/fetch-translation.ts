#!/usr/bin/env tsx
/**
 * fetch-translation.ts — traduction française d'une sourate.
 *
 * Source unique : quranenc.com
 *   GET /api/v1/translation/sura/{clé}/{sourate}
 *   GET /api/v1/translations/list   (numéro de version, obligatoire — licence)
 *
 * Script DÉTERMINISTE : fetch + parsing + écriture. Aucun appel LLM.
 * Aucun mot de traduction n'est écrit dans ce fichier : tout provient de l'API.
 *
 * Licence quranenc : rediffusion autorisée sans aucune modification, ajout ni
 * suppression, source citée et numéro de version mentionné. Conséquence
 * technique directe : le texte est stocké octet pour octet tel que renvoyé
 * (pas de trim, pas de normalisation, pas de troncature), et l'absence de
 * numéro de version est une erreur bloquante, pas un avertissement.
 *
 * Usage : tsx data/fetch-translation.ts [numéro de sourate]   (défaut : 105)
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { parseCli, translationJsonPath } from './lib/paths.ts';

// ─── Paramètres ──────────────────────────────────────────────────────────────

const { chapter: CHAPTER } = parseCli();

/**
 * Traduction retenue : Rachid Maach (« French Translation - Rachid Maach »).
 * Surchargeable par TRANSLATION_KEY pour comparer une autre traduction, mais
 * la valeur par défaut est le choix éditorial du projet, pas un réglage.
 */
const TRANSLATION_KEY = process.env.TRANSLATION_KEY?.trim() || 'french_rashid';

const API_BASE = 'https://quranenc.com/api/v1';
const SURA_URL = `${API_BASE}/translation/sura/${TRANSLATION_KEY}/${CHAPTER}`;
const LIST_URL = `${API_BASE}/translations/list`;

const OUTPUT_PATH = translationJsonPath(CHAPTER);

const REQUEST_TIMEOUT_MS = 30_000;

// ─── Types de la réponse API (sous-ensemble utilisé) ─────────────────────────

interface ApiAyah {
  id?: string;
  sura?: string;
  aya?: string;
  arabic_text?: string;
  translation?: string;
  footnotes?: string;
}

interface ApiSuraResponse {
  result?: ApiAyah[];
}

interface ApiTranslationInfo {
  key?: string;
  version?: string;
  last_update?: number;
  title?: string;
  description?: string;
  language_iso_code?: string;
  direction?: string;
}

interface ApiListResponse {
  translations?: ApiTranslationInfo[];
}

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class FetchTranslationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchTranslationError';
  }
}

function fail(message: string): never {
  throw new FetchTranslationError(message);
}

/** fetch avec timeout et message d'erreur explicite. Jamais d'échec silencieux. */
async function httpGetJson<T>(url: string, what: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(
      `${what} : échec réseau sur ${url}\n` +
        `  cause : ${reason}\n` +
        `  (timeout ${REQUEST_TIMEOUT_MS} ms)`,
    );
  }

  if (!response.ok) {
    let body = '';
    try {
      body = (await response.text()).slice(0, 600);
    } catch {
      body = '<corps de réponse illisible>';
    }
    fail(
      `${what} : HTTP ${response.status} ${response.statusText} sur ${url}\n` +
        `  réponse : ${body}`,
    );
  }

  const raw = await response.text();
  try {
    return JSON.parse(raw) as T;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(
      `${what} : réponse non-JSON (${reason})\n` +
        `  début de la réponse : ${raw.slice(0, 300)}`,
    );
  }
}

// ─── Numéro de version (obligatoire) ─────────────────────────────────────────

async function fetchTranslationInfo(): Promise<ApiTranslationInfo> {
  const payload = await httpGetJson<ApiListResponse>(
    LIST_URL,
    'Catalogue des traductions quranenc',
  );

  if (!Array.isArray(payload.translations)) {
    fail(
      `Catalogue des traductions quranenc : champ "translations" absent ou invalide.`,
    );
  }

  const info = payload.translations.find((item) => item.key === TRANSLATION_KEY);

  if (!info) {
    const french = payload.translations
      .filter((item) => item.language_iso_code === 'fr')
      .map((item) => `    - ${item.key} (version ${item.version}) — ${item.title}`)
      .join('\n');

    fail(
      `La clé "${TRANSLATION_KEY}" n'apparaît pas dans le catalogue quranenc\n` +
        `  (${LIST_URL}, ${payload.translations.length} traductions listées).\n\n` +
        `  L'endpoint /translation/sura/${TRANSLATION_KEY}/${CHAPTER} répond peut-être\n` +
        `  encore, mais sans entrée au catalogue il n'existe AUCUN numéro de version\n` +
        `  publié pour cette traduction. Or la licence quranenc impose de mentionner\n` +
        `  le numéro de version, et le projet impose de mettre à jour vers la dernière\n` +
        `  version publiée. Traduction non versionnée = traduction non publiable.\n\n` +
        `  On ne fabrique pas un numéro de version. Décision humaine requise.\n\n` +
        `  Traductions françaises actuellement au catalogue :\n${french || '    (aucune)'}\n`,
    );
  }

  if (typeof info.version !== 'string' || info.version.trim() === '') {
    fail(
      `La traduction "${TRANSLATION_KEY}" est au catalogue mais sans numéro de version.\n` +
        `  La licence quranenc impose de mentionner la version. On s'arrête ici.`,
    );
  }

  return info;
}

// ─── Récupération de la sourate ──────────────────────────────────────────────

interface OutputVerse {
  verseNumber: number;
  verseKey: string;
  /** Texte de la traduction, STRICTEMENT verbatim tel que renvoyé par l'API. */
  translation: string;
  /** Notes de bas de page, verbatim. Chaîne vide si l'API en renvoie une. */
  footnotes: string | null;
}

async function fetchSura(): Promise<OutputVerse[]> {
  const payload = await httpGetJson<ApiSuraResponse>(
    SURA_URL,
    `Traduction ${TRANSLATION_KEY} de la sourate ${CHAPTER}`,
  );

  if (!Array.isArray(payload.result) || payload.result.length === 0) {
    fail(
      `Traduction ${TRANSLATION_KEY} sourate ${CHAPTER} : champ "result" absent ou vide.\n` +
        `  URL : ${SURA_URL}`,
    );
  }

  const verses = payload.result.map((ayah, index) => {
    const label = `verset ${index + 1}`;

    if (typeof ayah.aya !== 'string' || !/^\d+$/.test(ayah.aya)) {
      fail(`Traduction, ${label} : champ "aya" absent ou non numérique.`);
    }
    if (typeof ayah.sura !== 'string' || Number(ayah.sura) !== CHAPTER) {
      fail(
        `Traduction, ${label} : champ "sura" incohérent ` +
          `(attendu ${CHAPTER}, reçu ${String(ayah.sura)}).`,
      );
    }
    // Verbatim : on vérifie la présence, on ne touche pas au contenu.
    if (typeof ayah.translation !== 'string' || ayah.translation.length === 0) {
      fail(
        `Traduction, ${label} : champ "translation" absent ou vide.\n` +
          `  Le projet interdit de combler un trou de traduction. On s'arrête ici.`,
      );
    }

    const verseNumber = Number(ayah.aya);

    return {
      verseNumber,
      verseKey: `${CHAPTER}:${verseNumber}`,
      translation: ayah.translation,
      footnotes: typeof ayah.footnotes === 'string' ? ayah.footnotes : null,
    } satisfies OutputVerse;
  });

  verses.sort((a, b) => a.verseNumber - b.verseNumber);

  verses.forEach((verse, index) => {
    if (verse.verseNumber !== index + 1) {
      fail(
        `Numérotation des versets incohérente dans la traduction : ` +
          `attendu ${index + 1}, reçu ${verse.verseNumber}.`,
      );
    }
  });

  return verses;
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(
    `[fetch-translation] sourate ${CHAPTER} — quranenc / ${TRANSLATION_KEY}`,
  );

  // Le numéro de version est récupéré EN PREMIER : sans lui, rien n'est écrit.
  const info = await fetchTranslationInfo();
  console.log(`[fetch-translation] version ${info.version} — ${info.title}`);

  const verses = await fetchSura();
  console.log(`[fetch-translation] ${verses.length} versets reçus`);

  const output = {
    chapter: CHAPTER,
    verseCount: verses.length,
    translation: {
      key: TRANSLATION_KEY,
      /** Numéro de version renvoyé par l'API — obligatoire au générique (licence). */
      version: info.version,
      title: info.title ?? null,
      languageIsoCode: info.language_iso_code ?? null,
      direction: info.direction ?? null,
      lastUpdate: info.last_update ?? null,
      lastUpdateIso:
        typeof info.last_update === 'number'
          ? new Date(info.last_update * 1000).toISOString()
          : null,
    },
    source: {
      provider: 'quranenc.com',
      suraUrl: SURA_URL,
      catalogUrl: LIST_URL,
      /**
       * L'endpoint renvoie aussi un champ `arabic_text`. Il n'est
       * volontairement PAS stocké : la référence arabe du projet est
       * data/<sourate>/quran.json (Quran Foundation, text_qpc_hafs), source unique.
       */
      arabicTextIntentionallyNotStored: true,
      licence:
        'Rediffusion autorisée sans modification, ajout ni suppression ; ' +
        'source citée et numéro de version mentionné ; mise à jour vers la ' +
        'dernière version publiée.',
      verbatim: true,
      fetchedAt: new Date().toISOString(),
    },
    verses,
  };

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

  console.log(
    `[fetch-translation] écrit ${OUTPUT_PATH}\n` +
      `                    ${output.verseCount} versets, version ${info.version}`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[fetch-translation] ÉCHEC\n${message}\n`);
  process.exit(1);
});
