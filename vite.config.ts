import { fileURLToPath } from 'node:url';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const at = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  root: at('./src/app/renderer'),
  base: './',
  plugins: [react(), tailwind()],
  build: {
    outDir: at('./out/renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    // The content policy refuses files written inside others.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
