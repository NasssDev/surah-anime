#!/usr/bin/env tsx
/**
 * validate-scenes.ts — contrôle du découpage éditorial data/<sourate>/scenes.json.
 *
 * scenes.json est écrit à la main. Ce script ne le génère pas et ne le corrige
 * pas : il le rend vérifiable. Il échoue au PREMIER problème rencontré, avec un
 * message qui dit quoi corriger et où.
 *
 * Ce qui est vérifié :
 *   - les identifiants sont uniques et séquentiels (s01, s02, …)
 *   - chaque scène couvre des versets contigus et croissants
 *   - l'ensemble des scènes couvre la sourate entière, chaque verset une seule
 *     fois : ni trou, ni chevauchement
 *   - chaque .png et chaque .mp4 référencé existe réellement sur le disque
 *   - toute scène de type "veo" possède AUSSI son .png jumeau, de même radical
 *
 * Le nombre de versets de référence n'est jamais codé en dur : il vient de
 * data/<sourate>/quran.json, ou à défaut de data/<sourate>/timings.json.
 *
 * Script DÉTERMINISTE : lecture de fichiers. Aucun appel LLM, aucun réseau.
 *
 * Usage : tsx data/validate-scenes.ts [numéro de sourate]   (défaut : 105)
 * Sortie : 0 si tout est cohérent, 1 sinon.
 *
 * Utilisé aussi comme bibliothèque par build-timeline.ts, qui refuse de
 * construire un montage à partir d'un découpage invalide.
 */

import { access, readFile } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseCli,
  quranJsonPath,
  rel,
  sceneAssetPath,
  sceneAssetsDir,
  scenesJsonPath,
  timingsJsonPath,
} from './lib/paths.ts';

// ─── Types ───────────────────────────────────────────────────────────────────

export type SceneType = 'still' | 'veo';

export interface Scene {
  id: string;
  verses: number[];
  block: string;
  type: SceneType;
  /** Nom du .png. Toujours présent, y compris en type "veo". */
  asset: string;
  /** Nom du .mp4. Présent si et seulement si type vaut "veo". */
  clip: string | null;
  justification: string;
}

export interface ValidatedScenes {
  chapter: number;
  /** Nombre de versets de la sourate, tel qu'établi par la source de référence. */
  verseCount: number;
  /** D'où vient ce nombre — tracé pour que le diagnostic soit possible. */
  verseCountSource: string;
  scenes: Scene[];
}

const SCENE_TYPES: readonly SceneType[] = ['still', 'veo'];

// ─── Erreurs explicites ──────────────────────────────────────────────────────

export class SceneValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SceneValidationError';
  }
}

function fail(message: string): never {
  throw new SceneValidationError(message);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, FS.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFile<T>(path: string, what: string): Promise<T> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(`${what} illisible : ${rel(path)}\n  cause : ${reason}`);
  }

  try {
    return JSON.parse(raw) as T;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(`${what} : JSON invalide dans ${rel(path)}\n  ${reason}`);
  }
}

// ─── Nombre de versets de référence ──────────────────────────────────────────

/**
 * quran.json fait autorité. timings.json sert de repli pour qu'on puisse
 * travailler le découpage avant d'avoir récupéré le texte. Si aucun des deux
 * n'existe, on refuse de valider : sans référence, « couvre toute la sourate »
 * ne veut rien dire.
 */
async function readVerseCount(chapter: number): Promise<{ count: number; source: string }> {
  const candidates = [
    { path: quranJsonPath(chapter), what: 'Texte arabe (quran.json)' },
    { path: timingsJsonPath(chapter), what: 'Segments du récitateur (timings.json)' },
  ];

  for (const candidate of candidates) {
    if (!(await exists(candidate.path))) continue;

    const parsed = await readJsonFile<{ verseCount?: unknown }>(candidate.path, candidate.what);
    if (typeof parsed.verseCount !== 'number' || !Number.isInteger(parsed.verseCount)) {
      fail(`${rel(candidate.path)} : champ "verseCount" absent ou non entier.`);
    }
    if (parsed.verseCount < 1) {
      fail(`${rel(candidate.path)} : "verseCount" vaut ${parsed.verseCount}.`);
    }
    return { count: parsed.verseCount, source: rel(candidate.path) };
  }

  fail(
    `Impossible d'établir le nombre de versets de la sourate ${chapter}.\n` +
      `  Aucun de ces fichiers n'existe :\n` +
      candidates.map((candidate) => `    - ${rel(candidate.path)}`).join('\n') +
      `\n\n` +
      `  Sans référence, « toutes les scènes couvrent la sourate » est invérifiable.\n` +
      `  Produire l'un des deux :\n` +
      `    npm run fetch    -- ${chapter}    (texte arabe + traduction)\n` +
      `    npm run timings  -- ${chapter}    (segments du récitateur)`,
  );
}

// ─── Lecture et contrôle de forme ────────────────────────────────────────────

