import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Plugin } from 'vite'

/** Cloudflare Pages refuses a site that holds a file bigger than this. */
export const LARGEST_FILE = 25 * 1024 * 1024

/**
 * The speech library asks for the graphics-card build of its runtime, whose .wasm is 26.9 MB. Captions
 * always run on the processor (captionWorker.ts says why), and the plain build does that in 14.3 MB.
 */
export const plainSpeechRuntime = { find: /^onnxruntime-web\/webgpu$/, replacement: 'onnxruntime-web/wasm' }

/** Stops the build when a file it wrote is too big for a static host. */
export function smallEnoughFiles(): Plugin {
  return {
    name: 'small-enough-files',
    apply: 'build',
    writeBundle({ dir }) {
      if (!dir) return
      const big = (readdirSync(dir, { recursive: true }) as string[])
        .map((name) => ({ name, info: statSync(join(dir, name)) }))
        .filter(({ info }) => info.isFile() && info.size > LARGEST_FILE)
        .map(({ name, info }) => `${relative('.', join(dir, name))} (${info.size} bytes)`)
      if (big.length) this.error(`Over 25 MiB, which static hosts refuse: ${big.join(', ')}`)
    },
  }
}
