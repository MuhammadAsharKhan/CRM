import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import pkg from './package.json'

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  // Baked into the Worker, so `/api/health` and every log line carry it.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 5173, strictPort: false },
})
