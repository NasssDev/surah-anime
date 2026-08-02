#!/usr/bin/env tsx
/**
 * build-timeline.ts — fusion du découpage éditorial et des segments audio.
 *
 * Produit data/<sourate>/timeline.json, SOURCE DE VÉRITÉ UNIQUE DU MONTAGE :
 * après ce script, plus rien n'a besoin de relire scenes.json ni timings.json
 * pour savoir quoi afficher, quand, et pendant combien de temps.
 *
 * Entrées :
 *   data/<sourate>/scenes.json   découpage éditorial (écrit à la main)
 *   data/<sourate>/timings.json  bornes des versets (fetch-timings)
 *   assets/scenes/<sourate>/     images et clips, mesurés par ffprobe
 *
 * Le script REFUSE de tourner si le découpage ne passe pas la validation : un
 * montage construit sur un découpage troué serait faux sans le dire.
 *
 * ─── Règle du plan hybride ───────────────────────────────────────────────────
 *
 * Les clips générés durent environ 8 secondes, une scène peut durer plus
 * longtemps. Une scène "veo" est donc découpée en sous-segments explicites :
 *
 *   clip plus COURT que la scène → deux sous-segments
 *       [clip du début de la scène jusqu'à la fin du clip]
 *       [.png jumeau pour la durée restante]
 *
 *   clip plus LONG que la scène → un seul sous-segment
 *       [clip tronqué à la durée de la scène]
 *
 * Les deux sous-segments sont calculés et stockés : le rendu n'a aucune
 * arithmétique à refaire, donc aucune occasion de se tromper.
 *
 * Script DÉTERMINISTE : lecture + ffprobe + écriture. Aucun appel LLM.
 *
 * Usage : tsx data/build-timeline.ts [numéro de sourate]   (défaut : 105)
 * Sortie : 0 si le montage est construit, 1 sinon.
 */

import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { dirname } from 'node:path';

import { MediaError, probeDurationMs } from './lib/media.ts';
import {
  parseCli,
  rel,
  sceneAssetPath,
  sceneAssetsDir,
  timelineJsonPath,
  timingsJsonPath,
} from './lib/paths.ts';
import { SceneValidationError, validateScenes, type Scene } from './validate-scenes.ts';

// ─── Types ───────────────────────────────────────────────────────────────────

interface VerseTiming {
  verseNumber: number;
  verseKey: string;
  startMs: number;
  endMs: number;
  durationMs: number;
}

interface TimingsDocument {
  chapter?: number;
  verseCount?: number;
  reciter?: unknown;
  audio?: Record<string, unknown>;
  verses?: VerseTiming[];
}

/** Segments relus et contrôlés : les champs dont le montage dépend sont sûrs. */
interface Timings {
  chapter: number;
  verseCount: number;
  reciter: unknown;
  audio: Record<string, unknown>;
  audioDurationMs: number;
  verses: VerseTiming[];
}

/** Sous-segment d'une scène : ce qui est réellement à l'écran sur un intervalle. */
interface TimelinePart {
  kind: 'clip' | 'still';
  /** Nom de fichier, relatif à assets/scenes/<sourate>/. */
  source: string;
  /** Bornes dans le montage final, en ms depuis le début du MP3. */
  startMs: number;
  endMs: number;
  durationMs: number;
  /** Pour un clip : portion du fichier source jouée, en ms depuis son début. */
  sourceInMs?: number;
  sourceOutMs?: number;
}

interface TimelineScene {
  id: string;
  block: string;
  type: 'still' | 'veo';
  verses: number[];
  startMs: number;
  endMs: number;
  durationMs: number;
  asset: string;
  clip: string | null;
  /** Durée réelle du clip mesurée par ffprobe. `null` pour une scène "still". */
  clipDurationMs: number | null;
  /** Combien de clip a été laissé de côté parce que la scène était plus courte. */
  clipTrimmedMs: number;
  /** Combien de temps le .png prolonge le clip. 0 si le clip couvre la scène. */
  stillFillMs: number;
  parts: TimelinePart[];
  justification: string;
}

// ─── Erreurs explicites ──────────────────────────────────────────────────────

class BuildTimelineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BuildTimelineError';
  }
}

function fail(message: string): never {
  throw new BuildTimelineError(message);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, FS.R_OK);
    return true;
  } catch {
    return false;
  }
}

// ─── Lecture des segments ────────────────────────────────────────────────────

