/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Firebase web app id, e.g. `1:1234567890:web:abcdef`. */
  readonly VITE_FIREBASE_API_KEY?: string
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string
  readonly VITE_FIREBASE_PROJECT_ID?: string
  readonly VITE_FIREBASE_APP_ID?: string
  /** Local development only: host:port of the Firebase Auth emulator. */
  readonly VITE_FIREBASE_AUTH_EMULATOR_HOST?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
