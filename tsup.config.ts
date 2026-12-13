import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  define: {
    __CHVM_EXPERIMENTAL_MAC_STAGER__: JSON.stringify(
      readFileSync('scripts/stage-mac-arm-historical-archive.py', 'utf8'),
    ),
  },
  entry: ['src/cli.ts'],
  format: ['cjs'],
  shims: true,
  clean: true,
  sourcemap: process.env.CHVM_BUILD_SENTRY_MAPS === '1' ? 'external' : false,
  minify: true,
  noExternal: [
    'chalk',
    'cli-progress',
    'commander',
    'ora',
    'proper-lockfile',
    'adm-zip',
    'undici',
    /^@sentry\//,
  ],
});
