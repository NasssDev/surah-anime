#!/usr/bin/env tsx
/**
 * fetch-quran.ts — texte arabe Hafs de la sourate 105 (Al-Fil), mot par mot.
 *
 * Source unique : Quran Foundation Content API v4, champ `text_qpc_hafs`.
 *   https://api-docs.quran.foundation
 *
 * Script DÉTERMINISTE : fetch + parsing + écriture. Aucun appel LLM.
 * Aucun caractère arabe n'est écrit dans ce fichier : tout provient de l'API.
 *
 * Authentification : OAuth2 client_credentials. Les identifiants sont lus
 * dans l'environnement, jamais en dur. Sans identifiants, le script s'arrête.
 *
 * Usage : tsx data/fetch-quran.ts
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── Paramètres ──────────────────────────────────────────────────────────────

const CHAPTER = 105;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'data', `quran-${CHAPTER}.json`);

/** Environnements publiés par Quran Foundation. */
const ENVIRONMENTS = {
  production: {
    token: 'https://oauth2.quran.foundation/oauth2/token',
    api: 'https://apis.quran.foundation',
  },
  prelive: {
    token: 'https://prelive-oauth2.quran.foundation/oauth2/token',
    api: 'https://apis-prelive.quran.foundation',
  },
} as const;

type EnvName = keyof typeof ENVIRONMENTS;

/** Champ verset demandé. C'est LE champ de référence du projet. */
const VERSE_FIELD = 'text_qpc_hafs';

/** Champs mot à mot. `position` et `char_type_name` sont renvoyés par défaut. */
const WORD_FIELDS = ['text_qpc_hafs', 'location'] as const;

const PER_PAGE = 50;
const REQUEST_TIMEOUT_MS = 30_000;

// ─── Types de la réponse API (sous-ensemble utilisé) ─────────────────────────

interface ApiWord {
  position: number;
  char_type_name: string;
  text_qpc_hafs?: string;
  location?: string;
}

interface ApiVerse {
  verse_number: number;
  verse_key: string;
  text_qpc_hafs?: string;
  words?: ApiWord[];
}

interface ApiPage {
  verses: ApiVerse[];
  pagination?: {
    current_page: number;
    next_page: number | null;
    total_pages: number;
    total_records: number;
  };
}

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class FetchQuranError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchQuranError';
  }
}

function fail(message: string): never {
  throw new FetchQuranError(message);
}

/**
 * fetch avec timeout et message d'erreur explicite.
 * Aucun appel réseau du projet ne doit échouer en silence.
 */
async function httpRequest(
  url: string,
  init: RequestInit,
  what: string,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(
      `${what} : échec réseau sur ${url}\n` +
        `  cause : ${reason}\n` +
        `  (timeout ${REQUEST_TIMEOUT_MS} ms, vérifier la connexion et l'URL)`,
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

  return response;
}

async function readJson<T>(response: Response, what: string): Promise<T> {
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

// ─── Identifiants ────────────────────────────────────────────────────────────

interface Credentials {
  clientId: string;
  clientSecret: string;
  environment: EnvName;
}

function readCredentials(): Credentials {
  const clientId = process.env.QURAN_FOUNDATION_CLIENT_ID?.trim();
  const clientSecret = process.env.QURAN_FOUNDATION_CLIENT_SECRET?.trim();
  const rawEnv = (process.env.QURAN_FOUNDATION_ENV ?? 'production').trim();

  if (!isEnvName(rawEnv)) {
    fail(
      `QURAN_FOUNDATION_ENV invalide : "${rawEnv}".\n` +
        `  valeurs acceptées : ${Object.keys(ENVIRONMENTS).join(', ')}`,
    );
  }

  const missing: string[] = [];
  if (!clientId) missing.push('QURAN_FOUNDATION_CLIENT_ID');
  if (!clientSecret) missing.push('QURAN_FOUNDATION_CLIENT_SECRET');

  if (missing.length > 0) {
    fail(
      `Identifiants Quran Foundation absents : ${missing.join(', ')}.\n\n` +
        `  L'API Content de Quran Foundation exige une authentification OAuth2\n` +
        `  (client_credentials, scope "content"). Aucune valeur n'est codée en dur\n` +
        `  dans ce dépôt et aucun stub n'est fourni : le texte coranique ne vient\n` +
        `  que d'une source authentifiée et vérifiée.\n\n` +
        `  Pour obtenir des identifiants :\n` +
        `    1. demander un accès sur https://api-docs.quran.foundation\n` +
        `    2. exporter les variables avant de lancer le script :\n` +
        `         export QURAN_FOUNDATION_CLIENT_ID="…"\n` +
        `         export QURAN_FOUNDATION_CLIENT_SECRET="…"\n` +
        `       (optionnel) export QURAN_FOUNDATION_ENV="prelive"\n`,
    );
  }

  return {
    clientId: clientId as string,
    clientSecret: clientSecret as string,
    environment: rawEnv,
  };
}

function isEnvName(value: string): value is EnvName {
  return Object.prototype.hasOwnProperty.call(ENVIRONMENTS, value);
}

async function requestAccessToken(credentials: Credentials): Promise<string> {
  const { token: tokenUrl } = ENVIRONMENTS[credentials.environment];
  const basic = Buffer.from(
    `${credentials.clientId}:${credentials.clientSecret}`,
  ).toString('base64');

  const response = await httpRequest(
    tokenUrl,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        scope: 'content',
      }).toString(),
    },
    "Obtention du jeton OAuth2 Quran Foundation",
  );

  const payload = await readJson<{ access_token?: string }>(
    response,
    'Jeton OAuth2 Quran Foundation',
  );

  if (!payload.access_token) {
    fail(
      `Jeton OAuth2 Quran Foundation : champ "access_token" absent de la réponse.\n` +
        `  Vérifier que le client dispose bien du scope "content".`,
    );
  }

  return payload.access_token;
}

