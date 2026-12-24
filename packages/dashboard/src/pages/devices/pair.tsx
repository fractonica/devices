// The PAIR panel of the Devices page (design watch-w1 "The PAIR button"): one press makes a one-time code and shows it
// as a QR code for the app's scanner, and as the address and the code to type. A BROWSER (design web-device-w1) makes a
// code for a page instead: its QR code is an address any phone's camera opens, and the page there pairs by itself. While
// the panel is open it asks the hub who has paired, says so, and puts the code away: used, or expired, it is no longer on
// the screen.

import './pair.css';

import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';

import { type ClientView, qrEncode } from '@fractonica/protocol/client';

import { useAct, useOp } from '../../hooks.ts';
import { hubClock } from '../../runtime.ts';
import { pageLink, pairedSince, type PairWhat, qrPath } from '../../state/pairing.ts';
import { Bead, Button, ButtonRow, Caps, Chip, ChipRow, CopyButton, engrave, ErrorLine, FTime, Pending, Section, TextField } from '../../ui/index.ts';

/** Modules of clear ground around the code: the standard's quiet zone. */
const QUIET = 4;

export function PairingQr({ link }: { link: string }) {
  const drawn = useMemo(() => {
    const code = qrEncode(link, 'M');
    return code ? { size: code.size, d: qrPath(code) } : null;
  }, [link]);
  if (!drawn) {
    return null; // a link too long for any code: the address and the code are beside it
  }
  const side = drawn.size + QUIET * 2;
  return (
    <svg className="pair-qr" viewBox={`${-QUIET} ${-QUIET} ${side} ${side}`} role="img" aria-label="The pairing link as a QR code" shapeRendering="crispEdges">
      <rect className="pair-qr-ground" x={-QUIET} y={-QUIET} width={side} height={side} />
      <path className="pair-qr-dark" d={drawn.d} />
    </svg>
  );
}

/** The code runs out while it is looked at: true from then on, by the hub's clock. */
function useExpired(expires: number | undefined): boolean {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (expires === undefined) {
      setExpired(false);
      return;
    }
    const left = expires * 1000 - hubClock.now().wall;
    setExpired(left <= 0);
    const t = setTimeout(() => setExpired(true), Math.max(0, left));
    return () => clearTimeout(t);
  }, [expires]);
  return expired;
}

export function Paired({ client }: { client: ClientView }) {
  return (
    <p className="pair-done" data-paired={client.id}>
      <Bead state="online" label="paired" />
      <span>
        {client.node ? (
          <Link to="/devices/$id" params={{ id: client.node.alias }} className="pair-name">
            {client.name}
          </Link>
        ) : (
          client.name
        )}{' '}
        is paired.
        {client.scopes.includes('node') && !client.node ? (client.kind === 'browser' ? ' It joins the fleet when its page is open.' : ' It joins the fleet when its app is open.') : ''}
      </span>
    </p>
  );
}

type Made = { code: string; expires: number; link: string; url: string; page?: string; page_addr?: string };

/** The address and the code, for whoever types them. */
function Typed({ code, address }: { code: string; address: string }) {
  return (
    <dl className="pair-typed">
      <div>
        <dt>
          <Caps>Code</Caps>
        </dt>
        <dd className="pair-code">{code}</dd>
      </div>
      <div>
        <dt>
          <Caps>Address</Caps>
        </dt>
        <dd className="mono">{address}</dd>
      </div>
    </dl>
  );
}

export function PairApp({ made }: { made: Made }) {
  return (
    <div className="pair-open">
      <PairingQr link={made.link} />
      <div className="pair-words">
        <p>Scan this with the Fractonica app: Settings, Hub, Scan code. Or type the address and the code there.</p>
        <Typed code={made.code} address={made.url} />
        <p className="ash">
          It works once and expires <FTime at={Math.round(made.expires * 1e6)} form="relative" />. Anyone who has it can read and write this hub’s records and use its boards.
        </p>
        <ButtonRow>
          <CopyButton text={made.link} label="Copy the link" />
        </ButtonRow>
      </div>
    </div>
  );
}

