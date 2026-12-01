// A small WebSocket server (RFC 6455): text messages, ping and pong, close, fragments; what browsers and Node's own
// WebSocket send. No npm dependency, so a deploy needs no internet (design tap-race-t1 D9).
//
//   server.on('upgrade', (req, socket, head) => { const ws = accept(req, socket, head); if (ws) ws.on('message', ...) });

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_MESSAGE = 64 * 1024;
const PING_MS = 15000;
const DEAD_MS = 40000;
/** A client that reads this far behind is dropped, so one stuck page cannot hold the app's memory. */
const MAX_BACKLOG = 1024 * 1024;

/** Completes a WebSocket upgrade, or answers 400 and returns null. */
export function accept(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return null;
  }
  const acceptKey = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey}\r\n\r\n`);
  socket.setNoDelay(true);
  return new WsConn(socket, head);
}

/** Encodes one unmasked frame (the server never masks). */
export function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export class WsConn extends EventEmitter {
  #socket;
  #buf = Buffer.alloc(0);
  #parts = [];
  #partsLen = 0;
  #partsOp = 0;
  #closed = false;
  #lastRx = Date.now();
  #ping;
  remote;

  constructor(socket, head) {
    super();
    this.#socket = socket;
    this.remote = socket.remoteAddress;
    socket.on('data', (d) => this.#data(d));
    socket.on('close', () => this.#gone(1006, 'connection lost'));
    socket.on('error', () => this.#gone(1006, 'connection error'));
    this.#ping = setInterval(() => {
      if (Date.now() - this.#lastRx > DEAD_MS) {
        this.#socket.destroy();
        return;
      }
      this.#write(frame(0x9, Buffer.alloc(0)));
    }, PING_MS);
    this.#ping.unref?.();
    if (head?.length) {
      queueMicrotask(() => this.#data(head));
    }
  }

  get open() {
    return !this.#closed;
  }

  /** Sends a text message (a string, or anything else as JSON). */
  send(msg) {
    const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
    this.#write(frame(0x1, Buffer.from(text, 'utf8')));
  }

  close(code = 1000, reason = '') {
    if (this.#closed) {
      return;
    }
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this.#write(frame(0x8, body));
    this.#socket.end();
    this.#gone(code, reason);
  }

  #write(buf) {
    if (this.#closed || this.#socket.destroyed) {
      return;
    }
    if (this.#socket.writableLength > MAX_BACKLOG) {
      this.#socket.destroy();
      this.#gone(1008, 'too far behind');
      return;
    }
    this.#socket.write(buf);
  }

  #gone(code, reason) {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    clearInterval(this.#ping);
    this.emit('close', { code, reason });
  }

  #data(chunk) {
    this.#lastRx = Date.now();
    this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk;
    while (!this.#closed) {
      const b = this.#buf;
      if (b.length < 2) {
        return;
      }
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) {
          return;
        }
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) {
          return;
        }
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) {
          this.close(1009, 'message too big');
          return;
        }
        len = Number(big);
        off = 10;
      }
      if (!masked) {
        this.close(1002, 'client frames must be masked');
        return;
      }
      if (len > MAX_MESSAGE) {
        this.close(1009, 'message too big');
        return;
      }
      if (b.length < off + 4 + len) {
        return;
      }
      const mask = b.subarray(off, off + 4);
      const payload = Buffer.from(b.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= mask[i & 3];
      }
      this.#buf = b.subarray(off + 4 + len);
      this.#frame(fin, op, payload);
    }
  }

  #frame(fin, op, payload) {
    switch (op) {
      case 0x9: // ping
        this.#write(frame(0xa, payload));
        return;
      case 0xa: // pong
        return;
      case 0x8: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        this.close(code === 1005 || code === 1006 ? 1000 : code);
        return;
      }
      case 0x0:
      case 0x1:
      case 0x2: {
        if (op !== 0x0) {
          if (this.#parts.length) {
            this.close(1002, 'a new message inside a fragmented one');
            return;
          }
          this.#partsOp = op;
        } else if (!this.#parts.length) {
          this.close(1002, 'a continuation with nothing to continue');
          return;
        }
        this.#parts.push(payload);
        this.#partsLen += payload.length;
        if (this.#partsLen > MAX_MESSAGE) {
          this.close(1009, 'message too big');
          return;
        }
        if (!fin) {
          return;
        }
        const whole = Buffer.concat(this.#parts);
        const kind = this.#partsOp;
        this.#parts = [];
        this.#partsLen = 0;
        if (kind === 0x2) {
          this.close(1003, 'text messages only');
          return;
        }
        this.emit('message', whole.toString('utf8'));
        return;
      }
      default:
        this.close(1002, `unknown opcode ${op}`);
    }
  }
}
