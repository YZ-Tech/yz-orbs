import { defineConfig, type UserConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'

// Mode 'lib': IIFE module loaded by JarvYZ via @yz-dev/react-dynamic-module.
//   - Externalises react/react-dom (host injects via window globals).
//   - Bundles MUI/emotion. Theme propagates via the ledfx pattern (theme prop
//     + the module's own ThemeProvider seeded with it). Same pattern proven by
//     the head / music / people / wakeword-trainer satellite UIs. The orbs are
//     pure canvas 2D — no three.js dependency.
//
// Mode 'pages' (default): standalone SPA. Built into ../yz_orbs/static/ so a
// `pip install yz-orbs` user gets a working (idle) UI at http://127.0.0.1:9008/.
const libConfig: UserConfig = {
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist-lib',
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'YzOrbs',
      formats: ['iife'],
      fileName: () => 'yz-orbs.iife.js',
    },
    // Same require-shim gotcha as the other satellites: transitive CJS deps do
    // `require("react")`, but the IIFE has no module system and react is
    // external. Resolve those from window globals.
    rollupOptions: {
      external: ['react', 'react-dom'],
      output: {
        globals: { react: 'React', 'react-dom': 'ReactDOM' },
        exports: 'named',
        extend: true,
        banner:
          'var require = function(id) {' +
          ' if (id === "react") return window.React;' +
          ' if (id === "react-dom") return window.ReactDOM;' +
          ' throw new Error("require not handled: " + id);' +
          ' };',
      },
    },
  },
}

const pagesConfig: UserConfig = {
  plugins: [react()],
  server: {
    port: 5188,
    host: '127.0.0.1',
  },
  build: {
    // Pages-mode output lands INSIDE the Python package so a `pip install`
    // user gets a working UI out of the box. Rebuild with `npm run build:pages`.
    outDir: fileURLToPath(new URL('../yz_orbs/static', import.meta.url)),
    emptyOutDir: true,
  },
}

export default defineConfig(({ mode }) => (mode === 'lib' ? libConfig : pagesConfig))
