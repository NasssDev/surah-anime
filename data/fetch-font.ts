#!/usr/bin/env tsx
/**
 * fetch-font.ts — police UthmanicHafs1Ver18.woff2, verrouillée par hash.
 *
 * Source : CDN Quran Foundation
 *   https://verses.quran.foundation/fonts/quran/hafs/uthmanic_hafs/UthmanicHafs1Ver18.woff2
 *
 * Quran Foundation recommande de charger la police depuis le CDN à l'exécution,
 * parce qu'elle est corrigée périodiquement. Remotion rend en Chromium headless :
 * si la police n'est pas là avant la première image, le rendu retombe
 * silencieusement sur une police système et devient faux sans prévenir.
 * D'où le compromis du projet : téléchargement au fetch, verrouillage par hash,
 * et alerte — jamais un remplacement automatique — quand le CDN change.
 *
 * Comportement :
 *   - pas de manifest        → télécharge, écrit la police et le manifest
 *   - manifest + hash égal   → ne touche à rien, sort en succès (code 0)
 *   - manifest + hash différent
 *                            → AVERTIT, écrit la nouvelle version à côté en
 *                              «.new», ne remplace NI la police NI le manifest,
 *                              sort en code 2 (décision humaine requise)
 *   - police locale altérée  → ERREUR (code 1)
 *
 * Script DÉTERMINISTE : fetch + hash + écriture. Aucun appel LLM.
 *
 * Usage : tsx data/fetch-font.ts
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── Paramètres ──────────────────────────────────────────────────────────────

const FONT_FILENAME = 'UthmanicHafs1Ver18.woff2';
const FONT_URL =
  'https://verses.quran.foundation/fonts/quran/hafs/uthmanic_hafs/' + FONT_FILENAME;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FONT_DIR = resolve(REPO_ROOT, 'assets', 'fonts');
const FONT_PATH = resolve(FONT_DIR, FONT_FILENAME);
const INCOMING_PATH = resolve(FONT_DIR, `${FONT_FILENAME}.new`);
const MANIFEST_PATH = resolve(FONT_DIR, 'font-manifest.json');

const REQUEST_TIMEOUT_MS = 60_000;

/** Signature d'un fichier WOFF2 : "wOF2". */
const WOFF2_SIGNATURE = 'wOF2';

/** Code de sortie réservé au cas «nouvelle version publiée sur le CDN». */
const EXIT_NEW_VERSION = 2;

// ─── Manifest ────────────────────────────────────────────────────────────────

interface FontManifest {
  file: string;
  url: string;
  algorithm: 'sha256';
  sha256: string;
  bytes: number;
  downloadedAt: string;
}

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class FetchFontError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchFontError';
  }
}

