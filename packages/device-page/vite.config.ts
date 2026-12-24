// The page that makes a browser a device (design web-device-w1): a static build in dist/, served by the hub on its client
// port at `/device` (packages/hub/src/records/page.ts). It has no framework: it must start on an old tablet, and most of
// what it shows is one picture, one text or one frame.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultClientConditions, defineConfig, type Plugin, transformWithOxc } from 'vite';

import { noNodeBuiltins, sourceHashFile } from '../dashboard/vite.config.ts';

const PKG = fileURLToPath(new URL('.', import.meta.url));

/**
 * dist/sw.js from src/sw.ts, once everything else is there: with the list of files to keep, and a name for this build
 * that is another one as soon as a byte of it is. The film that keeps a screen on stays out: Safari asks for a film in
 * parts, which a kept file does not come in, and a page that has a service worker has the browser's own word for it.
 */
function keptPage(): Plugin {
  let dist = '';
  return {
    name: 'fractonica:kept-page',
    apply: 'build',
    configResolved(config) {
      dist = resolve(config.root, config.build.outDir);
    },
    async writeBundle() {
      const files = readdirSync(dist, { recursive: true, encoding: 'utf8', withFileTypes: true })
        .filter((f) => f.isFile() && !f.name.startsWith('.') && f.name !== 'sw.js')
        .map((f) => join(f.parentPath, f.name).slice(dist.length + 1).replaceAll('\\', '/'))
        .sort();
      const source = readFileSync(join(PKG, 'src/sw.ts'), 'utf8');
      const build = createHash('sha256').update(source);
      for (const f of files) {
        build.update(`\0${f}\0`).update(readFileSync(join(dist, f)));
      }
      const { code } = await transformWithOxc(source, 'sw.ts', { target: 'chrome87', sourcemap: false });
      const keep = files.filter((f) => f !== 'index.html' && !f.endsWith('.mp4')).map((f) => `/device/${f}`);
      writeFileSync(join(dist, 'sw.js'), code.replaceAll('__FILES__', JSON.stringify(keep)).replaceAll('__BUILD__', JSON.stringify(build.digest('hex').slice(0, 16))));
    },
  };
}

export default defineConfig({
  base: '/device/',
  plugins: [noNodeBuiltins('device page'), sourceHashFile(PKG), keptPage()],
  resolve: { conditions: ['@fractonica/source', ...defaultClientConditions] },
  worker: { format: 'iife' }, // a module worker needs a newer browser than the page does
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['chrome87', 'edge88', 'firefox78', 'safari14'],
    assetsInlineLimit: 0, // the page's CSP lets it load nothing from a data: address but pictures
  },
});
