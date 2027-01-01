/** The Stage's line icons, drawn on a 24 grid. Decorative: the control beside or around one names it. */
const PATHS = {
  projects: <path d="M3 7V5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18"/>,
  templates: <><rect x="3" y="3" width="7" height="18" rx="1.7"/><rect x="14" y="3" width="7" height="8" rx="1.7"/><rect x="14" y="15" width="7" height="6" rx="1.7"/></>,
  film: <><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M7 5v14m10-14v14M2 10h5m-5 4h5m10-4h5m-5 4h5"/></>,
  whole: (
    <>
      <rect x="5" y="2" width="14" height="20" rx="3" />
      <rect x="5" y="8" width="14" height="8" rx=".8" fill="currentColor" stroke="none" />
    </>
  ),
  crop: (
    <>
      <path d="M4 8V4h5m6 0h5v4m0 8v4h-5m-6 0H4v-4" />
      <rect x="9" y="6" width="6" height="12" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  camera: (
    <>
      <rect x="5" y="2" width="14" height="20" rx="3" />
      <path d="M5 10h14" />
      <rect x="8" y="4" width="8" height="4" rx="1" stroke="none" fill="currentColor" />
    </>
  ),
  play: <path d="M6 4v16l14-8z" strokeWidth="2" fill="currentColor" />,
  pause: <path d="M8 5v14M16 5v14" strokeWidth="4" />,
  move: <path d="M2 12h20M6 8l-4 4 4 4m12-8 4 4-4 4" />,
  moveY: <path d="M12 2v20M8 6l4-4 4 4m-8 12 4 4 4-4" />,
  undo: <path d="M3 10h11a6 6 0 0 1 0 12h-3M8 5l-5 5 5 5" transform="translate(0 -2)" />,
  redo: <path d="M3 10h11a6 6 0 0 1 0 12h-3M8 5l-5 5 5 5" transform="translate(24 -2) scale(-1 1)" />,
  reset: <path d="M4 10a8 8 0 1 1 .7 7M4 4v6h6" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  expand: <path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5" />,
  backFrame: <path d="M5 5v14m14-14L9 12l10 7z" />,
  nextFrame: <path d="M19 5v14M5 5l10 7-10 7z" />,
  scissors: <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8 8l12 12M8 16 20 4" /></>,
  start: <path d="M5 5v14m13-14v14L8 12z" />,
  cc: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="3" />
      <path d="M10 10a2.5 3 0 1 0 0 4m8-4a2.5 3 0 1 0 0 4" />
    </>
  ),
  open: <path d="M12 20.5v-12M7 13.5l5-5 5 5M4.5 3.5h15" />,
  tools: <path d="M4 7h10m4 0h2M4 17h4m4 0h8M14 4v6M8 14v6" />,
  down: <path d="m6 9 6 6 6-6" />,
  save: <path d="M12 3.5v12M7 10.5l5 5 5-5M4.5 20.5h15" />,
  tick: <path d="m5 12 5 5 9-10" />,
} as const;

export type StageIconName = keyof typeof PATHS;

export function StageIcon({ name }: { name: StageIconName }) {
  return (
    <svg className="st-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
