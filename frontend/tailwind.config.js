export default {
  // Paths resolve from this file, so a dev server started outside frontend/ still finds the classes.
  content: { relative: true, files: ['./editor.html', './src/**/*.{ts,tsx}'] },
  theme: {
    extend: {
      // Timecodes, IDs and stamps share the booth mono (tokens.css).
      fontFamily: {
        mono: ['var(--rf-font-mono)'],
      },
    },
  },
  plugins: [],
}
