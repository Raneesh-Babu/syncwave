import fs from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const now = new Date();
const pad2 = (n: number) => String(n).padStart(2, '0');
const buildTimeStr = `${pad2(now.getDate())}/${pad2(now.getMonth() + 1)}/${now.getFullYear()} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;

let latestVersion = 'v3.7';
try {
  const changelogSrc = fs.readFileSync(new URL('./src/lib/changelog.ts', import.meta.url), 'utf8');
  const match = changelogSrc.match(/version:\s*'([^']+)'/);
  if (match?.[1]) latestVersion = match[1];
} catch {
  // fallback
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_BUILD_ID__: JSON.stringify(latestVersion),
    __APP_BUILD_TIME__: JSON.stringify(buildTimeStr),
  },
  server: {
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:3001',
        ws: true,
      },
    },
  },
});
