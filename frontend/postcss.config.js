import { fileURLToPath } from 'node:url'

export default {
  plugins: {
    // Named by path: Tailwind otherwise looks in the folder the command runs from.
    tailwindcss: { config: fileURLToPath(new URL('./tailwind.config.js', import.meta.url)) },
    autoprefixer: {},
  },
}