async function readTimings(chapter: number): Promise<Timings> {
  const path = timingsJsonPath(chapter);

  if (!(await exists(path))) {
    fail(
      `Segments introuvables : ${rel(path)}\n` +
        `  Les produire d'abord :\n` +
        `    npm run timings -- ${chapter}`,
    );
  }

  let document: TimingsDocument;
  try {
    document = JSON.parse(await readFile(path, 'utf8')) as TimingsDocument;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    fail(`${rel(path)} illisible ou JSON invalide :\n  ${reason}`);
  }

  if (document.chapter !== chapter) {
    fail(
      `${rel(path)} : champ "chapter" vaut ${String(document.chapter)}, attendu ${chapter}.`,
    );
  }
  if (typeof document.verseCount !== 'number') {
    fail(`${rel(path)} : champ "verseCount" absent ou non numérique.`);
  }
  if (!Array.isArray(document.verses) || document.verses.length === 0) {
    fail(`${rel(path)} : champ "verses" absent ou vide.`);
  }

  const audio = document.audio;
  if (audio === undefined || audio === null) {
    fail(`${rel(path)} : bloc "audio" absent.`);
  }
  const audioDurationMs = audio['durationMs'];
  if (typeof audioDurationMs !== 'number' || audioDurationMs <= 0) {
    fail(
      `${rel(path)} : champ "audio.durationMs" absent ou invalide.\n` +
        `  C'est la durée mesurée par ffprobe : sans elle, la fin du montage\n` +
        `  ne peut pas être située. Relancer : npm run timings -- ${chapter}`,
    );
  }

  return {
    chapter,
    verseCount: document.verseCount,
    reciter: document.reciter,
    audio,
    audioDurationMs,
    verses: document.verses,
  };
}

/** Index verset → bornes, avec erreur explicite si un verset manque. */
function indexTimings(timings: VerseTiming[], chapter: number): Map<number, VerseTiming> {
  const index = new Map<number, VerseTiming>();
  for (const timing of timings) {
    if (typeof timing.verseNumber !== 'number') {
      fail(`${rel(timingsJsonPath(chapter))} : un segment est sans "verseNumber".`);
    }
    if (typeof timing.startMs !== 'number' || typeof timing.endMs !== 'number') {
      fail(
        `${rel(timingsJsonPath(chapter))} : segment du verset ${timing.verseNumber} ` +
          `sans bornes "startMs" / "endMs".`,
      );
    }
    index.set(timing.verseNumber, timing);
  }
  return index;
}

// ─── Construction d'une scène ────────────────────────────────────────────────

async function buildScene(
  scene: Scene,
  chapter: number,
  timings: Map<number, VerseTiming>,
): Promise<TimelineScene> {
  const firstVerse = scene.verses[0] as number;
  const lastVerse = scene.verses[scene.verses.length - 1] as number;

  const first = timings.get(firstVerse);
  const last = timings.get(lastVerse);

  if (first === undefined || last === undefined) {
    const missing = first === undefined ? firstVerse : lastVerse;
    fail(
      `Scène ${scene.id} : aucun segment audio pour le verset ${missing}.\n` +
        `  ${rel(timingsJsonPath(chapter))} ne couvre pas ce verset.\n` +
        `  Relancer : npm run timings -- ${chapter}`,
    );
  }

  const startMs = first.startMs;
  const endMs = last.endMs;
  const durationMs = endMs - startMs;

  if (durationMs <= 0) {
    fail(
      `Scène ${scene.id} : durée nulle ou négative (${durationMs} ms).\n` +
        `  bornes : ${startMs} → ${endMs} ms (versets ${firstVerse}–${lastVerse})`,
    );
  }

  // ─── Scène sur image fixe ──────────────────────────────────────────────────

  if (scene.type === 'still') {
    return {
      id: scene.id,
      block: scene.block,
      type: 'still',
      verses: scene.verses,
      startMs,
      endMs,
      durationMs,
      asset: scene.asset,
      clip: null,
      clipDurationMs: null,
      clipTrimmedMs: 0,
      stillFillMs: durationMs,
      parts: [
        {
          kind: 'still',
          source: scene.asset,
          startMs,
          endMs,
          durationMs,
        },
      ],
      justification: scene.justification,
    };
  }

  // ─── Scène sur clip — plan hybride ─────────────────────────────────────────

  // La validation a déjà garanti que clip est non nul et que le fichier existe.
  const clipName = scene.clip as string;
  const clipPath = sceneAssetPath(chapter, clipName);

  let clipDurationMs: number;
  try {
    clipDurationMs = await probeDurationMs(clipPath);
  } catch (cause) {
    if (cause instanceof MediaError) fail(`Scène ${scene.id} : ${cause.message}`);
    throw cause;
  }

  // Clip au moins aussi long que la scène : un seul sous-segment, tronqué.
  if (clipDurationMs >= durationMs) {
    return {
      id: scene.id,
      block: scene.block,
      type: 'veo',
      verses: scene.verses,
      startMs,
      endMs,
      durationMs,
      asset: scene.asset,
      clip: clipName,
      clipDurationMs,
      clipTrimmedMs: clipDurationMs - durationMs,
      stillFillMs: 0,
      parts: [
        {
          kind: 'clip',
          source: clipName,
          startMs,
          endMs,
          durationMs,
          sourceInMs: 0,
          sourceOutMs: durationMs,
        },
      ],
      justification: scene.justification,
    };
  }

  // Clip plus court que la scène : le clip, puis son .png jumeau prend le relais.
  const handoverMs = startMs + clipDurationMs;
  const stillFillMs = durationMs - clipDurationMs;

  return {
    id: scene.id,
    block: scene.block,
    type: 'veo',
    verses: scene.verses,
    startMs,
    endMs,
    durationMs,
    asset: scene.asset,
    clip: clipName,
    clipDurationMs,
    clipTrimmedMs: 0,
    stillFillMs,
    parts: [
      {
        kind: 'clip',
        source: clipName,
        startMs,
        endMs: handoverMs,
        durationMs: clipDurationMs,
        sourceInMs: 0,
        sourceOutMs: clipDurationMs,
      },
      {
        kind: 'still',
        source: scene.asset,
        startMs: handoverMs,
        endMs,
        durationMs: stillFillMs,
      },
    ],
    justification: scene.justification,
  };
}

