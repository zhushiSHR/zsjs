import { defineConfig } from 'rollup';

export default defineConfig({
  input: '.build/lib/index.js',
  external: /^three(?:\/.*)?$/,
  output: {
    file: 'dist/zsjs.js',
    format: 'es',
    sourcemap: true,
    banner: '/*! ZSjs v0.1.0 | MIT License | built on Three.js */',
  },
});
