#!/usr/bin/env tsx
/**
 * fetch-timings.ts — bornes de chaque verset à l'intérieur du MP3 gapless.
 *
 * ─── Choix de la source ──────────────────────────────────────────────────────
 *
 * Trois pistes ont été essayées pour la récitation d'Aziz Alili :
 *
 *   1. QUL (Quranic Universal Library), ressource 321.
 *      https://qul.tarteel.ai/resources/recitation/321
 *      La page annonce bien des segments, mais les liens « Download json » et
 *      « Download sqlite » pointent sur `#_` et l'endpoint de téléchargement
 *      répond HTTP 401 : les données ne sont pas accessibles sans compte.
 *      → écartée, car elle rendrait le pipeline non reproductible.
 *
 *   2. API Quran Foundation (apis.quran.foundation, OAuth2 client_credentials),
 *      celle qu'utilise déjà fetch-quran.ts.
 *      → écartée : son catalogue `chapter_recitations` ne renvoie pas de
 *      segments, et elle impose une authentification là où la donnée est
 *      publique.
 *
 *   3. API publique de quran.com, endpoint `qdc` (celui du lecteur du site) :
 *        GET /api/qdc/audio/reciters/{récitateur}/audio_files
 *            ?chapter={sourate}&segments=true
 *      → RETENUE. Sans authentification, elle renvoie l'URL exacte du MP3
 *      gapless (download.quranicaudio.com/quran/aziz_alili/…), la durée totale
 *      déclarée, et pour chaque verset `timestamp_from` / `timestamp_to` en
 *      millisecondes à l'intérieur de ce fichier.
 *
 * Mot à mot : le champ `segments` existe dans la réponse mais revient VIDE pour
 * ce récitateur. Aucun timestamp mot à mot n'est donc disponible. Le script
 * l'enregistre tel quel (`wordSegments: null`) et le signale ; il n'invente
 * ni n'interpole rien.
 *
 * ─── Garde-fou (non contournable) ────────────────────────────────────────────
 *
 * Avant toute écriture, la durée réelle du MP3 local est mesurée par ffprobe et
 * comparée à la durée couverte par les segments. Au-delà de TOLERANCE_MS,
 * le script sort en erreur : cela signifie que les segments décrivent un AUTRE
 * enregistrement du même récitateur, et tout le montage serait décalé.
 * Aucun ajustement, aucune interpolation, aucun recalage ne sont proposés.
 *
 * Script DÉTERMINISTE : fetch + ffprobe + écriture. Aucun appel LLM.
 *
 * Usage : tsx data/fetch-timings.ts [numéro de sourate] [--reciter alili]
 * Sortie : 0 si les segments concordent avec l'audio, 1 sinon.
 */

import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { dirname } from 'node:path';

import { probeDurationMs } from './lib/media.ts';
import {
  audioPath,
  parseCli,
  quranJsonPath,
  rel,
  timingsJsonPath,
  type Reciter,
} from './lib/paths.ts';

// ─── Paramètres ──────────────────────────────────────────────────────────────

const { chapter: CHAPTER, reciter: RECITER } = parseCli();

const API_BASE = 'https://api.quran.com/api/qdc';

/**
 * Écart maximal toléré entre la durée du fichier audio et la durée couverte
 * par les segments. Au-delà, on considère que ce n'est pas le même
 * enregistrement. Volontairement serré : un décalage d'une seconde est déjà
 * visible à l'image.
 */
const TOLERANCE_MS = 1000;

const REQUEST_TIMEOUT_MS = 30_000;

// ─── Types de la réponse API (sous-ensemble utilisé) ─────────────────────────

interface ApiVerseTiming {
  verse_key?: string;
  timestamp_from?: number;
  timestamp_to?: number;
  duration?: number;
  segments?: unknown[];
}

interface ApiAudioFile {
  id?: number;
  chapter_id?: number;
  format?: string;
  file_size?: number;
  audio_url?: string;
  duration?: number;
  verse_timings?: ApiVerseTiming[];
}

interface ApiResponse {
  audio_files?: ApiAudioFile[];
}

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class FetchTimingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchTimingsError';
  }
}

function fail(message: string): never {
  throw new FetchTimingsError(message);
}

/** fetch avec timeout et message explicite. Aucun appel réseau ne doit échouer en silence. */
async function httpRequest(url: string, what: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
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

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, FS.R_OK);
    return true;
  } catch {
    return false;
  }
}

// ─── Récupération des segments ───────────────────────────────────────────────

