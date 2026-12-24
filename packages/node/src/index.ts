// @fractonica/node: a device of a Fractonica hub in TypeScript (design web-device-w1, spec 13 §13.11). What a board does
// in C++ (fr_net, fr_core), for whatever runs JavaScript: a page in a browser, a Node.js program. The program pairs with
// a hub once (a code), becomes a device of its fleet, and hands over instruments: a button, a screen, a speaker, a camera
// or one of its own for any capability of the catalog. From then on it is a device like a board: `fr`, the dashboard,
// flows and apps reach it, and it needs no port open.
//
//   const node = createNode({ hub: 'http://hub.local:7424', name: 'Desk', instruments: { button: button() } });
//   await node.pair('ABCD-EFGH');   // once; from then on
//   node.start();
//
// It uses only what browsers and Node share (WebSocket, fetch, crypto.getRandomValues); everything else is given to it.

export { type Access, type Answer, type Instrument, type InstrumentPort, type OutStream, Refused, type Refusal } from './instrument.ts';
export { button, type Button, type ButtonOptions } from './instruments/button.ts';
export { camera, type Camera, type CameraFrame, type CameraOptions, type CameraRun, jpegBlock } from './instruments/camera.ts';
export { microphone, type Microphone, type MicrophoneOptions, type MicrophoneRun, pcmBlock } from './instruments/microphone.ts';
export { screen, type Screen, type ScreenOptions, type Show, type Shown, type ShowKind, type ViewValues } from './instruments/screen.ts';
export { speaker, type Speaker, type SpeakerOptions, type Sound, wave } from './instruments/speaker.ts';
export { touch, type Touch, type TouchOptions } from './instruments/touch.ts';
export { createNode, HubRefusal, type Node, type NodeOptions, type NodeState, type NodeStorage, parsePairLink } from './node.ts';
export { hostTimers, type Timers } from './timers.ts';
export { type Watcher } from './watch.ts';
