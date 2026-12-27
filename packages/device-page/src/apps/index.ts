// The apps this page has, by the kinds of protocol device-apps.ts. A new one is a module like clock-app.ts, a kind there
// with its settings, and a line here.

import type { DeviceAppKindName } from '@fractonica/protocol/device-apps';

import type { AppModule } from './app.ts';
import { clockApp } from './clock-app.ts';
import { mixer } from './mixer.ts';
import { reader } from './reader.ts';
import { slideShow } from './slide-show.ts';

export const MODULES: Readonly<Record<DeviceAppKindName, AppModule>> = { 'slide-show': slideShow, reader, clock: clockApp, mixer };