async function fetchAudioFile(
  reciter: Reciter,
): Promise<{ audioFile: ApiAudioFile; endpoint: string }> {
  const url = new URL(`${API_BASE}/audio/reciters/${reciter.qdcReciterId}/audio_files`);
  url.searchParams.set('chapter', String(CHAPTER));
  url.searchParams.set('segments', 'true');

  const what = `Segments de ${reciter.label}, sourate ${CHAPTER}`;
  const response = await httpRequest(url.toString(), what);
  const payload = await readJson<ApiResponse>(response, what);

  const files = payload.audio_files;
  if (!Array.isArray(files) || files.length === 0) {
    fail(
      `${what} : aucun fichier audio renvoyé.\n` +
        `  Vérifier que l'identifiant de récitateur ${reciter.qdcReciterId} existe\n` +
        `  encore côté quran.com et qu'il propose bien cette sourate.`,
    );
  }
  if (files.length > 1) {
    fail(
      `${what} : ${files.length} fichiers audio renvoyés pour une seule sourate.\n` +
        `  Réponse ambiguë : on s'arrête plutôt que de choisir au hasard.`,
    );
  }

  const audioFile = files[0] as ApiAudioFile;

  if (audioFile.chapter_id !== CHAPTER) {
    fail(
      `${what} : l'API a renvoyé la sourate ${String(audioFile.chapter_id)} ` +
        `au lieu de ${CHAPTER}.`,
    );
  }

  if (typeof audioFile.audio_url !== 'string' || audioFile.audio_url.length === 0) {
    fail(`${what} : champ "audio_url" absent de la réponse.`);
  }

  // Garde-fou d'identité : l'identifiant numérique pourrait être réattribué.
  // Le chemin du MP3 porte le nom du récitateur, il est plus difficile à confondre.
  if (!audioFile.audio_url.includes(RECITER.audioUrlSlug)) {
    fail(
      `${what} : l'URL renvoyée ne correspond pas au récitateur attendu.\n` +
        `  attendu  : une URL contenant "${RECITER.audioUrlSlug}"\n` +
        `  reçu     : ${audioFile.audio_url}\n` +
        `  L'identifiant ${RECITER.qdcReciterId} désigne peut-être désormais\n` +
        `  quelqu'un d'autre. Corriger RECITERS dans data/lib/paths.ts.`,
    );
  }

  return { audioFile, endpoint: url.toString() };
}

// ─── Validation et normalisation des segments ────────────────────────────────

interface OutputVerseTiming {
  verseNumber: number;
  verseKey: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  /** Timestamps mot à mot, si la source en fournit. `null` sinon — jamais interpolés. */
  wordSegments: number[][] | null;
}

function buildTimings(apiTimings: ApiVerseTiming[]): OutputVerseTiming[] {
  if (!Array.isArray(apiTimings) || apiTimings.length === 0) {
    fail(
      `Aucun découpage par verset renvoyé pour la sourate ${CHAPTER}.\n` +
        `  Le paramètre segments=true n'est peut-être plus supporté.`,
    );
  }

  const timings = apiTimings.map((timing, index) => {
    const key = timing.verse_key ?? `<verse_key absent, position ${index + 1}>`;

    if (typeof timing.verse_key !== 'string') {
      fail(`Segment ${index + 1} : champ "verse_key" absent.`);
    }

    const parts = timing.verse_key.split(':');
    if (parts.length !== 2 || Number(parts[0]) !== CHAPTER) {
      fail(
        `Segment ${key} : clé de verset hors sourate ${CHAPTER}.\n` +
          `  Les segments décrivent une autre sourate : on s'arrête.`,
      );
    }

    const verseNumber = Number(parts[1]);
    if (!Number.isInteger(verseNumber) || verseNumber < 1) {
      fail(`Segment ${key} : numéro de verset illisible.`);
    }

    if (typeof timing.timestamp_from !== 'number' || typeof timing.timestamp_to !== 'number') {
      fail(
        `Segment ${key} : bornes "timestamp_from" / "timestamp_to" absentes.\n` +
          `  Sans bornes en millisecondes, aucun montage n'est possible.`,
      );
    }

    if (timing.timestamp_to <= timing.timestamp_from) {
      fail(
        `Segment ${key} : borne de fin (${timing.timestamp_to} ms) ` +
          `avant ou égale à la borne de début (${timing.timestamp_from} ms).`,
      );
    }

    // Les segments mot à mot sont conservés bruts. Absents ou vides → null,
    // pour que l'aval sache que la donnée n'existe pas plutôt que de croire
    // à un tableau légitimement vide.
    const rawSegments = Array.isArray(timing.segments) ? timing.segments : [];
    const wordSegments =
      rawSegments.length > 0 ? (rawSegments as number[][]) : null;

    return {
      verseNumber,
      verseKey: timing.verse_key,
      startMs: timing.timestamp_from,
      endMs: timing.timestamp_to,
      durationMs: timing.timestamp_to - timing.timestamp_from,
      wordSegments,
    } satisfies OutputVerseTiming;
  });

  timings.sort((a, b) => a.verseNumber - b.verseNumber);

  // Numérotation 1..n stricte : un trou signalerait une réponse incomplète.
  timings.forEach((timing, index) => {
    if (timing.verseNumber !== index + 1) {
      fail(
        `Numérotation des versets incohérente dans les segments :\n` +
          `  attendu ${index + 1}, reçu ${timing.verseNumber}.`,
      );
    }
  });

  // Les bornes doivent être croissantes et jointives : un verset ne peut pas
  // commencer avant la fin du précédent, sinon le montage se chevauche.
  for (let index = 1; index < timings.length; index += 1) {
    const previous = timings[index - 1] as OutputVerseTiming;
    const current = timings[index] as OutputVerseTiming;
    if (current.startMs < previous.endMs) {
      fail(
        `Chevauchement entre les versets ${previous.verseNumber} et ` +
          `${current.verseNumber} :\n` +
          `  ${previous.verseNumber} finit à ${previous.endMs} ms, ` +
          `${current.verseNumber} commence à ${current.startMs} ms.`,
      );
    }
  }

  return timings;
}

