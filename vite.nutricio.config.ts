// App independent de nutrició: npm run dev:nutricio · npm run build:nutricio (surt a site/nutricio)
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'apps/nutricio',
  base: './',
  publicDir: 'public',
  plugins: [react()],
  build: { outDir: '../../site/nutricio', emptyOutDir: true },
});
