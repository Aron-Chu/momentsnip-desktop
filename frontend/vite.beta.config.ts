import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { plainSpeechRuntime, smallEnoughFiles } from './vite.hosting.ts'
import { thirdPartyNotices } from './vite.notices.ts'

// Keep the hosted shell and demo media out of local sessions.
const entry = (file: string) => fileURLToPath(new URL('./src/beta/' + file, import.meta.url))
export default defineConfig(({ mode }) => {
  // The offline kit refuses every outside host, so the speech model can't reach it. Momentsnip Desktop
  // refuses them too, except for the caption worker, which may fetch that model once the person agrees.
  const speech = process.env.TILTUP_SPEECH !== 'off'
  // Off unless a build asks for it, and never in the desktop app, which reaches no server of ours.
  const accounts = mode !== 'desktop' && process.env.VITE_ACCOUNTS === 'on'
  return {
  plugins: [react(), thirdPartyNotices(), smallEnoughFiles(), {
    name: 'local-tiltup-icon',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'tiltup-favicon.svg',
        source: readFileSync(new URL('./public/tiltup-favicon.svg', import.meta.url)) })
      this.emitFile({ type: 'asset', fileName: 'MEDIA-NOTICE.txt',
        source: readFileSync(new URL('./src/beta/MEDIA-NOTICE.txt', import.meta.url)) })
    },
  }],
  worker: { plugins: () => [thirdPartyNotices({ emit: false })] },
  publicDir: false,
  // Set where the speech model is left out, so no mode can offer captions this build can't make.
  define: {
    'import.meta.env.VITE_SPEECH': JSON.stringify(speech ? 'on' : 'off'),
    'import.meta.env.VITE_ACCOUNTS': JSON.stringify(accounts ? 'on' : 'off'),
  },
  resolve: {
    alias: [
      plainSpeechRuntime,
      { find: /^\.\.\/features\/quickEditor\/Dropzone$/, replacement: entry(mode === 'desktop' ? 'DesktopDropzone.tsx' : 'LocalDropzone.tsx') },
      { find: /^\.\.\/features\/quickEditor\/sampleClip$/, replacement: entry('offline.ts') },
      ...(speech ? [] : [{ find: /^\.\.\/features\/quickEditor\/autoCaptions$/, replacement: entry('offline.ts') }]),
    ],
  },
  build: { outDir: 'dist-local', rollupOptions: { input: './editor.html' } },
  }
})
