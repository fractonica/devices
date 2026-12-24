// Pictures into a video (design flow-f1 G2): the frames a camera gave, one JPEG each, as an H.264 MP4 every phone and
// browser plays, and a still to stand for it; and a WAV into an M4A a twentieth of its size (design watch-w1 D5).
// ffmpeg does it; a hub without ffmpeg takes photos but no video, and keeps a recording as the WAV it is.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { FrError } from '@fractonica/protocol';

let found: string | null | undefined;

/** ffmpeg on this machine: on the PATH, or where Homebrew and Linux put it (a hub started by launchd has a short PATH). */
export function ffmpegPath(): string | null {
  if (found === undefined) {
    const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
    found = dirs.map((d) => join(d, 'ffmpeg')).find((p) => existsSync(p)) ?? null;
  }
  return found;
}

export function needFfmpeg(): string {
  const path = ffmpegPath();
  if (!path) {
    throw new FrError('ENV_MISSING', 'ffmpeg is not installed: a timelapse or a video needs it', { hint: 'macOS: brew install ffmpeg; Linux: apt install ffmpeg; then restart the hub' });
  }
  return path;
}

function run(bin: string, args: string[], signal?: AbortSignal): Promise<{ code: number | null; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], ...(signal ? { signal } : {}) });
    let err = '';
    p.stderr.on('data', (b: Buffer) => {
      err = (err + b.toString()).slice(-2000);
    });
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, err }));
  });
}

/** A WAV as AAC in an MP4. The encoder is ffmpeg's own, so every ffmpeg has it. */
export async function makeSound(o: { wav: string; out: string; signal?: AbortSignal }): Promise<void> {
  const r = await run(needFfmpeg(), ['-v', 'error', '-y', '-i', o.wav, '-vn', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', o.out], o.signal);
  if (r.code !== 0) {
    throw new FrError('INTERNAL', `ffmpeg could not make the recording: ${r.err.trim().split('\n').at(-1) ?? `exit ${r.code}`}`);
  }
}

/**
 * `<dir>/000000.jpg`, `000001.jpg`, … at `fps` pictures a second into `out`. Every picture is brought to the first one's
 * size: a camera on a bad link may lower its own.
 */
export async function makeVideo(o: { dir: string; out: string; fps: number; width: number; height: number; signal?: AbortSignal }): Promise<void> {
  const bin = needFfmpeg();
  const even = (n: number) => Math.max(2, n - (n % 2));
  const [w, h] = [even(o.width), even(o.height)];
  const filter = `scale=${w}:${h}:force_original_aspect_ratio=decrease:out_range=tv,pad=${w}:${h}:-1:-1,setsar=1,format=yuv420p`;
  const args = (encoder: string[]) => ['-v', 'error', '-y', '-framerate', o.fps.toFixed(3), '-i', join(o.dir, '%06d.jpg'), '-vf', filter, ...encoder, '-movflags', '+faststart', '-an', o.out];
  // libx264 where ffmpeg has it, else what the Mac brings.
  let r = await run(bin, args(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23']), o.signal);
  if (r.code !== 0 && /Unknown encoder/i.test(r.err)) {
    r = await run(bin, args(['-c:v', 'h264_videotoolbox', '-q:v', '60']), o.signal);
  }
  if (r.code !== 0) {
    throw new FrError('INTERNAL', `ffmpeg could not make the video: ${r.err.trim().split('\n').at(-1) ?? `exit ${r.code}`}`);
  }
}