// ─── Récupération des versets ────────────────────────────────────────────────

async function fetchVerses(
  credentials: Credentials,
  accessToken: string,
): Promise<{ verses: ApiVerse[]; endpoint: string }> {
  const { api } = ENVIRONMENTS[credentials.environment];
  const endpoint = `${api}/content/api/v4/verses/by_chapter/${CHAPTER}`;

  const collected: ApiVerse[] = [];
  let page = 1;
  let guard = 0;

  for (;;) {
    if (++guard > 50) {
      fail(`Pagination anormale : plus de 50 pages pour la sourate ${CHAPTER}.`);
    }

    const url = new URL(endpoint);
    url.searchParams.set('words', 'true');
    url.searchParams.set('fields', VERSE_FIELD);
    url.searchParams.set('word_fields', WORD_FIELDS.join(','));
    url.searchParams.set('per_page', String(PER_PAGE));
    url.searchParams.set('page', String(page));

    const response = await httpRequest(
      url.toString(),
      {
        method: 'GET',
        headers: {
          'x-auth-token': accessToken,
          'x-client-id': credentials.clientId,
          Accept: 'application/json',
        },
      },
      `Versets de la sourate ${CHAPTER} (page ${page})`,
    );

    const payload = await readJson<ApiPage>(
      response,
      `Versets de la sourate ${CHAPTER} (page ${page})`,
    );

    if (!Array.isArray(payload.verses)) {
      fail(
        `Réponse inattendue pour la sourate ${CHAPTER} (page ${page}) :\n` +
          `  le champ "verses" est absent ou n'est pas un tableau.`,
      );
    }

    collected.push(...payload.verses);

    const nextPage = payload.pagination?.next_page ?? null;
    if (nextPage === null) break;
    page = nextPage;
  }

  if (collected.length === 0) {
    fail(`Aucun verset renvoyé pour la sourate ${CHAPTER}.`);
  }

  return { verses: collected, endpoint };
}

// ─── Validation et normalisation ─────────────────────────────────────────────

interface OutputWord {
  position: number;
  charType: string;
  text: string;
  location: string | null;
}

interface OutputVerse {
  verseNumber: number;
  verseKey: string;
  /** Texte Hafs complet tel que renvoyé par l'API, marque de fin de verset incluse. */
  textQpcHafs: string;
  /** Mots (char_type_name === "word") joints par une espace. Dérivé, sans marque de fin. */
  textWordsOnly: string;
  /** Marque de fin de verset (char_type_name === "end"), telle que renvoyée. */
  endMarker: string | null;
  wordCount: number;
  words: OutputWord[];
}