function requireNonEmptyString(value: unknown, where: string, field: string): string {
  if (typeof value !== 'string') {
    fail(`${where} : champ "${field}" absent ou non textuel.`);
  }
  if (value.trim().length === 0) {
    fail(
      `${where} : champ "${field}" vide.\n` +
        `  Le gabarit est livré avec des champs vides : ils doivent être remplis\n` +
        `  avant que le découpage soit exploitable.`,
    );
  }
  return value;
}

function parseScene(raw: unknown, index: number, path: string): Scene {
  const where = `${rel(path)}, scène ${index + 1}`;

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(`${where} : objet attendu.`);
  }

  const scene = raw as Record<string, unknown>;

  const id = requireNonEmptyString(scene['id'], where, 'id');
  const block = requireNonEmptyString(scene['block'], where, 'block');
  const justification = requireNonEmptyString(scene['justification'], where, 'justification');
  const asset = requireNonEmptyString(scene['asset'], where, 'asset');

  const rawType = scene['type'];
  if (typeof rawType !== 'string' || !SCENE_TYPES.includes(rawType as SceneType)) {
    fail(
      `${where} (${id}) : champ "type" invalide (reçu ${JSON.stringify(rawType)}).\n` +
        `  valeurs acceptées : ${SCENE_TYPES.map((type) => `"${type}"`).join(', ')}`,
    );
  }
  const type = rawType as SceneType;

  const rawVerses = scene['verses'];
  if (!Array.isArray(rawVerses) || rawVerses.length === 0) {
    fail(`${where} (${id}) : champ "verses" absent ou tableau vide.`);
  }
  const verses = rawVerses.map((verse, position) => {
    if (typeof verse !== 'number' || !Number.isInteger(verse) || verse < 1) {
      fail(
        `${where} (${id}) : "verses[${position}]" doit être un entier ≥ 1 ` +
          `(reçu ${JSON.stringify(verse)}).`,
      );
    }
    return verse;
  });

  // Un groupe thématique doit rester d'un seul tenant : les bornes de la scène
  // dans le montage sont « début du premier verset → fin du dernier ». Des
  // versets non contigus produiraient un intervalle qui recouvre des versets
  // appartenant à une autre scène.
  for (let position = 1; position < verses.length; position += 1) {
    const previous = verses[position - 1] as number;
    const current = verses[position] as number;
    if (current !== previous + 1) {
      fail(
        `${where} (${id}) : versets non contigus [${verses.join(', ')}].\n` +
          `  Une scène couvre un intervalle d'un seul tenant. Pour regrouper des\n` +
          `  versets éloignés, créer plusieurs scènes.`,
      );
    }
  }

  let clip: string | null = null;
  const rawClip = scene['clip'];

  if (type === 'veo') {
    clip = requireNonEmptyString(rawClip, `${where} (${id})`, 'clip');
  } else if (rawClip !== undefined && rawClip !== null) {
    fail(
      `${where} (${id}) : champ "clip" présent alors que type vaut "still".\n` +
        `  Un clip implique type "veo". Corriger l'un ou l'autre.`,
    );
  }

  if (extname(asset).toLowerCase() !== '.png') {
    fail(`${where} (${id}) : "asset" doit être un .png (reçu "${asset}").`);
  }
  if (clip !== null && extname(clip).toLowerCase() !== '.mp4') {
    fail(`${where} (${id}) : "clip" doit être un .mp4 (reçu "${clip}").`);
  }

  // Le .png et le .mp4 d'une scène sont des jumeaux : même radical, deux
  // extensions. C'est ce qui permet de retomber sur l'image quand le clip
  // s'arrête avant la fin de la scène.
  if (clip !== null) {
    const assetStem = basename(asset, extname(asset));
    const clipStem = basename(clip, extname(clip));
    if (assetStem !== clipStem) {
      fail(
        `${where} (${id}) : le clip et l'image ne sont pas jumeaux.\n` +
          `  image : ${asset}\n` +
          `  clip  : ${clip}\n` +
          `  Attendu le même radical de part et d'autre (ex. ${clipStem}.png / ${clipStem}.mp4).`,
      );
    }
  }

  return { id, verses, block, type, asset, clip, justification };
}

// ─── Validation ──────────────────────────────────────────────────────────────

/**
 * Valide le découpage d'une sourate. Lève SceneValidationError au premier
 * problème. Renvoie le découpage normalisé si tout est cohérent.
 */
