import { defineConfig } from 'tsup';

export default defineConfig({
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
