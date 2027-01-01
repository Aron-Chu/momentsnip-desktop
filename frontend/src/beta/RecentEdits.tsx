import { useCallback, useEffect, useRef, useState } from 'react';
import { editStore, listEdits, matchEditSource, type EditSummary } from '../features/quickEditor/editStore';
import { stageClock } from '../features/quickEditor/stageFrame';
import { exampleId, loadExample } from './localExample';
import './recent.css';

type Entry = Omit<EditSummary, 'sourceId' | 'duration'> & { duration: string; example: boolean };

async function readProjects(): Promise<Entry[] | null> {
  const edits = await listEdits();
  return edits?.map(({ sourceId, duration, ...summary }) => ({
    ...summary,
    example: import.meta.env.MODE === 'beta' && sourceId === exampleId,
    duration: stageClock(duration),
  })) ?? null;
}

const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function RecentEdits({ open }: { open: (file: File) => void }) {
  const [entries, setEntries] = useState<Entry[] | null>([]);
  const [expanded, setExpanded] = useState(new URLSearchParams(location.search).has('projects'));
  const [query, setQuery] = useState('');
  const [aspect, setAspect] = useState('');
  const [limit, setLimit] = useState(12);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const selection = useRef<Entry | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const check = useRef<AbortController | null>(null);
  const refreshId = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++refreshId.current;
    const rows = await readProjects().catch(() => null);
    if (id === refreshId.current) setEntries(rows);
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('tiltup:edits-cleared', refresh);
    return () => {
      ++refreshId.current;
      check.current?.abort();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('tiltup:edits-cleared', refresh);
    };
  }, [refresh]);

  async function resume(row: Entry, original?: File) {
    check.current?.abort();
    const task = new AbortController();
    check.current = task;
    setBusy(true);
    setMessage(row.example ? 'Opening the example…' : 'Checking the original…');
    try {
      const file = original ?? (import.meta.env.MODE === 'beta' && row.example ? await loadExample(task.signal) : null);
      if (!file || task.signal.aborted) return;
      const matches = await matchEditSource(file, row.key, task.signal, row.revision);
      if (task.signal.aborted) return;
      if (!matches) {
        setMessage(row.example ? 'The example has changed. Your edits are still here.' :
          'Choose the same video you started with. A renamed copy works. A different cut does not.');
        return;
      }
      const current = await editStore.load(row.key);
      if (task.signal.aborted) return;
      if (!current || current.revision !== row.revision) {
        setMessage('This project changed in another tab or expired. Check the list and try again.');
        void refresh();
        return;
      }
      setMessage('');
      open(file);
    } catch {
      if (!task.signal.aborted) setMessage(row.example ? 'The example didn’t load. Try again.' : 'Couldn’t read this video. Choose the original again.');
    } finally {
      if (!task.signal.aborted) setBusy(false);
    }
  }

  async function remove(row: Entry) {
    if (!window.confirm('Delete the saved edit for “' + row.name + '”? Your original and exports will stay. This cannot be undone.')) return;
    setBusy(true);
    try {
      const ok = await editStore.remove({ key: row.key, revision: row.revision });
      setMessage(ok ? 'Saved edit deleted.' : 'Couldn’t delete this edit. Check for changes in another tab.');
      await refresh();
    } catch {
      setMessage('Couldn’t delete the edit. Check your storage settings and try again.');
    } finally { setBusy(false); }
  }

  if (!entries) return <p className="tu-failure" role="status">Saved edits are unavailable. Check this browser’s storage settings before making changes.</p>;
  if (!entries.length) return message ? <p role="status" className="tu-failure">{message}</p> : null;
  const filtering = expanded && entries.length > 1;
  const needle = query.trim().toLocaleLowerCase();
  const shown = filtering ? entries.filter(row => (!aspect || row.aspect === aspect)
    && row.name.toLocaleLowerCase().includes(needle)) : entries.slice(0, 1);
  function firstPage() { setLimit(12); setMessage(''); }
  function clearFilters() { setQuery(''); setAspect(''); firstPage(); }
  return (
    <section className="tu-recent" id="projects" aria-labelledby="project-heading">
      <div className="tu-recent-head">
        <h2 id="project-heading">Recent edits</h2>
        {entries.length > 1 && <button type="button" aria-controls="project-list" aria-expanded={expanded}
          onClick={() => { clearFilters(); setExpanded(v => !v); }}>{expanded ? 'Show latest' : 'All projects (' + entries.length + ')'}</button>}
      </div>
      {filtering && <div className="tu-project-tools">
        <input type="search" aria-label="Search saved edits" placeholder="Search by filename" autoComplete="off" spellCheck={false}
          value={query} maxLength={220} onChange={event => { setQuery(event.currentTarget.value); firstPage(); }} />
        <select aria-label="Output shape" value={aspect} onChange={event => { setAspect(event.currentTarget.value); firstPage(); }}>
          <option value="">All shapes</option><option value="9:16">Vertical</option>
          <option value="1:1">Square</option><option value="16:9">Landscape</option>
        </select>
      </div>}
      <ul id="project-list" aria-label="Saved projects">
        {!shown.length && <li><span className="tu-entry">No matching edits.</span>
          <button type="button" onClick={clearFilters}>Clear filters</button></li>}
        {shown.slice(0, limit).map(row => (
          <li key={row.key}>
            <div className="tu-entry">
              <strong><bdi title={row.name}>{row.name}</bdi></strong>
              <small>{row.aspect} · {row.duration} · {row.cuts} {row.cuts === 1 ? 'part' : 'parts'} · {stamp.format(row.savedAt)}</small>
            </div>
            <button type="button" className="tu-relink" disabled={busy}
              aria-label={(row.example ? 'Resume example ' : 'Choose original for ') + row.name} onClick={() => {
                if (row.example) { void resume(row); return; }
                setMessage('');
                selection.current = row;
                input.current?.click();
              }}>{row.example ? 'Resume example' : 'Choose original'}</button>
            <button type="button" className="tu-remove" disabled={busy} title="Delete saved edit"
              aria-label={'Delete saved edit for ' + row.name} onClick={() => void remove(row)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7"/>
              </svg>
            </button>
          </li>
        ))}
      </ul>
      {shown.length > limit && <button type="button" onClick={() => {
        setLimit(limit + 12);
        requestAnimationFrame(() => document.querySelectorAll<HTMLButtonElement>('#project-list .tu-relink')[limit]?.focus());
      }}>Show more edits ({shown.length - limit} left)</button>}
      <input hidden ref={input} aria-label="Choose original video" type="file" accept="video/*"
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          const row = selection.current;
          selection.current = null;
          if (row && file) void resume(row, file);
        }} />
      <p role="status">{message || ('Resume edits in this browser for 30 days after your last change.' +
        (entries.some(e => !e.example) ? ' Choose the original video to reopen a project.' : ''))}</p>
    </section>
  );
}