export async function validateScenes(chapter: number): Promise<ValidatedScenes> {
  const path = scenesJsonPath(chapter);

  if (!(await exists(path))) {
    const template = chapter === 105 ? 'data/<autre sourate>/scenes.json' : 'data/105/scenes.json';
    fail(
      `Découpage introuvable : ${rel(path)}\n` +
        `  Ce fichier est éditorial : il s'écrit à la main, aucun script ne le génère.\n` +
        `  Reprendre ${template} comme modèle.`,
    );
  }

  const document = await readJsonFile<{ chapter?: unknown; scenes?: unknown }>(
    path,
    'Découpage (scenes.json)',
  );

  if (document.chapter !== chapter) {
    fail(
      `${rel(path)} : champ "chapter" vaut ${JSON.stringify(document.chapter)}, ` +
        `attendu ${chapter}.\n` +
        `  Un découpage rangé sous data/${chapter}/ décrit la sourate ${chapter}.`,
    );
  }

  if (!Array.isArray(document.scenes) || document.scenes.length === 0) {
    fail(`${rel(path)} : champ "scenes" absent ou tableau vide.`);
  }

  const scenes = document.scenes.map((raw, index) => parseScene(raw, index, path));

  // ─── Identifiants uniques et séquentiels ───────────────────────────────────

  const seen = new Set<string>();
  scenes.forEach((scene, index) => {
    if (seen.has(scene.id)) {
      fail(`${rel(path)} : identifiant "${scene.id}" utilisé plus d'une fois.`);
    }
    seen.add(scene.id);

    const expected = `s${String(index + 1).padStart(2, '0')}`;
    if (scene.id !== expected) {
      fail(
        `${rel(path)} : identifiants non séquentiels.\n` +
          `  position ${index + 1} : attendu "${expected}", reçu "${scene.id}"\n` +
          `  Les scènes sont numérotées dans l'ordre du montage, sans trou.`,
      );
    }
  });

  // ─── Couverture de la sourate ──────────────────────────────────────────────

  const { count: verseCount, source: verseCountSource } = await readVerseCount(chapter);

  let expectedNext = 1;
  for (const scene of scenes) {
    const first = scene.verses[0] as number;
    const last = scene.verses[scene.verses.length - 1] as number;

    if (first !== expectedNext) {
      if (first > expectedNext) {
        const missing =
          first - expectedNext === 1
            ? `le verset ${expectedNext}`
            : `les versets ${expectedNext} à ${first - 1}`;
        fail(
          `${rel(path)} : trou dans la couverture avant la scène ${scene.id}.\n` +
            `  ${missing} n'est couvert par aucune scène.`,
        );
      }
      fail(
        `${rel(path)} : chevauchement à la scène ${scene.id}.\n` +
          `  elle commence au verset ${first}, déjà couvert par une scène précédente\n` +
          `  (prochain verset attendu : ${expectedNext}).`,
      );
    }

    if (last > verseCount) {
      fail(
        `${rel(path)} : la scène ${scene.id} couvre le verset ${last}, ` +
          `au-delà de la sourate.\n` +
          `  la sourate ${chapter} compte ${verseCount} versets (source : ${verseCountSource})`,
      );
    }

    expectedNext = last + 1;
  }

  if (expectedNext !== verseCount + 1) {
    const missing =
      verseCount - expectedNext === 0
        ? `le verset ${expectedNext}`
        : `les versets ${expectedNext} à ${verseCount}`;
    fail(
      `${rel(path)} : couverture incomplète.\n` +
        `  ${missing} n'est couvert par aucune scène.\n` +
        `  la sourate ${chapter} compte ${verseCount} versets (source : ${verseCountSource})`,
    );
  }

  // ─── Présence des fichiers sur le disque ───────────────────────────────────

  for (const scene of scenes) {
    const assetPath = sceneAssetPath(chapter, scene.asset);
    if (!(await exists(assetPath))) {
      const reason =
        scene.type === 'veo'
          ? `  Une scène "veo" doit posséder son .png jumeau : il prolonge le clip\n` +
            `  quand celui-ci s'arrête avant la fin de la scène.\n`
          : '';
      fail(
        `Scène ${scene.id} : image introuvable.\n` +
          `  attendu : ${rel(assetPath)}\n` +
          reason +
          `  Déposer les exports dans ${rel(sceneAssetsDir(chapter))}/`,
      );
    }

    if (scene.clip !== null) {
      const clipPath = sceneAssetPath(chapter, scene.clip);
      if (!(await exists(clipPath))) {
        fail(
          `Scène ${scene.id} : clip introuvable.\n` +
            `  attendu : ${rel(clipPath)}\n` +
            `  Déposer les exports dans ${rel(sceneAssetsDir(chapter))}/`,
        );
      }
    }
  }

  return { chapter, verseCount, verseCountSource, scenes };
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const { chapter } = parseCli();
  const validated = await validateScenes(chapter);

  const stills = validated.scenes.filter((scene) => scene.type === 'still').length;
  const veos = validated.scenes.length - stills;
  const blocks = new Set(validated.scenes.map((scene) => scene.block));

  console.log(
    `[validate-scenes] ✔ sourate ${chapter} — découpage cohérent\n` +
      `                  ${validated.scenes.length} scène(s) : ${stills} still, ${veos} veo\n` +
      `                  ${blocks.size} bloc(s) thématique(s)\n` +
      `                  ${validated.verseCount} versets couverts sans trou ni chevauchement\n` +
      `                  (référence : ${validated.verseCountSource})`,
  );
}

// Exécuté directement en ligne de commande, pas quand build-timeline l'importe.
const invokedDirectly =
  process.argv[1] !== undefined &&
  process.argv[1] === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[validate-scenes] ✘ ÉCHEC\n${message}\n`);
    process.exit(1);
  });
}
