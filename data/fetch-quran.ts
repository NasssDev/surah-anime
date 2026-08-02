#!/usr/bin/env tsx
/**
 * fetch-quran.ts — texte arabe Hafs d'une sourate, mot par mot.
 *
 * Champ de référence : `text_qpc_hafs` (KFGQPC Hafs), au verset et au mot.
 *
 * Deux routes vers la MÊME donnée, chez le même éditeur (Quran Foundation) :
 *
 *   public      api.quran.com/api/v4 — sans authentification.  ← DÉFAUT
 *               Renvoie exactement les mêmes champs : text_qpc_hafs au verset
 *               et au mot, char_type_name, position, location, pagination.
 *               Vérifié sur la sourate 105 : structure identique.
 *   foundation  apis.quran.foundation — OAuth2 client_credentials.
 *               Route « officielle », exige des identifiants applicatifs.
 *
 * Le choix se fait par la variable QURAN_SOURCE (public | foundation).
 * Par défaut « public » : aucune identification à gérer, donc rien qui expire.
 * Le parsing et les contrôles sont communs aux deux routes — une réponse
 * inattendue échoue de la même façon, quelle que soit la source.
 *
 * Dans tous les cas la vérification croisée Tanzil (verify.ts) reste le seul
 * juge du texte obtenu : la source n'est jamais crue sur parole.
 *
 * Script DÉTERMINISTE : fetch + parsing + écriture. Aucun appel LLM.
 * Aucun caractère arabe n'est écrit dans ce fichier : tout provient de l'API.
 *
 * Usage : tsx data/fetch-quran.ts [numéro de sourate]   (défaut : 105)
 *         QURAN_SOURCE=foundation tsx data/fetch-quran.ts 105
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { parseCli, quranJsonPath } from './lib/paths.ts';

// ─── Paramètres ──────────────────────────────────────────────────────────────

const { chapter: CHAPTER } = parseCli();

const OUTPUT_PATH = quranJsonPath(CHAPTER);

/** Environnements authentifiés publiés par Quran Foundation. */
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

/** Route publique, sans authentification. */
const PUBLIC_API = 'https://api.quran.com/api/v4';

const SOURCE_MODES = ['public', 'foundation'] as const;
type SourceMode = (typeof SOURCE_MODES)[number];

/** Source résolue : où interroger, avec quels en-têtes, sous quel nom. */
interface ResolvedSource {
  mode: SourceMode;
  label: string;
  endpoint: string;
  headers: Record<string, string>;
}

/**
 * Champ de RENDU : encodage KFGQPC, celui qu'attend la police UthmanicHafs.
 * C'est lui qui part à l'écran.
 */
const VERSE_FIELD = 'text_qpc_hafs';

/**
 * Champ de VÉRIFICATION : encodage Uthmani, la même convention que Tanzil.
 * Comparer le KFGQPC à Tanzil revient à comparer deux encodages différents du
 * même texte — impossible à faire passer. Les deux champs sont donc récupérés :
 * on rend avec l'un, on vérifie avec l'autre.
 */
const VERIFY_FIELD = 'text_uthmani';

const VERSE_FIELDS = [VERSE_FIELD, VERIFY_FIELD] as const;

/** Champs mot à mot. `position` et `char_type_name` sont renvoyés par défaut. */
const WORD_FIELDS = [VERSE_FIELD, VERIFY_FIELD, 'location'] as const;

const PER_PAGE = 50;
const REQUEST_TIMEOUT_MS = 30_000;

// ─── Types de la réponse API (sous-ensemble utilisé) ─────────────────────────

interface ApiWord {
  position: number;
  char_type_name: string;
  text_qpc_hafs?: string;
  text_uthmani?: string;
  location?: string;
}

