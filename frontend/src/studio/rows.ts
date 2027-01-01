import { useCallback, useEffect, useRef, useState } from 'react';
import { listEdits, type EditSummary } from '../features/quickEditor/editStore';
import { inDesktop } from '../features/quickEditor/here';
import { totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model';
import { heldFile, letGo } from './arrive';
import { needsOf, printOf, statusOf, type Edit, type Facts, type Made, type Status } from './batch';
import type { CheckRow } from './checks';
import { forget } from './saveQueue';
import { clearShelf, handleIs, offShelf, readShelf, trimShelf, type ShelfRow } from './shelf';

export type Example = { id: string; name: string; load: (signal: AbortSignal) => Promise<File>; still: string; film: string; focus: number; by: string; source: string };

/** A saved edit with its pictures and where it stands. */
export type ClipRow = EditSummary & {
  shelf: ShelfRow | null; wide: string | null; tall: string | null;
  size: { w: number; h: number }; hadMusic: boolean; color: QuickEditorState['colorLook'];
  print: string; needs: CheckRow[]; found: boolean; status: Status;
  facts?: Facts; okd?: string; made?: Made[];
  /** Newest first on the wall. It keeps its place when the edit changes. */
  added: number;
};

export const bare = (name: string): string => name.replace(/\.[^.]+$/, '');

/** The open clip as it is on screen this moment, which can be ahead of what is stored. */
export function asOpen(row: ClipRow, edit: Edit): ClipRow {
  const now = { ...row, aspect: edit.state.aspect, color: edit.state.colorLook, duration: totalOutputDuration(edit.state), found: true, print: printOf(edit.state), needs: needsOf(edit, row.size, row.facts, row.hadMusic) };
  return { ...now, status: statusOf(now) };
}

type Pics = { drawn: number | undefined; wide: string | null; tall: string | null };
const free = (p: Pics) => { if (p.wide) URL.revokeObjectURL(p.wide); if (p.tall) URL.revokeObjectURL(p.tall); };

/** The saved edits, newest change first. `null` means this browser won't show them. */
export function useClips(examples: readonly Example[]): { rows: ClipRow[] | null; /** They have been looked for. */ ready: boolean; refresh: () => Promise<void> } {
  const [rows, setRows] = useState<ClipRow[] | null>([]);
  const [ready, setReady] = useState(false);
  const turn = useRef(0);
  const pics = useRef(new Map<string, Pics>());
  const known = useRef(examples);
  known.current = examples;

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    const shelf = await readShelf();
    const edits = await listEdits(({ key, state, wall, hadMusic, size }) => ({ print: printOf(state), needs: needsOf({ state, wall }, size, shelf.get(key)?.facts, hadMusic), size, hadMusic, color: state.colorLook })).catch(() => null);
    const here = new Map(await Promise.all((edits ?? []).map(async (e) => {
      const row = shelf.get(e.key);
      return [e.key, Boolean(heldFile(e.key)) || known.current.some((x) => x.id === e.sourceId) || Boolean(inDesktop && row?.origin) || (await handleIs(row?.handle)) !== 'gone'] as const;
    })));
    if (mine !== turn.current) return;
    setReady(true);
    if (!edits) { setRows(null); return; }
    const old = pics.current;
    pics.current = new Map();
    setRows(edits.map(({ look, ...e }): ClipRow => {
      const row = shelf.get(e.key) ?? null;
      // The same picture keeps its address, so nothing blinks when something else about the clip changes.
      const had = old.get(e.key);
      const same = had && had.drawn === row?.drawn && Boolean(had.wide) === Boolean(row?.wide) && Boolean(had.tall) === Boolean(row?.tall);
      const pic = same ? had : { drawn: row?.drawn, wide: row?.wide ? URL.createObjectURL(row.wide) : null, tall: row?.tall ? URL.createObjectURL(row.tall) : null };
      pics.current.set(e.key, pic);
      const standing = { ...look, found: here.get(e.key) ?? false, okd: row?.okd, made: row?.made };
      return { ...e, ...standing, facts: row?.facts, shelf: row, wide: pic.wide, tall: pic.tall, status: statusOf(standing), added: row?.added ?? e.savedAt };
    }));
    const kept = new Set([...pics.current.values()]);
    window.setTimeout(() => old.forEach((p) => { if (!kept.has(p)) free(p); }), 1000);
    void trimShelf(new Set(edits.map((e) => e.key)));
  }, []);

  useEffect(() => {
    const again = () => void refresh();
    const cleared = () => { letGo(); forget(); void clearShelf().then(refresh); };
    const removed = (e: Event) => { const key = (e as CustomEvent<string>).detail; letGo(key); forget(key); void offShelf(key).then(refresh); };
    again();
    window.addEventListener('focus', again);
    window.addEventListener('tiltup:edits-cleared', cleared);
    window.addEventListener('tiltup:edit-removed', removed);
    return () => {
      turn.current += 1;
      pics.current.forEach(free);
      pics.current.clear();
      window.removeEventListener('focus', again);
      window.removeEventListener('tiltup:edits-cleared', cleared);
      window.removeEventListener('tiltup:edit-removed', removed);
    };
  }, [refresh]);
  return { rows, ready, refresh };
}
