import type { CSSProperties, ReactNode } from 'react';

/** Equal-width buttons with one sliding indicator under the chosen one. */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  size = 'md',
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string; title?: string }>;
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
}) {
  const index = options.findIndex((option) => option.value === value);
  const style = {
    '--qe-seg-count': options.length,
    '--qe-seg-index': Math.max(0, index),
  } as CSSProperties;
  return (
    <div
      className="qe-seg"
      data-size={size}
      data-empty={index < 0 ? 'true' : undefined}
      role="group"
      aria-label={label}
      style={style}
    >
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          className="qe-seg__btn"
          aria-pressed={option.value === value}
          title={option.title}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Section({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="qe-section">
      <div className="qe-section__head">
        <h2 className="qe-section__title">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Label left, reading right, the range under them. */
export function Fader({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '%',
  format,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  format?: (value: number) => string;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="qe-fader" data-disabled={disabled ? 'true' : undefined}>
      <span className="qe-fader__label">{label}</span>
      <output className="qe-fader__value">{format ? format(value) : `${value}${unit}`}</output>
      <input
        type="range"
        className="qe-fader__input"
        aria-label={label}
        aria-valuetext={format ? format(value) : `${value}${unit}`}
        style={{ '--qe-fill': `${max > min ? ((value - min) / (max - min)) * 100 : 0}%` } as CSSProperties}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="qe-toggle" data-disabled={disabled ? 'true' : undefined}>
      <input
        type="checkbox"
        className="qe-toggle__input"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="qe-toggle__text">
        <span>{label}</span>
        {hint ? <span className="qe-toggle__hint">{hint}</span> : null}
      </span>
    </label>
  );
}

// Clip Deck line icons, drawn on a 24 grid with a round 1.9 stroke.
const ICON_PATHS = {
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  pause: <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />,
  zoom: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.6-4.6M10.5 7.5v6M7.5 10.5h6" />
    </>
  ),
  freeze: <path d="M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6M9 4l3 2.5L15 4M9 20l3-2.5 3 2.5" />,
  boom: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </>
  ),
  split: (
    <>
      <circle cx="6" cy="6" r="2.8" />
      <circle cx="6" cy="18" r="2.8" />
      <path d="M8.2 7.7 20 18M8.2 16.3 20 6" />
    </>
  ),
  speed: (
    <>
      <path d="M4.5 16.5a8 8 0 1 1 15 0" />
      <path d="m12 13 4-5" />
      <circle cx="12" cy="13.5" r="1.2" />
    </>
  ),
  zap: <path d="M13 2.5 4.5 13.5H11l-1 8 8.5-11H12z" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  down: <path d="m6 9 6 6 6-6" />,
  up: <path d="m6 15 6-6 6 6" />,
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  redo: (
    <>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </>
  ),
  download: <path d="M12 3.5v12M7 10.5l5 5 5-5M4.5 20.5h15" />,
  upload: <path d="M12 20.5v-12M7 13.5l5-5 5 5M4.5 3.5h15" />,
  pulse: <path d="M2.5 12h4l2.5-6 4 13 3-9 1.5 2h4" />,
  move: <path d="M12 19V5M6 11l6-6 6 6" />,
} as const;

export type DeckIconName = keyof typeof ICON_PATHS;

export function DeckIcon({ name, filled = false }: { name: DeckIconName; filled?: boolean }) {
  return (
    <svg className="cd-ico" data-filled={filled ? 'true' : undefined} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}

/** An on/off row: the switch is the control, the words are its name. */
export function SwitchRow({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = `cd-sw-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="cd-row">
      <span className="cd-row__text">
        <b id={id}>{label}</b>
        <small id={`${id}-hint`}>{hint}</small>
      </span>
      <button
        type="button"
        className="cd-switch"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        aria-describedby={`${id}-hint`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}