export function PairBrowser({ made, page }: { made: Made; page: string }) {
  const [name, setName] = useState('');
  const [byNumber, setByNumber] = useState(false);
  const link = pageLink(byNumber ? (made.page_addr ?? page) : page, name);
  return (
    <div className="pair-open">
      <PairingQr link={link} />
      <div className="pair-words">
        <p>Scan this with the camera of a phone or a tablet, or open the address on a computer. The page pairs by itself and asks for one press: START.</p>
        <TextField label="Its name" value={name} onChange={setName} placeholder="Kitchen" maxLength={60} autoComplete="off" />
        <Typed code={made.code} address={link.split('#')[0]!} />
        {made.page_addr ? (
          <ChipRow label="The address">
            <Chip pressed={!byNumber} onToggle={() => setByNumber(false)}>
              By name
            </Chip>
            <Chip pressed={byNumber} onToggle={() => setByNumber(true)} title="For a device that does not find the name. It stops working when the hub’s number changes.">
              By number
            </Chip>
          </ChipRow>
        ) : null}
        <p className="ash">
          It works once and expires <FTime at={Math.round(made.expires * 1e6)} form="relative" />. The browser becomes a screen, a button and a speaker of this hub, and a camera and a microphone where the person switches them on. It cannot read the records or use the boards.
        </p>
        <ButtonRow>
          <CopyButton text={link} label="Copy the link" />
          <a className="ui-button" data-variant="quiet" href={link} target="_blank" rel="noreferrer" data-action="pair-here">
            <span className="ui-button-text">{engrave('Open it here')}</span>
          </a>
        </ButtonRow>
      </div>
    </div>
  );
}

export function PairPanel({ onClose }: { onClose: () => void }) {
  const make = useAct('pairing_make', { quiet: () => true });
  const made = make.data as Made | undefined;
  const [what, setWhat] = useState<PairWhat>('app');
  const expired = useExpired(made?.expires);
  const clients = useOp('client_list', {}, { enabled: made !== undefined, refetchInterval: 1500 });
  const paired = made ? pairedSince(clients.data?.clients ?? [], made.expires) : null;
  const again = (kind: PairWhat) => make.mutate(kind === 'browser' ? { kind: 'browser' } : {});
  // The panel is there because PAIR was pressed: the code is made with it.
  useEffect(() => again('app'), []);
  const choose = (next: PairWhat) => {
    if (next !== what) {
      setWhat(next);
      again(next); // a code of one kind is no use to the other: each may do other things
    }
  };
  return (
    <Section title="Pair a device" aside={<Button variant="quiet" onClick={onClose}>{paired ? 'Done' : 'Close'}</Button>} body="loose" id="pair">
      <div className="pair" data-state={paired ? 'paired' : expired ? 'expired' : made ? 'open' : 'making'} data-what={what}>
        <ChipRow label="What joins">
          <Chip pressed={what === 'app'} onToggle={() => choose('app')}>
            The app
          </Chip>
          <Chip pressed={what === 'browser'} onToggle={() => choose('browser')}>
            A browser
          </Chip>
        </ChipRow>
        {make.error ? <ErrorLine error={make.error} what="Pairing" fix={{ label: 'Try again', onClick: () => again(what), busy: make.isPending }} /> : null}
        {!made && !make.error ? <Pending what="a pairing code" word="Making" /> : null}
        {made && !paired && !expired ? made.page ? <PairBrowser made={made} page={made.page} /> : <PairApp made={made} /> : null}
        <div role="status">
          {paired ? <Paired client={paired} /> : null}
          {expired && !paired && made ? <p className="ash">This code has expired.</p> : null}
        </div>
        {paired || (expired && made) ? (
          <ButtonRow>
            <Button onClick={() => again(what)} busy={make.isPending} data-action="pair-again">
              {paired ? 'Pair another' : 'New code'}
            </Button>
          </ButtonRow>
        ) : null}
      </div>
    </Section>
  );
}

/** Opens the panel; pressed while it is open, it closes it. */
export function PairButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="ui-button" data-variant="default" aria-expanded={open} data-action="pair" onClick={onToggle}>
      <span className="ui-button-text">{engrave('Pair')}</span>
    </button>
  );
}
