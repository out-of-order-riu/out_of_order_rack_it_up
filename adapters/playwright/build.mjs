// Build the publishable adapter: one ESM file with OutOfOrder's shared contracts inlined, so the package
// has no ../../src imports. @playwright/test (peer) and zod (dependency) stay external.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['index.ts'], outfile: 'dist/index.js', bundle: true, format: 'esm', platform: 'node', target: 'node20',
  external: ['@playwright/test', 'zod'],
  logLevel: 'warning',
});
copyFileSync('index.d.ts', 'dist/index.d.ts');
console.log('built dist/index.js');
