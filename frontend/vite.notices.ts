import { existsSync, readFileSync } from 'node:fs'
import type { Plugin } from 'vite'

export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt'
const source = new URL('./' + NOTICES_FILE, import.meta.url)
/** Tiltup's own terms, one folder up. A web page is a copy of the program, so its licence goes with it. */
const OWN = ['LICENSE', 'NOTICE'].map((name) => ({ fileName: `${name}.txt`, from: new URL(`../${name}`, import.meta.url) }))

/**
 * Ships the licence and the licence list with the build, and stops the build if the page contains a package the
 * list doesn't cover. Workers are built on their own, so each gets a copy that only checks.
 */
export function thirdPartyNotices({ emit = true } = {}): Plugin {
  return {
    name: 'third-party-notices',
    apply: 'build',
    generateBundle() {
      const text = readFileSync(source, 'utf8')
      const found = new Set<string>()
      for (const id of this.getModuleIds()) {
        // The innermost package owns the module.
        const at = id.replaceAll('\\', '/').match(/^\0?(.*\/node_modules\/((?:@[^/]+\/)?[^/?]+))\//)
        // Vite's own page helpers carry no notice of their own.
        if (!at || at[2].startsWith('.') || at[2] === 'vite') continue
        const { version } = JSON.parse(readFileSync(at[1] + '/package.json', 'utf8')) as { version: string }
        if (!text.includes(`=== ${at[2]}-${version} / `)) found.add(`${at[2]} ${version}`)
      }
      if (found.size) this.error(`No licence notice for ${[...found].sort().join(', ')}. Run: python scripts/third-party-notices.py web`)
      if (!emit) return
      this.emitFile({ type: 'asset', fileName: NOTICES_FILE, source: text })
      for (const { fileName, from } of OWN) {
        if (!existsSync(from)) this.error(`${fileName} is missing. Build with LICENSE and NOTICE in the folder above frontend`)
        this.emitFile({ type: 'asset', fileName, source: readFileSync(from, 'utf8') })
      }
    },
  }
}
