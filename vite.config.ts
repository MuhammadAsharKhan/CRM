import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import pkg from './package.json'

export default defineConfig({
  // Workers AI has no local simulator, and the plugin would otherwise try to open
  // a remote proxy session (needing a Cloudflare token) just for local dev. With
  // remote bindings off the AI binding is simply absent locally, which is the
  // same 503-and-hide-the-button path a deployment without AI takes.
  plugins: [react(), tailwindcss(), cloudflare({ remoteBindings: false })],
  // Baked into the Worker, so `/api/health` and every log line carry it.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // No dev-server CORS: the Worker never grants cross-origin access, so dev
  // should not behave differently from production.
  server: { port: 5173, strictPort: false, cors: false },
})
