import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type { Plugin } from 'vite';

/* eslint-disable security/detect-non-literal-fs-filename -- folders of an installed package */

const FOLDERS = ['cmaps', 'iccs', 'standard_fonts', 'wasm'];
/** It would run the scripts in a PDF, which the reader never does. */
const LEFT_OUT = /quickjs/i;

/**
 * What PDF.js loads while it shows a PDF (#440): fonts, character maps and
 * decoders for pictures. It asks for them by name, so they keep their names and
 * go to a folder with the version in it, as /assets/ is cached for a year.
 */
export function pdfjsAssets(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  const files = new Map(
    FOLDERS.flatMap((folder) =>
      readdirSync(join(root, folder))
        .filter((name) => !LEFT_OUT.test(name))
        .map((name) => [`assets/pdfjs-${version}/${folder}/${name}`, join(root, folder, name)]),
    ),
  );
  return {
    name: 'mediarr-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = files.get((req.url ?? '').split('?')[0]!.slice(1));
        if (path === undefined) {
          next();
          return;
        }
        if (basename(path).endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
        createReadStream(path).pipe(res);
      });
    },
    generateBundle() {
      for (const [fileName, path] of files) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
      }
    },
  };
}
