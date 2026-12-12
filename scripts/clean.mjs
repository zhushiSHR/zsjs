#!/usr/bin/env node
import { rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const allowed = new Set(['dist', 'dist-demo', '.build']);
for (const directory of allowed) {
  const target = resolve(root, directory);
  if (!target.startsWith(`${root}${sep}`)) {
    throw new Error(`Refusing to clean outside the project: ${target}`);
  }
  await rm(target, { recursive: true, force: true });
}
console.log('Cleaned dist/, dist-demo/ and .build/');
