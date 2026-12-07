// Strips files the Sites uploader refuses (hidden files and source maps) from
// the build output, so `deploy.json` can point straight at dist/.
//
// Removing a `.map` without removing the bundle's trailing
// `//# sourceMappingURL=…` comment leaves a dangling reference: `wrangler deploy`
// (which builds with `upload_source_maps`) refuses to upload the Worker when the
// map it points at is gone. So each removed map takes its comment with it.
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function stripSourceMapComment(sourcePath) {
  let text
  try {
    text = readFileSync(sourcePath, 'utf8')
  } catch {
    return
  }
  const stripped = text.replace(/\n\/\/# sourceMappingURL=[^\n]*\s*$/, '\n')
  if (stripped !== text) writeFileSync(sourcePath, stripped)
}

function clean(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.startsWith('.')) {
      rmSync(path, { recursive: true, force: true })
      continue
    }
    if (name.endsWith('.map')) {
      rmSync(path, { recursive: true, force: true })
      stripSourceMapComment(path.slice(0, -'.map'.length))
      continue
    }
    if (statSync(path).isDirectory()) clean(path)
  }
}

clean(fileURLToPath(new URL('../dist', import.meta.url)))
