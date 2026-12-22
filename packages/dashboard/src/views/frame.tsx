// The frame every view has, on the wall, in a window and on an instrument's page (design phone-p1 D8, D12): one line
// that says whose view it is and how it goes, the picture or the trace, and its controls. When the stream stops, what
// was there stays, dimmed, and over it the frame says why and since when. Nothing old is ever shown as live.

import type { ReactNode } from 'react';

import type { KeptWords } from '../state/kept.ts';
import { Bead, Earth, engrave, FTime, useHubText } from '../ui/index.ts';
import './views.css';

export interface ViewFrameProps {
  alias: string;
  instance: string;
  /** What the view shows: `data-view` (camera, microphone, plain). */
  kind: string;
  words: KeptWords;
  /** Since when it is not live, Date.now() ms. */
  since?: number | null;
  /** The device sends less than was asked, and why. */
  less?: string | null;
  /** The picture or the trace. */
  children: ReactNode;
  /** The state is said over what it shows (a picture, a trace); false: in the head only (a list of readings). */
  over?: boolean;
  /** Its buttons. */
  controls?: ReactNode;
  /** What an action did (a photo saved), over the controls. */
  note?: ReactNode;
  /** Earth mode's small line: how the stream runs. */
  pace?: string | null;
  /** The place's own buttons: a window, on top, remove. */
  actions?: ReactNode;
}

export function ViewFrame({ alias, instance, kind, words, since, less, children, over = true, controls, note, pace, actions }: ViewFrameProps) {
  const say = useHubText();
  const live = words.bead === 'online';
  const why = (
    <>
      <span className="caps">{engrave(words.word)}</span>
      {words.since && since ? <FTime at={new Date(since)} form="relative" /> : null}
    </>
  );
  return (
    <section className="view" data-view={kind} data-live={live ? '' : undefined} data-state={words.word} aria-label={`${alias} ${instance}`}>
      <header className="view-head">
        <span className="view-name">
          <Bead state={words.bead} label={words.word} />
          <span className="view-alias">{alias}</span>
          <span className="view-instance">{instance}</span>
          {less && live ? <span className="view-less caps">{engrave(less)}</span> : null}
        </span>
        {over ? null : <span className="view-said">{why}</span>}
        {actions ? <span className="view-actions">{actions}</span> : null}
      </header>
      <div className="view-body">
        {children}
        {over ? (
          <p className="view-why" role="status">
            {live ? null : (
              <>
                {why}
                {words.line ? <span className="view-line">{say(words.line)}</span> : null}
              </>
            )}
          </p>
        ) : null}
      </div>
      {note ? <div className="view-note">{note}</div> : null}
      {controls || pace ? (
        <footer className="view-foot">
          <span className="view-controls">{controls}</span>
          {pace ? <Earth className="view-pace">{pace}</Earth> : null}
        </footer>
      ) : null}
    </section>
  );
}
