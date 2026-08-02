/**
 * font.ts — chargement bloquant de la police arabe.
 *
 * La police DOIT être chargée avant la première image : sinon Chromium retombe
 * silencieusement sur une police système et le rendu arabe est faux sans erreur.
 *
 * Le handle `delayRender` est créé DANS le cycle de vie React (initialiseur de
 * useState), jamais au niveau module. Remotion remet `remotion_delayRenderHandles`
 * à [] à l'initialisation de son propre module : un handle poussé hors du cycle
 * de vie en est retiré avant d'être libéré, `continueRender` saute alors son
 * `clearTimeout` et le minuteur de 28 s finit par avorter le rendu en cours —
 * bien après que la police soit effectivement chargée.
 */

import { loadFont } from '@remotion/fonts';
import { useEffect, useState } from 'react';
import { cancelRender, continueRender, delayRender, staticFile } from 'remotion';

/** Nom de famille CSS. Seul point où il est écrit, importé partout ailleurs. */
export const ARABIC_FONT_FAMILY = 'UthmanicHafs';

const FONT_FILE = 'assets/fonts/UthmanicHafs1Ver18.woff2';

/**
 * Bloque le rendu jusqu'au chargement complet de la police.
 * Un échec avorte le rendu : jamais de repli silencieux sur une police système.
 */
export const useArabicFont = (): void => {
  // Créé pendant le rendu React, donc à l'intérieur du cycle de vie.
  const [handle] = useState(() => delayRender(`chargement de la police ${ARABIC_FONT_FAMILY}`));

  useEffect(() => {
    loadFont({
      family: ARABIC_FONT_FAMILY,
      url: staticFile(FONT_FILE),
      format: 'woff2',
    })
      .then(() => {
        continueRender(handle);
      })
      .catch((error: unknown) => {
        cancelRender(
          new Error(
            `Police ${ARABIC_FONT_FAMILY} non chargée — le rendu serait typographiquement faux.\n` +
              String(error),
          ),
        );
      });
  }, [handle]);
};
