/**
 * Surah.tsx — composition pilotée par timeline.json.
 *
 * Aucune durée, aucun timing, aucun nom de fichier n'est écrit ici : tout vient
 * des données. Les animations s'expriment en fractions de la durée de scène,
 * jamais en secondes absolues, pour qu'un changement de récitateur ne casse rien.
 *
 * L'audio n'est monté qu'en preview. Le rendu final se fait `--muted` puis la
 * récitation est muxée sans ré-encodage (voir CLAUDE.md).
 */

import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

import { ARABIC_FONT_FAMILY, useArabicFont } from './font';
import { msToFrames, type SurahData, type TimelinePart, type VerseView } from './timeline';

/** Amplitude du travelling lent sur une image fixe. Fraction, pas des pixels. */
const KEN_BURNS_ZOOM = 0.08;

/** Fondu d'entrée/sortie des sous-titres, en fraction de la durée du verset. */
const SUBTITLE_FADE = 0.08;

// ─── Fond : image fixe animée ou clip ────────────────────────────────────────

const StillPart: React.FC<{ src: string; durationInFrames: number }> = ({
  src,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  // Travelling lent : l'échelle dépend de la progression dans LA SCÈNE, donc
  // la vitesse apparente reste la même quelle que soit la durée du verset.
  const progress = durationInFrames <= 1 ? 0 : frame / (durationInFrames - 1);
  const scale = 1 + KEN_BURNS_ZOOM * progress;

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Img
        src={src}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          transform: `scale(${scale})`,
        }}
      />
    </AbsoluteFill>
  );
};

const ClipPart: React.FC<{ src: string; part: TimelinePart }> = ({ src, part }) => (
  <AbsoluteFill style={{ overflow: 'hidden' }}>
    <OffthreadVideo
      src={src}
      muted
      // Le clip Veo porte un audio natif : il est écarté ici ET au mux.
      trimBefore={undefined}
      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      startFrom={undefined}
      endAt={undefined}
      key={`${src}-${part.startMs}`}
    />
  </AbsoluteFill>
);

// ─── Sous-titres ─────────────────────────────────────────────────────────────

const Subtitles: React.FC<{ verse: VerseView; durationInFrames: number }> = ({
  verse,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const fade = Math.max(1, Math.round(durationInFrames * SUBTITLE_FADE));

  const opacity = interpolate(
    frame,
    [0, fade, durationInFrames - fade, durationInFrames],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'flex-end',
        alignItems: 'center',
        opacity,
      }}
    >
      {/* Dégradé sombre sur le tiers bas : lisibilité quel que soit le fond. */}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(to bottom, rgba(0,0,0,0) 58%, rgba(0,0,0,0.72) 88%, rgba(0,0,0,0.85) 100%)',
          pointerEvents: 'none',
        }}
      />

      <div
        style={{
          position: 'relative',
          width: '86%',
          paddingBottom: '5.5%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '1.6%',
        }}
      >
        <div
          dir="rtl"
          lang="ar"
          style={{
            fontFamily: ARABIC_FONT_FAMILY,
            // 5 % de la hauteur du cadre : plancher fixé par la charte.
            fontSize: '6.2vh',
            lineHeight: 1.9,
            color: '#fff',
            textAlign: 'center',
            paintOrder: 'stroke fill',
            WebkitTextStroke: '0.14vh rgba(0,0,0,0.85)',
            textShadow: '0 0.3vh 1.2vh rgba(0,0,0,0.6)',
          }}
        >
          {verse.arabic}
        </div>

        <div
          lang="fr"
          style={{
            fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
            fontSize: '2.9vh',
            lineHeight: 1.4,
            color: 'rgba(255,255,255,0.94)',
            textAlign: 'center',
            paintOrder: 'stroke fill',
            WebkitTextStroke: '0.08vh rgba(0,0,0,0.8)',
            textShadow: '0 0.2vh 0.9vh rgba(0,0,0,0.65)',
          }}
        >
          {verse.french}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ─── Composition ─────────────────────────────────────────────────────────────

export const Surah: React.FC<{
  /** Sourate à monter. Résolue dans calculateMetadata, conservée pour la lisibilité du studio. */
  chapter: number;
  data: SurahData | null;
  preview: boolean;
}> = ({ data, preview }) => {
  const { fps } = useVideoConfig();

  // Bloque le rendu tant que la police arabe n'est pas chargée.
  useArabicFont();

  if (data === null) return <AbsoluteFill style={{ backgroundColor: '#000' }} />;

  const { timeline, verses } = data;
  const assetsDir = timeline.assetsDir;

  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>
      {timeline.scenes.map((scene) =>
        scene.parts.map((part) => {
          const from = msToFrames(part.startMs, fps);
          const duration = Math.max(1, msToFrames(part.durationMs, fps));
          const src = staticFile(`${assetsDir}/${part.source}`);

          return (
            <Sequence
              key={`${scene.id}-${part.kind}-${part.startMs}`}
              from={from}
              durationInFrames={duration}
              name={`${scene.id} · ${part.kind}`}
            >
              {part.kind === 'still' ? (
                <StillPart src={src} durationInFrames={duration} />
              ) : (
                <ClipPart src={src} part={part} />
              )}
            </Sequence>
          );
        }),
      )}

      {verses.map((verse) => {
        const from = msToFrames(verse.startMs, fps);
        const duration = Math.max(1, msToFrames(verse.endMs - verse.startMs, fps));
        return (
          <Sequence
            key={verse.verseNumber}
            from={from}
            durationInFrames={duration}
            name={`verset ${verse.verseNumber}`}
          >
            <Subtitles verse={verse} durationInFrames={duration} />
          </Sequence>
        );
      })}

      {/* Preview uniquement : Remotion ré-encoderait l'audio au rendu. */}
      {preview ? <Audio src={data.audioSrc} /> : null}
    </AbsoluteFill>
  );
};
