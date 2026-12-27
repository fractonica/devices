// The apps' marks and their grid (APPS, a device's Apps page), in the hand of the rail's sigils: 24 x 24 around the
// centre, 1 px strokes in currentColor, dots the only fill. A kind has a mark; an app of one's own is told by its name.
//   slide-show  a picture in a frame, with another behind it
//   reader      a page with lines of text
//   clock       a ring with two hands
//   mixer       two ways that cross and go on

import '../apps.css';

import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';

import type { DeviceAppInfo, DeviceAppKindName } from '@fractonica/protocol/client';

import { engrave } from '../../ui/index.ts';

const ink = { fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' } as const;
const dot = { fill: 'currentColor', stroke: 'none' } as const;

const MARKS: Record<DeviceAppKindName | 'new', ReactNode> = {
  'slide-show': (
    <>
      <path d="M-5 -7.5H9V4" {...ink} opacity={0.6} />
      <path d="M-9 -4H5.5V7.5H-9Z" {...ink} />
      <path d="M-9 5L-4.5 0.5L-1.5 3.5L1 1.5L5.5 5.5" {...ink} />
      <circle cx={1.6} cy={-1.3} r={1.1} {...dot} />
    </>
  ),
  reader: (
    <>
      <path d="M-6.5 -9H3L6.5 -5.5V9H-6.5Z" {...ink} />
      <path d="M3 -9V-5.5H6.5" {...ink} opacity={0.6} />
      <path d="M-3.5 -2H3.5M-3.5 1.5H3.5M-3.5 5H0.5" {...ink} />
    </>
  ),
  clock: (
    <>
      <circle r={8.5} {...ink} />
      <path d="M0 -5.5V0L3.8 2.4" {...ink} />
      <circle r={1.1} {...dot} />
    </>
  ),
  mixer: (
    <>
      <path d="M-9 -5H-5C0 -5 0 5 5 5H8" {...ink} />
      <path d="M-9 5H-5C0 5 0 -5 5 -5H8" {...ink} opacity={0.6} />
      <circle cx={8.4} cy={5} r={1.5} {...dot} />
      <circle cx={8.4} cy={-5} r={1.5} {...dot} />
    </>
  ),
  new: <path d="M-6 0H6M0 -6V6" {...ink} />,
};

export function AppIcon({ kind, size = 24 }: { kind: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-12 -12 24 24" aria-hidden="true">
      {MARKS[kind as DeviceAppKindName] ?? <circle r={7} {...ink} />}
    </svg>
  );
}

/** An app that shows what somebody has to choose first, and nothing is chosen or nothing is in it. */
export const isEmpty = (app: DeviceAppInfo): boolean => !!app.content && !app.content.found;

export function AppGrid({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="apps-grid" role="group" aria-label={label}>
      {children}
    </div>
  );
}

export interface AppTileProps {
  id: string;
  kind: string;
  title: string;
  /** A short word under the title. */
  word?: string;
  /** In front on a screen: drawn in lumen. */
  lit?: boolean;
  /** What pressing it does: a page to go to, or an action. */
  to?: string;
  params?: Record<string, string>;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  /** What pressing it does, for whoever cannot see the page around it ("Launch Reader"). */
  says?: string;
}

export function AppTile({ id, kind, title, word, lit, to, params, onClick, disabled, busy, says }: AppTileProps) {
  const inner = (
    <>
      <span className="apps-tile-icon">
        <AppIcon kind={kind} size={44} />
      </span>
      <span className="apps-tile-name">{title}</span>
      <span className="apps-tile-word caps">{word ? engrave(word) : null}</span>
    </>
  );
  const common = { className: 'apps-tile', 'data-tile': id, 'data-lit': lit ? '' : undefined, 'aria-label': says };
  return to ? (
    <Link to={to as never} params={params as never} {...common}>
      {inner}
    </Link>
  ) : (
    <button type="button" {...common} onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined}>
      {inner}
    </button>
  );
}