// ─── Point d'entrée ──────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const { chapter } = parseCli();

  // Garde-fou : pas de montage sur un découpage invalide.
  let validated;
  try {
    validated = await validateScenes(chapter);
  } catch (cause) {
    if (cause instanceof SceneValidationError) {
      fail(
        `Le découpage de la sourate ${chapter} n'est pas valide, ` +
          `le montage n'est pas construit.\n\n` +
          cause.message
            .split('\n')
            .map((line) => `  ${line}`)
            .join('\n') +
          `\n\n  Corriger puis relancer :  npm run scenes -- ${chapter}`,
      );
    }
    throw cause;
  }

  console.log(
    `[build-timeline] sourate ${chapter} — découpage validé ` +
      `(${validated.scenes.length} scènes, ${validated.verseCount} versets)`,
  );

  const timings = await readTimings(chapter);

  if (timings.verseCount !== validated.verseCount) {
    fail(
      `Nombre de versets incohérent pour la sourate ${chapter} :\n` +
        `  ${rel(timingsJsonPath(chapter))} : ${timings.verseCount}\n` +
        `  référence du découpage           : ${validated.verseCount} ` +
        `(${validated.verseCountSource})`,
    );
  }

  const timingIndex = indexTimings(timings.verses, chapter);

  const scenes: TimelineScene[] = [];
  for (const scene of validated.scenes) {
    scenes.push(await buildScene(scene, chapter, timingIndex));
  }

  // Les scènes doivent s'enchaîner sans trou ni recouvrement dans le temps.
  // La couverture par verset est déjà validée ; ce contrôle porte sur les ms.
  for (let index = 1; index < scenes.length; index += 1) {
    const previous = scenes[index - 1] as TimelineScene;
    const current = scenes[index] as TimelineScene;
    if (current.startMs < previous.endMs) {
      fail(
        `Chevauchement temporel entre ${previous.id} et ${current.id} :\n` +
          `  ${previous.id} finit à ${previous.endMs} ms, ` +
          `${current.id} commence à ${current.startMs} ms.`,
      );
    }
  }

  const firstScene = scenes[0] as TimelineScene;
  const lastScene = scenes[scenes.length - 1] as TimelineScene;

  const output = {
    chapter,
    verseCount: validated.verseCount,
    reciter: timings.reciter,
    audio: timings.audio,
    assetsDir: rel(sceneAssetsDir(chapter)),
    /**
     * Intervalles du MP3 que le découpage ne couvre pas, exposés pour être
     * traités sciemment plutôt que découverts au rendu.
     *   leadIn : avant le verset 1 — la Basmala, sur une récitation gapless
     *   tail   : après le dernier verset — silence de fin
     */
    uncovered: {
      leadIn: { startMs: 0, endMs: firstScene.startMs, durationMs: firstScene.startMs },
      tail: {
        startMs: lastScene.endMs,
        endMs: timings.audioDurationMs,
        durationMs: timings.audioDurationMs - lastScene.endMs,
      },
    },
    coverage: {
      startMs: firstScene.startMs,
      endMs: lastScene.endMs,
      durationMs: lastScene.endMs - firstScene.startMs,
    },
    builtAt: new Date().toISOString(),
    scenes,
  };

  const outputPath = timelineJsonPath(chapter);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

  const hybrid = scenes.filter((scene) => scene.stillFillMs > 0 && scene.type === 'veo');
  const trimmed = scenes.filter((scene) => scene.clipTrimmedMs > 0);

  console.log(
    `[build-timeline] écrit ${rel(outputPath)}\n` +
      `                 ${scenes.length} scène(s), ` +
      `${output.coverage.durationMs} ms couverts ` +
      `(${output.coverage.startMs} → ${output.coverage.endMs} ms)\n` +
      `                 amorce non couverte : ${output.uncovered.leadIn.durationMs} ms ` +
      `(Basmala) — fin : ${output.uncovered.tail.durationMs} ms`,
  );

  for (const scene of hybrid) {
    console.log(
      `[build-timeline] ${scene.id} : clip ${scene.clipDurationMs} ms puis ` +
        `${scene.asset} pendant ${scene.stillFillMs} ms ` +
        `(scène ${scene.durationMs} ms)`,
    );
  }
  for (const scene of trimmed) {
    console.log(
      `[build-timeline] ${scene.id} : clip tronqué de ${scene.clipTrimmedMs} ms ` +
        `(clip ${scene.clipDurationMs} ms, scène ${scene.durationMs} ms)`,
    );
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[build-timeline] ✘ ÉCHEC\n${message}\n`);
  process.exit(1);
});
