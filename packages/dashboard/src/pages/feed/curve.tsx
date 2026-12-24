// A value over a stretch of time, as a capture sent it to the Feed (medium curve): the mean of each part as one lumen
// hairline, the least and the most of it as a faint stroke behind, a gap where the board was away. The scale is the
// curve's own, from its least to its most, said beside it; there is no axis. Under the pointer: the value there, and when.

import { type PointerEvent, useMemo, useState } from 'react';

import type { RecordView } from '@fractonica/protocol/client';
import { Unit } from '@fractonica/time/browser';

import { memberValueText, memberWords } from '../../state/cap-words.ts';
import { curveAt, curveParts, curveScale } from '../../state/feed-view.ts';
import { Earth, FTime, instantOf, Reading, useFractonica, useMode } from '../../ui/index.ts';

const W = 216;
const H = 44;
const PAD = 4;

export function Curve({ record }: { record: RecordView }) {
  const core = useFractonica();
  const { earth } = useMode();
  const [at, setAt] = useState<number | null>(null);
  const d = record.data;
  const cap = String(d.cap);
  const member = { name: String(d.member), ...(typeof d.unit === 'string' ? { unit: d.unit } : {}) };
  const name = memberWords(cap, member).words;
  const scale = useMemo(() => curveScale(record), [record]);
  const parts = useMemo(() => curveParts(record, W, H, PAD), [record]);
  const hit = at === null ? null : curveAt(record, at);
  const when = hit ? instantOf(Math.round((record.time + hit.x * ((record.end ?? record.time) - record.time)) * 1e6)) : null;
  const say = (v: number) => memberValueText(core, cap, member, v);
  const range = (get: (v: number) => string | null) => (scale.min === scale.max ? get(scale.min) : `${get(scale.min)} … ${get(scale.max)}`);
  const share = say(scale.min).text === '';
  const pure = share ? '' : (range((v) => say(v).text) ?? '');
  const civil = say(scale.min).earth === null ? null : range((v) => say(v).earth);
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt((e.clientX - box.left) / box.width);
  };
  return (
    <figure className="feed-curve" data-record={record.id}>
      <figcaption>
        <span className="feed-curve-what">{`${String(d.instance)} · ${name}`}</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={[`${String(d.alias)} ${String(d.instance)} ${name}`, pure, earth ? civil : null].filter(Boolean).join(', ')}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => setAt(null)}
      >
        <line className="base" x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} />
        <path className="span" d={parts.span} />
        <path className="line" d={parts.line} />
        {hit ? <line className="now" x1={hit.x * W} x2={hit.x * W} y1={0} y2={H} /> : null}
      </svg>
      <span className="feed-curve-value">
        {hit ? (
          <>
            <FTime at={when} from={Unit.PREON} finest={Unit.PREON} /> <Reading text={say(hit.value).text} />
            {say(hit.value).earth ? <Earth>{say(hit.value).earth}</Earth> : null}
          </>
        ) : (
          <>
            <Reading text={pure} />
            {civil ? <Earth>{civil}</Earth> : null}
          </>
        )}
      </span>
    </figure>
  );
}