interface ApiVerse {
  verse_number: number;
  verse_key: string;
  text_qpc_hafs?: string;
  text_uthmani?: string;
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

/**
 * Choisit la route et prépare les en-têtes. Seule la route `foundation`
 * déclenche une authentification — la route publique n'en a pas besoin.
 */
async function resolveSource(): Promise<ResolvedSource> {
  const raw = (process.env.QURAN_SOURCE ?? 'public').trim();

  if (!SOURCE_MODES.includes(raw as SourceMode)) {
    fail(
      `QURAN_SOURCE invalide : "${raw}".\n` +
        `  valeurs acceptées : ${SOURCE_MODES.join(', ')}`,
    );
  }

  if (raw === 'public') {
    return {
      mode: 'public',
      label: `api.quran.com v4 (publique, sans authentification)`,
      endpoint: `${PUBLIC_API}/verses/by_chapter/${CHAPTER}`,
      headers: { Accept: 'application/json' },
    };
  }

  const credentials = readCredentials();
  const { api } = ENVIRONMENTS[credentials.environment];
  const accessToken = await requestAccessToken(credentials);

  return {
    mode: 'foundation',
    label: `Quran Foundation Content API v4 (${credentials.environment}, OAuth2) ${api}`,
    endpoint: `${api}/content/api/v4/verses/by_chapter/${CHAPTER}`,
    headers: {
      'x-auth-token': accessToken,
      'x-client-id': credentials.clientId,
      Accept: 'application/json',
    },
  };
}

async function fetchVerses(source: ResolvedSource): Promise<ApiVerse[]> {
  const { endpoint } = source;

  const collected: ApiVerse[] = [];
  let page = 1;
  let guard = 0;

  for (;;) {
    if (++guard > 50) {
      fail(`Pagination anormale : plus de 50 pages pour la sourate ${CHAPTER}.`);
    }

    const url = new URL(endpoint);
    url.searchParams.set('words', 'true');
    url.searchParams.set('fields', VERSE_FIELDS.join(','));
    url.searchParams.set('word_fields', WORD_FIELDS.join(','));
    url.searchParams.set('per_page', String(PER_PAGE));
    url.searchParams.set('page', String(page));

    const response = await httpRequest(
      url.toString(),
      { method: 'GET', headers: source.headers },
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

  return collected;
}

// ─── Validation et normalisation ─────────────────────────────────────────────

interface OutputWord {
  position: number;
  charType: string;
  /** Encodage KFGQPC — rendu. */
  text: string;
  /** Encodage Uthmani — vérification croisée Tanzil. */
  textUthmani: string;
  location: string | null;
}

interface OutputVerse {
  verseNumber: number;
  verseKey: string;
  /** Texte Hafs complet tel que renvoyé par l'API, marque de fin de verset incluse. */
  textQpcHafs: string;
  /** Même verset en encodage Uthmani. Sert à la vérification, jamais au rendu. */
  textUthmani: string;
  /** Mots (char_type_name === "word") joints par une espace. Dérivé, sans marque de fin. */
  textWordsOnly: string;
  /** Idem en encodage Uthmani. C'est CE champ que verify.ts compare à Tanzil. */
  textUthmaniWordsOnly: string;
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
  if (typeof verse.text_uthmani !== 'string' || verse.text_uthmani.length === 0) {
    fail(
      `Verset ${key} : champ "${VERIFY_FIELD}" absent ou vide.\n` +
        `  Sans lui, la vérification croisée Tanzil est impossible.`,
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
    // La marque de fin de verset n'existe qu'en encodage KFGQPC : Tanzil ne la
    // porte pas. On ne l'exige donc qu'en text_qpc_hafs.
    const isEnd = word.char_type_name === 'end';
    if (!isEnd && (typeof word.text_uthmani !== 'string' || word.text_uthmani.length === 0)) {
      fail(`Verset ${key}, mot ${index + 1} : champ "${VERIFY_FIELD}" absent ou vide.`);
    }
    return {
      position: word.position,
      charType: word.char_type_name,
      text: word.text_qpc_hafs,
      textUthmani: word.text_uthmani ?? '',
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
    textUthmani: verse.text_uthmani,
    textWordsOnly: textWords.map((word) => word.text).join(' '),
    textUthmaniWordsOnly: textWords.map((word) => word.textUthmani).join(' '),
    endMarker: endWords[0]?.text ?? null,
    wordCount: textWords.length,
    words,
  };
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const source = await resolveSource();

  console.log(`[fetch-quran] sourate ${CHAPTER} — ${source.label}`);

  const apiVerses = await fetchVerses(source);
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
      provider: 'Quran Foundation',
      route: source.mode,
      endpoint: source.endpoint,
      verseField: VERSE_FIELD,
      verifyField: VERIFY_FIELD,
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
