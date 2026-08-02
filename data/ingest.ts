#!/usr/bin/env tsx
/**
 * ingest.ts — hygiène des assets vidéo déposés dans assets/scenes/.
 *
 * Tout .mp4 entrant dans le pipeline doit être muet. L'audio de la vidéo finale
 * ne vient QUE de la récitation, muxée sans ré-encodage. Un clip généré qui
 * conserve sa piste audio native est un risque de contamination sonore.
 *
 * Pour chaque .mp4 :
 *   - ffprobe cherche un flux audio
 *   - s'il y en a un : ffmpeg -an -c:v copy vers <nom>.clean.mp4, contrôle du
 *     résultat, puis remplacement de l'original
 *   - s'il n'y en a pas : aucune écriture, le fichier est compté comme déjà propre
 *
 * `-c:v copy` recopie le flux vidéo tel quel : aucun ré-encodage, aucune perte.
 * Les .png ne sont jamais touchés.
 *
 * Script DÉTERMINISTE : ffprobe + ffmpeg. Aucun appel LLM.
 *
 * Usage : tsx data/ingest.ts [numéro de sourate]   (défaut : 105)
 * Sortie : 0 si tout s'est bien passé, 1 en cas d'échec sur au moins un fichier.
 */

import { execFile } from 'node:child_process';
import { readdir, rename, stat, unlink, access } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { relative, resolve } from 'node:path';
import { promisify } from 'node:util';

import { REPO_ROOT, parseCli, sceneAssetsDir } from './lib/paths.ts';

const run = promisify(execFile);

// ─── Paramètres ──────────────────────────────────────────────────────────────

const { chapter: CHAPTER } = parseCli();

/** Les assets sont rangés par sourate : un dossier par sourate, .png et .mp4 ensemble. */
const SCENES_DIR = sceneAssetsDir(CHAPTER);

const CLEAN_SUFFIX = '.clean.mp4';
const MAX_BUFFER = 16 * 1024 * 1024;

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class IngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IngestError';
  }
}

function fail(message: string): never {
  throw new IngestError(message);
}

function describeExecError(cause: unknown): string {
  if (cause && typeof cause === 'object') {
    const error = cause as { stderr?: string; message?: string; code?: unknown };
    const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
    if (stderr) return stderr.split('\n').slice(-6).join('\n');
    if (typeof error.message === 'string') return error.message;
  }
  return String(cause);
}

async function requireTool(tool: string): Promise<void> {
  try {
    await run(tool, ['-version'], { maxBuffer: MAX_BUFFER });
  } catch (cause) {
    fail(
      `${tool} introuvable ou non exécutable.\n` +
        `  cause : ${describeExecError(cause)}\n` +
        `  Installer ffmpeg (qui fournit ffmpeg et ffprobe) puis relancer.`,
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

// ─── Parcours ────────────────────────────────────────────────────────────────

async function findMp4Files(directory: string): Promise<string[]> {
  const found: string[] = [];

  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.toLowerCase().endsWith('.mp4')) found.push(path);
    }
  }

  await walk(directory);
  return found;
}

// ─── Analyse et nettoyage ────────────────────────────────────────────────────

/** Renvoie le nombre de flux du type demandé. */
async function countStreams(path: string, kind: 'a' | 'v'): Promise<number> {
  let stdout: string;
  try {
    ({ stdout } = await run(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', kind,
        '-show_entries', 'stream=index',
        '-of', 'csv=p=0',
        path,
      ],
      { maxBuffer: MAX_BUFFER },
    ));
  } catch (cause) {
    fail(
      `ffprobe a échoué sur ${relative(REPO_ROOT, path)}\n` +
        `  ${describeExecError(cause)}`,
    );
  }

  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;
}