/**
 * Contrôle croisé avec data/<sourate>/quran.json quand il est présent :
 * le nombre de versets doit être le même des deux côtés.
 * Absent, on ne bloque pas — fetch-timings doit pouvoir tourner en premier.
 */
async function crossCheckVerseCount(count: number): Promise<string> {
  const path = quranJsonPath(CHAPTER);
  if (!(await exists(path))) {
    return `quran.json absent (${rel(path)}) — contrôle du nombre de versets non effectué`;
  }

  let parsed: { verseCount?: number };
  try {
    parsed = JSON.parse(await readFile(path, 'utf8')) as { verseCount?: number };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(`${rel(path)} illisible : ${reason}`);
  }

  if (typeof parsed.verseCount !== 'number') {
    fail(`${rel(path)} : champ "verseCount" absent ou non numérique.`);
  }

  if (parsed.verseCount !== count) {
    fail(
      `Nombre de versets incohérent pour la sourate ${CHAPTER} :\n` +
        `  ${rel(path)} : ${parsed.verseCount} versets\n` +
        `  segments      : ${count} versets\n` +
        `  Les deux sources ne décrivent pas la même sourate.`,
    );
  }

  return `${count} versets, cohérent avec ${rel(path)}`;
}

// ─── Garde-fou audio ─────────────────────────────────────────────────────────

interface DurationCheck {
  fileMs: number;
  declaredMs: number | null;
  coveredMs: number;
}

/**
 * Compare la durée réelle du MP3 aux durées annoncées par la source.
 * Sort en erreur au-delà de TOLERANCE_MS. Ne corrige jamais rien.
 */
