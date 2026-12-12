import { defineConfig } from 'rollup';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';

export default defineConfig({
  input: '.build/app/demo/main.js',
  plugins: [
    nodeResolve({ browser: true, extensions: ['.js'] }),
    terser({
      format: { comments: false },
      compress: { passes: 2 },
      mangle: true,
    }),
  ],
  output: {
    file: 'dist-demo/assets/zsjs-demo.js',
    format: 'es',
    sourcemap: true,
    banner: '/*! ZSjs demo | MIT | includes Three.js (MIT) */',
  },
});
