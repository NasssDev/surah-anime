/**
 * timeline.ts — chargement des données du montage.
 *
 * Rien n'est codé en dur ici : durées, bornes, noms de fichiers viennent de
 * data/<sourate>/timeline.json, produit par `npm run timeline` à la racine.
 *
 * Trois fichiers sont lus, chacun avec un rôle distinct :
 *   timeline.json     ce qui est à l'écran, quand, et pendant combien de temps
 *   quran.json        texte arabe (champ textQpcHafs, encodage KFGQPC)
 *   translation.json  traduction française, verbatim
 *
 * Le texte n'est JAMAIS écrit ici. Il est lu, jamais construit ni corrigé.
 */

import { staticFile } from 'remotion';

// ─── Types du montage ────────────────────────────────────────────────────────

export interface TimelinePart {
  kind: 'clip' | 'still';
  source: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  sourceInMs?: number;
  sourceOutMs?: number;
}

export interface TimelineScene {
  id: string;
  block: string;
  type: 'still' | 'veo';
  verses: number[];
  startMs: number;
  endMs: number;
  durationMs: number;
  asset: string;
  clip: string | null;
  parts: TimelinePart[];
}

export interface Timeline {
  chapter: number;
  verseCount: number;
  audio: { path: string; durationMs: number; leadInMs: number; tailMs: number };
  assetsDir: string;
  uncovered: {
    leadIn: { startMs: number; endMs: number; durationMs: number };
    tail: { startMs: number; endMs: number; durationMs: number };
  };
  scenes: TimelineScene[];
}

/** Un verset prêt à afficher : texte arabe, traduction, bornes temporelles. */
export interface VerseView {
  verseNumber: number;
  arabic: string;
  /** Traduction destinée à l'écran : appels de note retirés. */
  french: string;
  /** Note de bas de page, verbatim. Destinée à la description YouTube, jamais à l'écran. */
  footnotes: string;
  startMs: number;
  endMs: number;
}

export interface SurahData {
  timeline: Timeline;
  verses: VerseView[];
  audioSrc: string;
  fontSrc: string;
}

// ─── Chargement ──────────────────────────────────────────────────────────────

async function loadJson<T>(path: string, what: string): Promise<T> {
  const response = await fetch(staticFile(path));
  if (!response.ok) {
    throw new Error(
      `${what} introuvable : ${path} (HTTP ${response.status}).\n` +
        `Lancer les scripts du pipeline à la racine avant d'ouvrir le studio.`,
    );
  }
  return (await response.json()) as T;
}

interface QuranFile {
  verses: { verseNumber: number; textQpcHafs: string }[];
}

interface TranslationFile {
  verses: { verseNumber: number; translation: string; footnotes: string }[];
}

/**
 * Appel de note dans la traduction : « [1] », « [12] »…
 * Le texte de la note vit déjà dans un champ séparé, seul le renvoi est inline.
 */
const FOOTNOTE_CALL = /\[\d+\]/g;

/**
 * Retire les appels de note du texte destiné à l'écran (charte : les notes vont
 * en description YouTube). Rien n'est réécrit dans translation.json : la licence
 * quranenc impose la rediffusion verbatim, le filtrage est un choix d'affichage.
 *
 * L'espace fine avant « ? » ou « ! » est préservée : « éléphants[1] ? » → « éléphants ? ».
 */
function stripFootnoteCalls(text: string): string {
  return text.replace(FOOTNOTE_CALL, '').replace(/ {2,}/g, ' ').trim();
}

interface TimingsFile {
  verses: { verseNumber: number; startMs: number; endMs: number }[];
}

export async function loadSurah(chapter: number): Promise<SurahData> {
  const base = `data/${chapter}`;

  const [timeline, quran, translation, timings] = await Promise.all([
    loadJson<Timeline>(`${base}/timeline.json`, 'Montage (timeline.json)'),
    loadJson<QuranFile>(`${base}/quran.json`, 'Texte arabe (quran.json)'),
    loadJson<TranslationFile>(`${base}/translation.json`, 'Traduction (translation.json)'),
    loadJson<TimingsFile>(`${base}/timings.json`, 'Segments (timings.json)'),
  ]);

  const arabic = new Map(quran.verses.map((v) => [v.verseNumber, v.textQpcHafs]));
  const french = new Map(translation.verses.map((v) => [v.verseNumber, v]));

  const verses: VerseView[] = timings.verses.map((timing) => {
    const ar = arabic.get(timing.verseNumber);
    const fr = french.get(timing.verseNumber);
    if (ar === undefined || fr === undefined) {
      // Pas de texte de remplacement, pas de chaîne vide : on s'arrête.
      throw new Error(
        `Verset ${chapter}:${timing.verseNumber} : ` +
          `${ar === undefined ? 'texte arabe' : 'traduction'} absent.`,
      );
    }
    return {
      verseNumber: timing.verseNumber,
      arabic: ar,
      french: stripFootnoteCalls(fr.translation),
      footnotes: fr.footnotes,
      startMs: timing.startMs,
      endMs: timing.endMs,
    };
  });

  return {
    timeline,
    verses,
    audioSrc: staticFile(timeline.audio.path),
    fontSrc: staticFile('assets/fonts/UthmanicHafs1Ver18.woff2'),
  };
}

/** Conversion unique du projet. Toute durée passe par ici. */
export const msToFrames = (ms: number, fps: number): number =>
  Math.round((ms / 1000) * fps);
