import { cp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const demoDir = resolve(root, 'demo');
const outDir = resolve(root, 'dist-demo');

await mkdir(outDir, { recursive: true });
for (const file of ['index.html', 'style.css', 'favicon.svg']) {
  await cp(resolve(demoDir, file), resolve(outDir, file));
}
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  await cp(resolve(root, file), resolve(outDir, file));
}
console.log('Copied static demo assets to dist-demo/');