/** Retire la piste audio sans ré-encoder la vidéo. Remplace l'original. */
async function stripAudio(path: string): Promise<{ before: number; after: number }> {
  const cleanPath = path.replace(/\.mp4$/i, CLEAN_SUFFIX);

  if (await exists(cleanPath)) {
    fail(
      `Fichier temporaire déjà présent : ${relative(REPO_ROOT, cleanPath)}\n` +
        `  Reste d'une exécution interrompue. L'inspecter puis le supprimer\n` +
        `  manuellement avant de relancer — ce script n'écrase pas un fichier\n` +
        `  dont il n'est pas l'auteur.`,
    );
  }

  const before = (await stat(path)).size;

  try {
    await run(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-i', path,
        '-map', '0:v',
        '-an',
        '-c:v', 'copy',
        cleanPath,
      ],
      { maxBuffer: MAX_BUFFER },
    );
  } catch (cause) {
    if (await exists(cleanPath)) await unlink(cleanPath);
    fail(
      `ffmpeg a échoué sur ${relative(REPO_ROOT, path)}\n` +
        `  ${describeExecError(cause)}\n` +
        `  L'original n'a pas été modifié.`,
    );
  }

  // Contrôle avant remplacement : plus d'audio, et la vidéo est toujours là.
  const remainingAudio = await countStreams(cleanPath, 'a');
  const videoStreams = await countStreams(cleanPath, 'v');

  if (remainingAudio !== 0 || videoStreams === 0) {
    await unlink(cleanPath);
    fail(
      `Résultat invalide pour ${relative(REPO_ROOT, path)} : ` +
        `${remainingAudio} flux audio, ${videoStreams} flux vidéo.\n` +
        `  L'original n'a pas été modifié, le fichier temporaire a été supprimé.`,
    );
  }

  const after = (await stat(cleanPath)).size;
  await rename(cleanPath, path);

  return { before, after };
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<number> {
  if (!(await exists(SCENES_DIR))) {
    fail(
      `Répertoire introuvable : ${SCENES_DIR}\n` +
        `  Créer ce dossier et y déposer les exports (.png et .mp4) de la\n` +
        `  sourate ${CHAPTER} avant de lancer l'ingestion.`,
    );
  }

  await requireTool('ffprobe');
  await requireTool('ffmpeg');

  const all = await findMp4Files(SCENES_DIR);
  const leftovers = all.filter((path) => path.toLowerCase().endsWith(CLEAN_SUFFIX));
  const files = all.filter((path) => !path.toLowerCase().endsWith(CLEAN_SUFFIX));

  for (const path of leftovers) {
    console.warn(
      `[ingest] ignoré (fichier temporaire d'une exécution interrompue) : ` +
        `${relative(REPO_ROOT, path)}`,
    );
  }

  console.log(
    `[ingest] ${SCENES_DIR}\n` +
      `[ingest] ${files.length} fichier(s) .mp4 — les .png ne sont pas touchés`,
  );

  let alreadyClean = 0;
  let modified = 0;
  const failures: string[] = [];
  const cleanNames: string[] = [];

  for (const path of files) {
    const name = relative(SCENES_DIR, path);
    try {
      const audioStreams = await countStreams(path, 'a');

      if (audioStreams === 0) {
        alreadyClean += 1;
        cleanNames.push(name);
        console.log(`[ingest] ${name} — déjà muet, inchangé`);
        continue;
      }

      const { before, after } = await stripAudio(path);
      modified += 1;
      console.log(
        `[ingest] ${name} — ${audioStreams} flux audio retiré(s), ` +
          `vidéo recopiée sans ré-encodage (${before} → ${after} octets)`,
      );
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      failures.push(`${name}\n    ${message.split('\n').join('\n    ')}`);
      console.error(`[ingest] ${name} — ÉCHEC`);
    }
  }

  const line = '─'.repeat(64);
  console.log(
    [
      '',
      line,
      '  RÉSUMÉ DE L\'INGESTION',
      line,
      `  fichiers .mp4 traités  : ${files.length}`,
      `  déjà propres (muets)   : ${alreadyClean}`,
      `  modifiés (audio retiré): ${modified}`,
      `  en échec               : ${failures.length}`,
      line,
    ].join('\n'),
  );

  if (cleanNames.length > 0) {
    console.log(`  déjà muets, laissés tels quels :`);
    for (const name of cleanNames) console.log(`    - ${name}`);
  }

  if (failures.length > 0) {
    console.error(`\n  échecs :`);
    for (const failure of failures) console.error(`    - ${failure}`);
    console.error('');
    return 1;
  }

  console.log('');
  return 0;
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[ingest] ÉCHEC\n${message}\n`);
    process.exit(1);
  });
