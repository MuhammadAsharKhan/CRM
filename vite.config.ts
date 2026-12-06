import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

import pkg from './package.json'

// The test runner points the dev server at its own Miniflare state so a
// developer's `npm run dev` cannot lock or pollute the database under test.
const persistState = process.env.CRM_PERSIST_STATE ? { path: resolve(process.env.CRM_PERSIST_STATE) } : undefined

export default defineConfig(() => ({
  // Workers AI has no local simulator, and the plugin would otherwise try to open
  // a remote proxy session (needing a Cloudflare token) just for local dev. With
  // remote bindings off the AI binding is simply absent locally, which is the
  // same 503-and-hide-the-button path a deployment without AI takes.
  plugins: [
    react(),
    tailwindcss(),
    // D1 and R2 are simulated locally from the bindings in `wrangler.jsonc`.
    cloudflare({
      remoteBindings: false,
      ...(persistState ? { persistState } : {}),
    }),
  ],
  // Baked into the Worker, so `/api/health` and every log line carry it.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // No dev-server CORS: the Worker never grants cross-origin access, so dev
  // should not behave differently from production.
  server: { port: 5173, strictPort: false, cors: false },
}))