function fail(message: string): never {
  throw new FetchFontError(message);
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, FS.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** Téléchargement avec timeout et message d'erreur explicite. */
async function downloadFont(): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(FONT_URL, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(
      `Téléchargement de la police : échec réseau sur ${FONT_URL}\n` +
        `  cause : ${reason}\n` +
        `  (timeout ${REQUEST_TIMEOUT_MS} ms)`,
    );
  }

  if (!response.ok) {
    fail(
      `Téléchargement de la police : HTTP ${response.status} ${response.statusText}\n` +
        `  URL : ${FONT_URL}`,
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());

  if (bytes.length === 0) {
    fail(`Téléchargement de la police : fichier vide reçu depuis ${FONT_URL}`);
  }

  // Un CDN qui répond 200 avec une page d'erreur HTML est un piège classique.
  const signature = bytes.subarray(0, 4).toString('latin1');
  if (signature !== WOFF2_SIGNATURE) {
    fail(
      `Téléchargement de la police : le fichier reçu n'est pas un WOFF2.\n` +
        `  signature attendue : "${WOFF2_SIGNATURE}"\n` +
        `  signature reçue    : "${signature}" (${bytes.length} octets)\n` +
        `  URL : ${FONT_URL}`,
    );
  }

  return bytes;
}

async function readManifest(): Promise<FontManifest | null> {
  if (!(await exists(MANIFEST_PATH))) return null;

  const raw = await readFile(MANIFEST_PATH, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(`Manifest illisible (${MANIFEST_PATH}) : JSON invalide — ${reason}`);
  }

  const manifest = parsed as Partial<FontManifest>;
  if (typeof manifest.sha256 !== 'string' || manifest.sha256.length !== 64) {
    fail(
      `Manifest invalide (${MANIFEST_PATH}) : champ "sha256" absent ou malformé.`,
    );
  }

  return manifest as FontManifest;
}

async function writeManifest(bytes: Buffer): Promise<FontManifest> {
  const manifest: FontManifest = {
    file: FONT_FILENAME,
    url: FONT_URL,
    algorithm: 'sha256',
    sha256: sha256(bytes),
    bytes: bytes.length,
    downloadedAt: new Date().toISOString(),
  };
  await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

function warnNewVersion(manifest: FontManifest, remote: Buffer): void {
  const line = '─'.repeat(74);
  console.warn(
    [
      '',
      line,
      '  NOUVELLE VERSION DE LA POLICE PUBLIÉE SUR LE CDN',
      line,
      `  fichier local  : ${FONT_PATH}`,
      `  hash verrouillé: ${manifest.sha256}  (${manifest.bytes} octets)`,
      `  hash distant   : ${sha256(remote)}  (${remote.length} octets)`,
      `  verrouillé le  : ${manifest.downloadedAt}`,
      '',
      '  La police locale N\'A PAS été remplacée et le manifest est inchangé.',
      `  La version distante a été écrite à côté, pour inspection :`,
      `    ${INCOMING_PATH}`,
      '',
      '  Un changement de police déplace les diacritiques et peut casser des',
      '  mises en page déjà validées. La bascule est une décision humaine :',
      `    1. inspecter ${FONT_FILENAME}.new`,
      `    2. si adopté : remplacer ${FONT_FILENAME} par le .new, supprimer`,
      `       ${MANIFEST_PATH}, relancer ce script pour reverrouiller le hash`,
      '    3. re-valider visuellement un rendu avant de publier',
      line,
      '',
    ].join('\n'),
  );
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<number> {
  await mkdir(FONT_DIR, { recursive: true });

  const manifest = await readManifest();
  const fontPresent = await exists(FONT_PATH);

  // Cas 1 — premier passage : rien de verrouillé.
  if (!manifest) {
    if (fontPresent) {
      fail(
        `Police présente (${FONT_PATH}) mais aucun manifest (${MANIFEST_PATH}).\n` +
          `  Origine du fichier inconnue : le projet exige une police verrouillée\n` +
          `  par hash depuis le CDN. Supprimer le fichier puis relancer, ou fournir\n` +
          `  le manifest correspondant.`,
      );
    }

    console.log(`[fetch-font] téléchargement depuis ${FONT_URL}`);
    const bytes = await downloadFont();
    await writeFile(FONT_PATH, bytes);
    const written = await writeManifest(bytes);

    console.log(
      `[fetch-font] police écrite   : ${FONT_PATH} (${written.bytes} octets)\n` +
        `[fetch-font] hash verrouillé : sha256 ${written.sha256}\n` +
        `[fetch-font] manifest        : ${MANIFEST_PATH}`,
    );
    return 0;
  }

  // Cas 2 — manifest présent : la police locale doit correspondre au verrou.
  if (fontPresent) {
    const localHash = sha256(await readFile(FONT_PATH));
    if (localHash !== manifest.sha256) {
      fail(
        `Police locale altérée : le hash ne correspond pas au manifest.\n` +
          `  fichier  : ${FONT_PATH}\n` +
          `  attendu  : ${manifest.sha256}\n` +
          `  calculé  : ${localHash}\n` +
          `  Le rendu serait typographiquement non reproductible. Restaurer le\n` +
          `  fichier depuis le dépôt, ou supprimer police + manifest et relancer.`,
      );
    }
  }

  console.log(`[fetch-font] vérification du CDN : ${FONT_URL}`);
  const remote = await downloadFont();
  const remoteHash = sha256(remote);

  // Cas 3 — le CDN a publié une nouvelle version : on avertit, on ne remplace pas.
  if (remoteHash !== manifest.sha256) {
    await writeFile(INCOMING_PATH, remote);
    warnNewVersion(manifest, remote);
    return EXIT_NEW_VERSION;
  }

  // Cas 4 — hash identique, police manquante localement : restauration sûre.
  if (!fontPresent) {
    await writeFile(FONT_PATH, remote);
    console.log(
      `[fetch-font] police manquante restaurée depuis le CDN : ${FONT_PATH}\n` +
        `[fetch-font] hash conforme au manifest : sha256 ${remoteHash}`,
    );
    return 0;
  }

  // Cas 5 — tout est conforme.
  console.log(
    `[fetch-font] à jour — sha256 ${remoteHash} (${remote.length} octets)\n` +
      `[fetch-font] aucune modification`,
  );
  return 0;
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[fetch-font] ÉCHEC\n${message}\n`);
    process.exit(1);
  });
