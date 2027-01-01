import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { matches } from '../features/quickEditor/fx/catalog';
import { SuIcon, type IconName } from './icons';

/** One slip of the finger: a letter missing, extra, wrong or swapped with its neighbour. */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}
/** Only asked when nothing matches as typed. */
const slipped = (query: string, ...text: Array<string | undefined>) => {
  const hay = text.join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return query.toLowerCase().trim().split(/\s+/).every((word) => hay.some((h) => h === word || (word.length > 3 && nearly(word, h))));
};

export type Command = { id: string; name: string; kind: string; icon: IconName; words?: string; /** The shortcut that does the same. */ keys?: string; run: () => void };

/** Everything Tiltup can do, by name. The first rows are the ones worth seeing before you type. */
export default function Palette({ open, commands, onClose, onSay }: {
  open: boolean; commands: readonly Command[]; onClose: () => void;
  /** Carries out what was typed, where there is a clip to do it to. */
  onSay?: (words: string) => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const id = useId();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (open) return;
    if (el.open) el.close();
    // Cleared on the way out, so fast typing on the next open never lands on the last words.
    setQuery('');
    setAt(0);
  }, [open]);
  const rows = useMemo(() => {
    if (!open) return [];
    const typed = query.trim().toLowerCase();
    // What is called that comes before what only mentions it. The rest keep their order.
    const rank = (name: string) => (!typed || !name.includes(typed) ? 2 : name === typed ? 0 : name.startsWith(typed) ? 1 : 2);
    const by = (test: typeof matches) => commands.filter((c) => test(query, c.name, c.kind, c.words, c.keys && 'keyboard shortcuts help'))
      .map((c) => ({ c, at: rank(c.name.toLowerCase()) })).sort((a, b) => a.at - b.at).map(({ c }) => c).slice(0, 40);
    const exact = by(matches);
    const found = exact.length ? exact : by(slipped);
    const words = query.trim();
    // What was typed may be a request, not a name, so it can always be carried out as one.
    return onSay && words.length > 2 ? [...found, { id: 'say', name: `Do “${words}” to this video`, kind: 'Ask', icon: 'chat' as const, run: () => onSay(words) }] : found;
  }, [open, commands, query, onSay]);
  const on = Math.min(at, Math.max(0, rows.length - 1));
  useEffect(() => { document.getElementById(`${id}-${on}`)?.scrollIntoView({ block: 'nearest' }); }, [id, on]);
  const run = (row: Command | undefined) => { if (row) { onClose(); row.run(); } };
  return (
    <dialog ref={box} className="pal" aria-label="Search or do anything" onClose={onClose} onClick={(e) => { if (e.target === box.current) onClose(); }}>
      <label>
        <SuIcon name="search" />
        <input type="text" role="combobox" aria-expanded={rows.length > 0} aria-controls={id} aria-activedescendant={rows[on] ? `${id}-${on}` : undefined} aria-label="Search or do anything"
          autoComplete="off" spellCheck={false} placeholder="Search clips, effects, looks and settings" value={query}
          onChange={(e) => { setQuery(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (rows.length) setAt((on + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
            }
            if (e.key === 'Enter') { e.preventDefault(); run(rows[on]); }
          }} />
      </label>
      {rows.length ? (
        <ul id={id} role="listbox" aria-label="Results" tabIndex={-1}>
          {rows.map((row, i) => (
            <li key={row.id} id={`${id}-${i}`} role="option" aria-selected={i === on} onClick={() => run(row)}><SuIcon name={row.icon} /><span>{row.name}</span>{row.keys ? <kbd>{row.keys}</kbd> : null}{row.kind === 'Do' ? null : <em>{row.kind}</em>}</li>
          ))}
        </ul>
      ) : null}
      <p role="status" className={rows.length ? 'su-off' : undefined}>{!open ? '' : rows.length ? `${rows.length} ${rows.length === 1 ? 'result' : 'results'}` : onSay ? 'Nothing matches. Try a clip name or “layout”.' : 'Nothing matches yet. Effects, looks and tools show up here once a clip is open.'}</p>
    </dialog>
  );
}
