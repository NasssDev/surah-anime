/**
 * media.ts — mesures ffprobe partagées.
 *
 * Une durée de média n'est jamais supposée ni déduite d'un nom de fichier :
 * elle est mesurée sur le fichier lui-même. C'est ce qui permet au montage de
 * rester juste même si un clip exporté ne fait pas exactement la durée attendue.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { rel } from './paths.ts';

const run = promisify(execFile);

const MAX_BUFFER = 16 * 1024 * 1024;

export class MediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaError';
  }
}

export function describeExecError(cause: unknown): string {
  if (cause && typeof cause === 'object') {
    const error = cause as { stderr?: string; message?: string };
    const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
    if (stderr) return stderr.split('\n').slice(-6).join('\n');
    if (typeof error.message === 'string') return error.message;
  }
  return String(cause);
}

/** Durée réelle d'un fichier média, en millisecondes, mesurée par ffprobe. */
export async function probeDurationMs(path: string): Promise<number> {
  let stdout: string;
  try {
    ({ stdout } = await run(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        path,
      ],
      { maxBuffer: MAX_BUFFER },
    ));
  } catch (cause) {
    throw new MediaError(
      `ffprobe a échoué sur ${rel(path)}\n` +
        `  ${describeExecError(cause)}\n` +
        `  Installer ffmpeg (qui fournit ffprobe) ou vérifier que le fichier\n` +
        `  n'est pas tronqué.`,
    );
  }

  const seconds = Number(stdout.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new MediaError(
      `Durée illisible pour ${rel(path)} : ffprobe a renvoyé "${stdout.trim()}".\n` +
        `  Le fichier est probablement corrompu ou incomplet.`,
    );
  }

  return Math.round(seconds * 1000);
}
