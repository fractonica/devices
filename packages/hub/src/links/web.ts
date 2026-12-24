// A browser as a node (design web-device-w1 D3, spec 05 §5.12.5): it cannot open TCP, so its envelopes come over a
// WebSocket of the client port (`GET /v1/node`, records/fleet.ts), one binary message each, both ways. To the router
// the socket is a TCP connection like any other, with two differences: only the device its client is may say HELLO on it
// (the token said who that is), and it has no UDP to be missed.

import type { Socket } from 'node:net';

import type { WebSocket } from 'ws';

import { TCP_MAX_ENVELOPE } from './tcp.ts';
import type { Endpoint, LinkSink } from './types.ts';

/** As a TCP node's (tcp.ts): what a socket may hold unsent before further envelopes are dropped. */
const MAX_UNSENT = 256 * 1024;
/** How long a page has to answer the close frame. */
const CLOSE_MS = 2000;

let count = 0;

export class WebEndpoint implements Endpoint {
  readonly kind = 'tcp' as const;
  readonly noUdp = true as const;
  readonly id: string;
  readonly remote: string;
  readonly owner: string;
  closed = false;
  #ws: WebSocket;
  #sink: LinkSink;

  /** `owner`: the device id of the client the socket belongs to. */
  constructor(ws: WebSocket, raw: Socket, owner: string, sink: LinkSink) {
    this.#ws = ws;
    this.#sink = sink;
    this.owner = owner;
    this.remote = (raw.remoteAddress ?? '?').replace(/^::ffff:/, '');
    this.id = `web:${this.remote}:${raw.remotePort ?? 0}#${++count}`;
    raw.setNoDelay(true);
    sink.opened?.(this);
  }

  /** One binary message of the socket. */
  receive(bytes: Uint8Array): void {
    if (this.closed) {
      return;
    }
    if (bytes.length === 0 || bytes.length > TCP_MAX_ENVELOPE) {
      this.close(1009, `an envelope is 1 to ${TCP_MAX_ENVELOPE} bytes`);
      return;
    }
    this.#sink.envelope(this, bytes);
  }

  send(envelope: Uint8Array): boolean {
    if (this.closed || this.#ws.readyState !== this.#ws.OPEN || this.#ws.bufferedAmount > MAX_UNSENT) {
      return false;
    }
    this.#ws.send(envelope, { binary: true });
    return true;
  }

  /** The router lets the connection go: the page connects again. */
  close(code = 1001, reason = 'the hub ended this link'): void {
    if (!this.closed) {
      this.closed = true;
      this.#ws.close(code, reason);
      setTimeout(() => this.#ws.terminate(), CLOSE_MS).unref(); // a page that is gone answers no close frame
      queueMicrotask(() => this.#sink.closed(this, reason)); // as a TCP socket's end: never inside the router's own call
    }
  }

  /** The socket is gone. */
  gone(why: string): void {
    if (!this.closed) {
      this.closed = true;
      this.#sink.closed(this, why);
    }
  }
}