function buildVerse(verse: ApiVerse): OutputVerse {
  const key = verse.verse_key ?? `${CHAPTER}:${verse.verse_number}`;

  if (typeof verse.verse_number !== 'number') {
    fail(`Verset sans "verse_number" exploitable (clé ${key}).`);
  }
  if (typeof verse.text_qpc_hafs !== 'string' || verse.text_qpc_hafs.length === 0) {
    fail(
      `Verset ${key} : champ "${VERSE_FIELD}" absent ou vide.\n` +
        `  Le projet n'accepte aucune substitution : on s'arrête ici.`,
    );
  }
  if (!Array.isArray(verse.words) || verse.words.length === 0) {
    fail(
      `Verset ${key} : découpage mot à mot absent.\n` +
        `  Vérifier que le paramètre words=true est bien accepté par l'API.`,
    );
  }

  const words: OutputWord[] = verse.words.map((word, index) => {
    if (typeof word.text_qpc_hafs !== 'string' || word.text_qpc_hafs.length === 0) {
      fail(
        `Verset ${key}, mot ${index + 1} : champ "${VERSE_FIELD}" absent ou vide.`,
      );
    }
    if (typeof word.position !== 'number') {
      fail(`Verset ${key}, mot ${index + 1} : champ "position" absent.`);
    }
    if (typeof word.char_type_name !== 'string') {
      fail(`Verset ${key}, mot ${index + 1} : champ "char_type_name" absent.`);
    }
    return {
      position: word.position,
      charType: word.char_type_name,
      text: word.text_qpc_hafs,
      location: word.location ?? null,
    };
  });

  // Les positions doivent être 1..n, dans l'ordre. Sinon le karaoké mot à mot
  // et la vérification Tanzil s'appuieraient sur un ordre faux.
  words.forEach((word, index) => {
    if (word.position !== index + 1) {
      fail(
        `Verset ${key} : positions de mots non contiguës.\n` +
          `  attendu ${index + 1}, reçu ${word.position}`,
      );
    }
  });

  const textWords = words.filter((word) => word.charType === 'word');
  if (textWords.length === 0) {
    fail(`Verset ${key} : aucun mot de type "word".`);
  }

  const endWords = words.filter((word) => word.charType === 'end');
  if (endWords.length > 1) {
    fail(`Verset ${key} : ${endWords.length} marques de fin de verset.`);
  }

  return {
    verseNumber: verse.verse_number,
    verseKey: key,
    textQpcHafs: verse.text_qpc_hafs,
    textWordsOnly: textWords.map((word) => word.text).join(' '),
    endMarker: endWords[0]?.text ?? null,
    wordCount: textWords.length,
    words,
  };
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const credentials = readCredentials();
  const { api } = ENVIRONMENTS[credentials.environment];

  console.log(
    `[fetch-quran] sourate ${CHAPTER} — API Quran Foundation (${credentials.environment}) ${api}`,
  );

  const accessToken = await requestAccessToken(credentials);
  console.log('[fetch-quran] jeton OAuth2 obtenu');

  const { verses: apiVerses, endpoint } = await fetchVerses(credentials, accessToken);
  console.log(`[fetch-quran] ${apiVerses.length} versets reçus`);

  const verses = apiVerses
    .map(buildVerse)
    .sort((a, b) => a.verseNumber - b.verseNumber);

  // Numérotation 1..n stricte : un trou signalerait une pagination incomplète.
  verses.forEach((verse, index) => {
    if (verse.verseNumber !== index + 1) {
      fail(
        `Numérotation des versets incohérente : attendu ${index + 1}, ` +
          `reçu ${verse.verseNumber}.`,
      );
    }
  });

  const output = {
    chapter: CHAPTER,
    verseCount: verses.length,
    wordCount: verses.reduce((total, verse) => total + verse.wordCount, 0),
    source: {
      provider: 'Quran Foundation Content API v4',
      environment: credentials.environment,
      endpoint,
      verseField: VERSE_FIELD,
      wordFields: [...WORD_FIELDS],
      documentation: 'https://api-docs.quran.foundation',
      fetchedAt: new Date().toISOString(),
    },
    verses,
  };

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

  console.log(
    `[fetch-quran] écrit ${OUTPUT_PATH}\n` +
      `              ${output.verseCount} versets, ${output.wordCount} mots`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[fetch-quran] ÉCHEC\n${message}\n`);
  process.exit(1);
});
