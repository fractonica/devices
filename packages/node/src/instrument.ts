// An instrument of a node: one instance of a capability (`button`, `screen`), as a board's service is. It says its
// capability and traits, answers the capability's commands, and tells of what happens through the port it is given. The
// names and shapes are the catalog's (schema/capabilities), in their JSON form; the link checks and encodes them.

import type { STATUS } from '@fractonica/protocol/gen';

/** A command's RESULT when it is not OK. */
export type Refusal = Exclude<Lowercase<keyof typeof STATUS>, 'ok'>;

/** Thrown by a command that will not do it: `new Refused('busy')`. Anything else thrown is `failed`. */
export class Refused extends Error {
  readonly status: Refusal;
  constructor(status: Refusal, why?: string) {
    super(why ?? status);
    this.name = 'Refused';
    this.status = status;
  }
}

/**
 * Whether a camera or a microphone may be started now (fr.camera and fr.audio_in `access`): open; off, the person who
 * holds the device has it switched off there; taken, the device needs it itself.
 */
export type Access = 'open' | 'off' | 'taken';

/** The RESULT's fields, for a command that has some. */
export type Answer = Record<string, unknown> | void;

/** A stream on its way to the hub (a camera's pictures, a microphone's sound). */
export interface OutStream {
  /** One block; false when it was not sent (the path is behind, or the stream is over): the block is lost. */
  send(block: Uint8Array): boolean;
  /** Bytes given to send() that have not left yet. */
  readonly behind: number;
  /** The last block is out: resolves once the hub has everything. */
  end(): Promise<void>;
  /** Cuts it. */
  cut(): void;
  /** Resolves when it is over: `done` after end(), `lost` when the hub or the network ended it. */
  readonly over: Promise<'done' | 'lost'>;
}

/** What an instrument may do on its node. */
export interface InstrumentPort {
  readonly name: string;
  /** The capability port, 1.. */
  readonly port: number;
  /** An event of the capability, stamped now (or `atMs` on the node's clock). Sent when the hub is there, else kept a moment. */
  event(name: string, fields?: Record<string, unknown>, o?: { atMs?: number }): void;
  /** A property has the value it now has: the hub is told. */
  changed(property: string, value: unknown): void;
  /** Opens the stream the hub asked for. */
  stream(id: number, o: { kind: string; format: string }): OutStream;
  /** The sound the hub keeps for a `play`. */
  play(id: number, signal?: AbortSignal): Promise<Response>;
  /** A route of the client port, signed in as this node. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** A WebSocket of the client port; `hello` is sent with this node's token in it once it is open. */
  socket(path: string, hello: Record<string, unknown>): WebSocket;
  /** A path of the client port as a whole address. */
  url(path: string): string;
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

export interface Instrument {
  /** `fr.button` */
  readonly cap: string;
  readonly traits?: Record<string, unknown>;
  /** Every property as it is now, for a hub that just met the node. */
  properties?(): Record<string, unknown>;
  /** Called once, before anything else. */
  attach?(port: InstrumentPort): void;
  command?(name: string, args: Record<string, unknown>): Answer | Promise<Answer>;
  /** The link is up, or gone. */
  link?(up: boolean): void;
  /** A frame of the hub that is no envelope (`node.values`: what a view of a board's values shows now). */
  told?(frame: Record<string, unknown>): void;
}
