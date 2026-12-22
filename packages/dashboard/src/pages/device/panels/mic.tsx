// The fr.audio_in panel (design phone-p1 D8): the microphone's view, the same as in a window and on the wall, over the
// generic readings and actions. START is the page's one lumen action: a page that is only read opens no microphone.

import { MicView } from '../../../views/mic.tsx';
import type { CapPanel, CapPanelProps } from '../panels.ts';
import { GENERIC_PANEL, GenericBody } from './generic.tsx';

function MicLens(props: CapPanelProps) {
  return (
    <div className="dev-mic">
      <div className="view-inline" data-low="">
        <MicView {...props} auto={false} />
      </div>
      <GenericBody {...props} />
    </div>
  );
}

export const MIC_PANEL: CapPanel = { Lens: MicLens, Headline: GENERIC_PANEL.Headline };
