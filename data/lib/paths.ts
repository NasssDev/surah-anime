/**
 * paths.ts — arborescence du projet et lecture des paramètres de ligne de commande.
 *
 * Un seul endroit décide où vivent les fichiers. Le numéro de sourate et le
 * récitateur sont TOUJOURS des paramètres : aucun script ne code 105 en dur,
 * pour que la fabrication d'une nouvelle sourate soit exactement le même geste.
 *
 * Organisation :
 *   data/<sourate>/quran.json        texte arabe Hafs (fetch-quran)
 *   data/<sourate>/translation.json  traduction française (fetch-translation)
 *   data/<sourate>/timings.json      segments du récitateur (fetch-timings)
 *   data/<sourate>/scenes.json       découpage éditorial (écrit à la main)
 *   data/<sourate>/timeline.json     montage fusionné (build-timeline)
 *
 *   assets/fonts/                    commun au projet
 *   assets/audio/<récitateur>/<sourate>.mp3
 *   assets/scenes/<sourate>/s01.png  le .png et le .mp4 d'une scène ne sont
 *   assets/scenes/<sourate>/s01.mp4  jamais séparés : ce sont des jumeaux
 */

import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── Racine ──────────────────────────────────────────────────────────────────

/** Racine du dépôt, déduite de l'emplacement de ce fichier (data/lib/). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Chemin lisible dans les messages d'erreur. */
export function rel(path: string): string {
  return relative(REPO_ROOT, path);
}

// ─── Récitateurs ─────────────────────────────────────────────────────────────

/**
 * Récitateurs connus du projet.
 *
 * `qdcReciterId`  identifiant du récitateur gapless côté api.quran.com
 * `audioUrlSlug`  segment de chemin attendu dans l'URL renvoyée par l'API.
 *                 Sert de garde-fou : si l'API renvoie un jour l'URL d'un autre
 *                 récitateur sous le même identifiant, on s'arrête.
 * `slug`          nom du dossier local, court et stable (assets/audio/<slug>/)
 */
export const RECITERS = {
  alili: {
    slug: 'alili',
    label: 'Aziz Alili',
    qdcReciterId: 44,
    audioUrlSlug: 'aziz_alili',
  },
} as const;

export type ReciterKey = keyof typeof RECITERS;
export type Reciter = (typeof RECITERS)[ReciterKey];

export const DEFAULT_RECITER: ReciterKey = 'alili';

/** Sourate pilote du projet. Utilisée quand aucun argument n'est passé. */
export const DEFAULT_CHAPTER = 105;

// ─── Lecture des arguments ───────────────────────────────────────────────────

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface CliOptions {
  chapter: number;
  reciter: Reciter;
}

/**
 * Formes acceptées, par ordre de priorité :
 *   tsx data/<script>.ts 114
 *   tsx data/<script>.ts --chapter 114 --reciter alili
 *   SURAH=114 RECITER=alili tsx data/<script>.ts
 * Sans rien : sourate 105, récitateur par défaut.
 */
export function parseCli(argv: readonly string[] = process.argv.slice(2)): CliOptions {
  try {
    return parseCliOrThrow(argv);
  } catch (cause) {
    if (!(cause instanceof UsageError)) throw cause;
    console.error(`\n${cause.message}\n`);
    process.exit(1);
  }
}

export const USAGE = [
  'usage : <script> [numéro de sourate] [--chapter N] [--reciter <clé>]',
  `  sourate    1 à 114 (défaut ${DEFAULT_CHAPTER}), ou variable SURAH`,
  `  récitateur ${Object.keys(RECITERS).join(' | ')} (défaut ${DEFAULT_RECITER}), ou variable RECITER`,
].join('\n');

function parseCliOrThrow(argv: readonly string[]): CliOptions {
  let rawChapter: string | undefined;
  let rawReciter: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;

    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    }

    if (arg === '--chapter' || arg === '--reciter') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`Option ${arg} attend une valeur.`);
      }
      if (arg === '--chapter') rawChapter = value;
      else rawReciter = value;
      index += 1;
      continue;
    }

    const inline = /^--(chapter|reciter)=(.+)$/.exec(arg);
    if (inline) {
      if (inline[1] === 'chapter') rawChapter = inline[2];
      else rawReciter = inline[2];
      continue;
    }

    if (arg.startsWith('-')) {
      throw new UsageError(`Option inconnue : ${arg}\n${USAGE}`);
    }

    if (rawChapter === undefined) {
      rawChapter = arg;
      continue;
    }

    throw new UsageError(`Argument surnuméraire : ${arg}`);
  }

  rawChapter ??= process.env.SURAH?.trim() || undefined;
  rawReciter ??= process.env.RECITER?.trim() || undefined;

  return {
    chapter: parseChapter(rawChapter ?? String(DEFAULT_CHAPTER)),
    reciter: parseReciter(rawReciter ?? DEFAULT_RECITER),
  };
}

function parseChapter(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`Numéro de sourate invalide : "${raw}" (entier attendu).`);
  }
  const chapter = Number(raw);
  if (chapter < 1 || chapter > 114) {
    throw new UsageError(`Numéro de sourate hors bornes : ${chapter} (attendu 1 à 114).`);
  }
  return chapter;
}

function parseReciter(raw: string): Reciter {
  const known = Object.prototype.hasOwnProperty.call(RECITERS, raw);
  if (!known) {
    throw new UsageError(
      `Récitateur inconnu : "${raw}"\n` +
        `  connus : ${Object.keys(RECITERS).join(', ')}\n` +
        `  (en ajouter un dans RECITERS, data/lib/paths.ts)`,
    );
  }
  return RECITERS[raw as ReciterKey];
}

// ─── Chemins dérivés ─────────────────────────────────────────────────────────

export function chapterDataDir(chapter: number): string {
  return resolve(REPO_ROOT, 'data', String(chapter));
}

export function quranJsonPath(chapter: number): string {
  return resolve(chapterDataDir(chapter), 'quran.json');
}

export function translationJsonPath(chapter: number): string {
  return resolve(chapterDataDir(chapter), 'translation.json');
}

export function timingsJsonPath(chapter: number): string {
  return resolve(chapterDataDir(chapter), 'timings.json');
}

export function scenesJsonPath(chapter: number): string {
  return resolve(chapterDataDir(chapter), 'scenes.json');
}

export function timelineJsonPath(chapter: number): string {
  return resolve(chapterDataDir(chapter), 'timeline.json');
}

/** Dossier des images et vidéos d'une sourate. Les .png et .mp4 y cohabitent. */
export function sceneAssetsDir(chapter: number): string {
  return resolve(REPO_ROOT, 'assets', 'scenes', String(chapter));
}

export function sceneAssetPath(chapter: number, filename: string): string {
  return resolve(sceneAssetsDir(chapter), filename);
}

/** Récitation gapless : un fichier par sourate, rangé sous le récitateur. */
export function audioPath(chapter: number, reciter: Reciter): string {
  return resolve(REPO_ROOT, 'assets', 'audio', reciter.slug, `${chapter}.mp3`);
}

export const FONTS_DIR = resolve(REPO_ROOT, 'assets', 'fonts');
