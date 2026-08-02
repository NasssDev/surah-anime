import './index.css';

import { Composition } from 'remotion';

import { Surah } from './Surah';
import { loadSurah, msToFrames, type SurahData } from './timeline';

/** 16:9 YouTube, 30 fps. Décidé une fois, jamais recalculé ailleurs. */
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;

/** Sourate pilote. Modifiable dans le studio via les props de la composition. */
const DEFAULT_CHAPTER = 105;

type Props = {
  chapter: number;
  preview: boolean;
  data: SurahData | null;
};

/**
 * La police est chargée par `useArabicFont()`, dans le composant Surah.
 * Elle ne peut pas l'être ici : un `delayRender()` appelé au niveau module est
 * retiré de `remotion_delayRenderHandles` avant d'être libéré, son `clearTimeout`
 * est alors sauté et le minuteur avorte le rendu au bout de 28 s. Voir font.ts.
 */

export const RemotionRoot: React.FC = () => (
  <Composition
    id="Surah"
    component={Surah}
    width={WIDTH}
    height={HEIGHT}
    fps={FPS}
    durationInFrames={1}
    defaultProps={{ chapter: DEFAULT_CHAPTER, preview: true, data: null } as Props}
    calculateMetadata={async ({ props }) => {
      const data = await loadSurah(props.chapter);
      return {
        // La durée de la vidéo est celle du MP3, mesurée par ffprobe.
        durationInFrames: Math.max(1, msToFrames(data.timeline.audio.durationMs, FPS)),
        props: { ...props, data },
      };
    }}
  />
);
