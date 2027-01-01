import { fileURLToPath } from 'node:url'
import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'

/**
 * A finger leaves :hover on whatever it last touched, so a tapped button keeps its hover colour.
 * Every hover style is only for something that can hover. Focus and pressed styles beside it stay for everybody.
 */
const hoverOnlyWhereItCan = {
  postcssPlugin: 'hover-only-where-it-can',
  OnceExit(root, { AtRule }) {
    root.walkRules(/:hover/, (rule) => {
      const hover = rule.selectors.filter((s) => s.includes(':hover'))
      const rest = rule.selectors.filter((s) => !s.includes(':hover'))
      // One selector for hover and focus together, like :is(:hover, :focus-visible), keeps its other half.
      for (const s of hover) if (/:is\([^)]*:hover/.test(s)) rest.push(s.replace(/:hover\s*,\s*/, ''))
      if (rest.length) rule.cloneBefore({ selectors: rest })
      rule.selectors = hover
      const media = new AtRule({ name: 'media', params: '(hover: hover)', source: rule.source })
      rule.replaceWith(media)
      media.append(rule)
    })
  },
}

export default {
  plugins: [
    // Named by path: Tailwind otherwise looks in the folder the command runs from.
    tailwindcss({ config: fileURLToPath(new URL('./tailwind.config.js', import.meta.url)) }),
    autoprefixer(),
    hoverOnlyWhereItCan,
  ],
}