function assertDurationsMatch(check: DurationCheck): void {
  const problems: string[] = [];

  // La dernière borne ne peut pas dépasser la fin du fichier : ce serait un
  // montage qui pointe au-delà de l'audio.
  if (check.coveredMs > check.fileMs) {
    problems.push(
      `le dernier verset finit à ${check.coveredMs} ms, ` +
        `soit ${check.coveredMs - check.fileMs} ms APRÈS la fin du fichier ` +
        `(${check.fileMs} ms)`,
    );
  } else if (check.fileMs - check.coveredMs > TOLERANCE_MS) {
    problems.push(
      `le fichier dure ${check.fileMs} ms mais les segments ne couvrent que ` +
        `jusqu'à ${check.coveredMs} ms, soit ${check.fileMs - check.coveredMs} ms ` +
        `non couverts (tolérance ${TOLERANCE_MS} ms)`,
    );
  }

  if (check.declaredMs !== null) {
    const gap = Math.abs(check.declaredMs - check.fileMs);
    if (gap > TOLERANCE_MS) {
      problems.push(
        `la source annonce une durée de ${check.declaredMs} ms, le fichier ` +
          `mesure ${check.fileMs} ms, soit ${gap} ms d'écart ` +
          `(tolérance ${TOLERANCE_MS} ms)`,
      );
    }
  }

  if (problems.length === 0) return;

  fail(
    `LES SEGMENTS NE CORRESPONDENT PAS À CE FICHIER AUDIO.\n\n` +
      problems.map((problem) => `  • ${problem}`).join('\n') +
      `\n\n` +
      `  Un même récitateur a souvent plusieurs enregistrements en circulation.\n` +
      `  Des segments issus d'une autre prise décaleraient TOUT le montage.\n\n` +
      `  Rien n'a été écrit. Aucun ajustement n'est proposé : recaler ou\n` +
      `  interpoler des bornes fausses produirait une vidéo silencieusement\n` +
      `  désynchronisée, ce qui est pire qu'un échec.\n\n` +
      `  Que faire :\n` +
      `    - re-télécharger le MP3 depuis l'URL exacte renvoyée par l'API\n` +
      `      (elle est affichée plus haut dans le journal), ou\n` +
      `    - changer de source de segments.`,
  );
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mp3Path = audioPath(CHAPTER, RECITER);

  console.log(
    `[fetch-timings] sourate ${CHAPTER} — ${RECITER.label} (gapless)\n` +
      `[fetch-timings] source : api.quran.com /api/qdc (publique, sans authentification)`,
  );

  const { audioFile, endpoint } = await fetchAudioFile(RECITER);
  console.log(`[fetch-timings] MP3 de référence : ${audioFile.audio_url}`);

  const timings = buildTimings(audioFile.verse_timings ?? []);
  console.log(`[fetch-timings] ${timings.length} versets segmentés`);

  const crossCheck = await crossCheckVerseCount(timings.length);
  console.log(`[fetch-timings] ${crossCheck}`);

  // ─── Garde-fou, avant toute écriture ───────────────────────────────────────

  if (!(await exists(mp3Path))) {
    fail(
      `Fichier audio absent : ${rel(mp3Path)}\n\n` +
        `  Le garde-fou de concordance ne peut pas être exécuté sans lui, et\n` +
        `  écrire des segments non vérifiés est exactement ce que ce script\n` +
        `  doit empêcher.\n\n` +
        `  Le télécharger depuis l'URL que l'API vient de renvoyer :\n` +
        `    mkdir -p ${rel(dirname(mp3Path))}\n` +
        `    curl -L -o ${rel(mp3Path)} \\\n` +
        `      "${audioFile.audio_url}"`,
    );
  }

  const fileMs = await probeDurationMs(mp3Path);
  const declaredMs = typeof audioFile.duration === 'number' ? audioFile.duration : null;
  const coveredMs = (timings[timings.length - 1] as OutputVerseTiming).endMs;

  console.log(
    `[fetch-timings] durée mesurée (ffprobe) : ${fileMs} ms\n` +
      `[fetch-timings] durée annoncée par la source : ${declaredMs ?? 'non fournie'} ms\n` +
      `[fetch-timings] couverte par les segments : ${coveredMs} ms ` +
      `(fin du verset ${timings.length})`,
  );

  assertDurationsMatch({ fileMs, declaredMs, coveredMs });
  console.log(`[fetch-timings] ✔ concordance audio/segments vérifiée`);

  // ─── Écriture ──────────────────────────────────────────────────────────────

  const withWordSegments = timings.filter((timing) => timing.wordSegments !== null).length;
  if (withWordSegments === 0) {
    console.warn(
      `[fetch-timings] ⚠ aucun timestamp mot à mot fourni par cette source ` +
        `pour ${RECITER.label}.\n` +
        `                Le champ wordSegments vaut null : rien n'a été inventé.\n` +
        `                Un karaoké mot à mot devra attendre une autre source.`,
    );
  }

  /**
   * Amorce du fichier : intervalle qui précède le premier verset. Pour une
   * récitation gapless, c'est la Basmala. Elle est exposée explicitement pour
   * que le montage puisse en tenir compte au lieu de la découvrir à l'image.
   */
  const leadInMs = (timings[0] as OutputVerseTiming).startMs;
  const tailMs = fileMs - coveredMs;

  const output = {
    chapter: CHAPTER,
    verseCount: timings.length,
    reciter: {
      key: RECITER.slug,
      label: RECITER.label,
      qdcReciterId: RECITER.qdcReciterId,
    },
    audio: {
      path: rel(mp3Path),
      sourceUrl: audioFile.audio_url,
      /** Durée mesurée localement par ffprobe : c'est elle qui fait foi. */
      durationMs: fileMs,
      declaredDurationMs: declaredMs,
      /** Avant le verset 1 (Basmala pour une récitation gapless). */
      leadInMs,
      /** Après le dernier verset (silence de fin). */
      tailMs,
    },
    source: {
      provider: 'quran.com public API (qdc)',
      endpoint,
      documentation: 'https://api-docs.quran.foundation',
      wordSegmentsAvailable: withWordSegments > 0,
      toleranceMs: TOLERANCE_MS,
      fetchedAt: new Date().toISOString(),
    },
    verses: timings,
  };

  const outputPath = timingsJsonPath(CHAPTER);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

  console.log(
    `[fetch-timings] écrit ${rel(outputPath)}\n` +
      `                ${output.verseCount} versets, amorce ${leadInMs} ms, ` +
      `fin ${tailMs} ms`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[fetch-timings] ÉCHEC\n${message}\n`);
  process.exit(1);
});
