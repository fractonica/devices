// The fr.display panel (DEVICE-SPEC §2.1): the generic readings and actions, with today's panel block (snapshot, a tap
// on the picture, the layout preview) under the readings, and for an e-paper panel (trait epaper) its block: the glass,
// the ghost budget, the refreshes, a picture or text sent by the hub (design epaper-e1 D10). A screen that is a page (trait
// page: a browser) has the SHOW block instead: nothing of it can be read back, and the desktop renderer draws boards.
// The snapshot commands are the display block's, not forms. Builder PAGE.

import { isEpaper } from '../../../state/epaper.ts';
import { useHubText } from '../../../ui/index.ts';
import { DisplayBlock, SNAPSHOT_COMMANDS, touchOf } from '../display.tsx';
import { EpaperBlock } from '../epaper.tsx';
import type { CapPanel, CapPanelProps } from '../panels.ts';
import { GENERIC_PANEL, GenericBody, isAway } from './generic.tsx';
import { ShowBlock } from './show.tsx';

/** What the e-paper block runs itself (design epaper-e1 D10): the refreshes, and hold and bitmap through the hub's picture ops. */
const EPAPER_COMMANDS = ['refresh', 'hold', 'bitmap'];

/** E-paper's own, which no page has (a bitmap it draws). */
const NOT_A_PAGE = ['refresh', 'hold'];

function DisplayHeadline(props: CapPanelProps) {
  const { detail, inst, cap, mirror } = props;
  const text = useHubText();
  if (inst.traits?.page !== true || mirror.showing === undefined) {
    return <GENERIC_PANEL.Headline {...props} />;
  }
  const word = typeof mirror.showing === 'number' ? Object.entries(cap.types.Show ?? {}).find(([, v]) => v === mirror.showing)?.[0] : String(mirror.showing);
  const shown = typeof mirror.shown === 'string' ? mirror.shown : '';
  return (
    <span className={isAway(detail.presence) ? 'dev-headline ash' : 'dev-headline'} data-stale={isAway(detail.presence) ? 'true' : undefined}>
      <span className="ash">{word}</span> {shown ? <span>{text(shown)}</span> : null}
    </span>
  );
}

function DisplayLens(props: CapPanelProps) {
  const { detail, inst, instances, mirror } = props;
  const epaper = isEpaper(inst.traits);
  const page = inst.traits?.page === true;
  // Layouts are LVGL's: a panel whose trait ui is false answers them UNSUPPORTED, so they are not offered there.
  const noUi = inst.traits?.ui === false ? ['ui_load', 'ui_set'] : [];
  return (
    <GenericBody
      {...props}
      skip={[...SNAPSHOT_COMMANDS, 'show', ...(epaper ? EPAPER_COMMANDS : page ? NOT_A_PAGE : []), ...noUi]}
      extra={
        page ? (
          <ShowBlock detail={detail} inst={inst} />
        ) : (
          <>
            <DisplayBlock deviceId={detail.device_id} inst={inst.name} traits={inst.traits} touch={touchOf(inst, instances)} profile={detail.profile ?? null} />
            {epaper ? <EpaperBlock deviceId={detail.device_id} inst={inst.name} config={inst.config} mirror={mirror} /> : null}
          </>
        )
      }
    />
  );
}

export const DISPLAY_PANEL: CapPanel = { Lens: DisplayLens, Headline: DisplayHeadline, covers: [...SNAPSHOT_COMMANDS, ...EPAPER_COMMANDS, 'show'] };
