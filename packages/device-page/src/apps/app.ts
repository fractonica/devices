// What an app of the page is (design device-apps-d1; spec 13 §13.15). Its kind is in protocol device-apps.ts; its
// module here makes one of these when it starts. The three things anybody does to an app are launch, close and shutdown;
// what they mean on the screen and on the hub is runtime.ts's.

import type { AppMail } from '@fractonica/protocol/device-apps';
import type { Core } from '@fractonica/time/browser';

import type { Keep } from './keep.ts';

export interface Turn {
  /** Goes up by one from turn to turn. */
  turn: number;
  /** The same in this phase alone, from 0. */
  nth: number;
}

export interface App {
  /** To the front: `el` is on the screen now, or will be in this same moment. */
  launch(): void | Promise<void>;
  /**
   * In a Mixer: whose turn this is, before launch() and again when the next is its own too. From the first on it keeps no
   * time of its own, it shows this turn's until it is told of another.
   */
  turn?(t: Turn): void;
  /** Whether it has something to show in the running phase; an app without this always has. When that changes: host.news(). */
  has?(): boolean;
  /** Off the screen. What it does behind it goes on. */
  close(): void;
  /** Over: everything is let go but the files it keeps. */
  shutdown(): void;
  /** The screen has another size. */
  resize?(): void;
  /** Whether Earth time is shown. */
  earth?(on: boolean): void;
  /** `host.set` is another now, or what its folder or file holds. */
  changed?(): void;
  /** Words from the same app on another device; an event its manifest names, from any device. */
  message?(from: string, value: unknown): void;
  event?(e: NonNullable<AppMail['event']>): void;
}

/** What an app is given: the screen, the time, a place for its files, and the hub, as far as its manifest goes. */
export interface AppHost {
  /** The whole screen. */
  readonly el: HTMLElement;
  readonly core: Core;
  readonly keep: Keep;
  /** What is set for it (its kind's settings), as it stands now; a path only as whether there is one. */
  readonly set: Readonly<Record<string, string>>;
  /** One of its own routes on the hub, below /v1/node/apps/<name>. Rejects while the hub is away. */
  hub(path: string, init?: RequestInit): Promise<Response>;
  /** What has() answers may be another now. */
  news(): void;
  /** Another app, started inside this one, which shows it, hides it and ends it: a Mixer's. Null: there is none such. */
  part(app: string, news: () => void): Promise<{ app: App; el: HTMLElement; end(): void } | null>;
  /** What `fr device-app ls` and the hub's page say of it. */
  report(r: { have?: number; of?: number; note?: string }): void;
  /** A command for a device by its alias, or for this one: the vibration here, a motor there. For an app that uses devices. */
  command(to: { device?: string; instance: string; command: string; args?: Record<string, unknown> }): Promise<unknown>;
  /** Words to the same app on other devices: on one, or on all it runs on. Answers how many. For an app that uses devices. */
  say(value: unknown, to?: string): Promise<number>;
}

/** Starts an app, behind whatever is on the screen; launch() brings it to the front. */
export type AppModule = (host: AppHost) => App;
