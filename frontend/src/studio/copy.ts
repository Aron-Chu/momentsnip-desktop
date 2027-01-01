import { editSource, isExpired, keepEditsMs, restoreSavedEdit, toSavedEdit, type SavedEdit, type StoredEdit } from '../features/quickEditor/editStore.js';
import { valid, type Drafts } from './postDrafts.js';

/**
 * A copy of every edit as one file the person keeps: the edits and their post words, never the videos,
 * their pictures or where they are on the computer.
 */
const KIND = 'tiltup-edits';
type Copy = { kind: typeof KIND; version: 1; savedAt: string; edits: SavedEdit[]; posts: Drafts };

export function packCopy(edits: readonly StoredEdit[], drafts: Drafts, now: Date): string {
  const keys = new Set(edits.map((e) => e.key));
  const copy: Copy = {
    kind: KIND, version: 1, savedAt: now.toISOString(),
    edits: edits.map(({ revision: _, ...edit }) => edit),
    posts: Object.fromEntries(Object.entries(drafts).filter(([key]) => keys.has(key))),
  };
  return JSON.stringify(copy);
}

/** What a copy holds, checked piece by piece. null when it isn't one of Tiltup's. `bad` counts edits that can't be used here. */
export function readCopy(text: string, now: number, keep = keepEditsMs()): { edits: SavedEdit[]; posts: Drafts; bad: number } | null {
  let copy: Partial<Copy> | null;
  try { copy = JSON.parse(text) as Partial<Copy> | null; } catch { return null; }
  if (copy?.kind !== KIND || !Array.isArray(copy.edits)) return null;
  const edits: SavedEdit[] = [];
  let bad = 0;
  for (const edit of copy.edits as Array<SavedEdit | null>) {
    const source = typeof edit?.key === 'string' ? editSource(edit.key) : null;
    const opened = edit && source && restoreSavedEdit(edit, source.duration);
    if (!edit || !opened) { bad += 1; continue; }
    // One older than edits are kept for would be gone again at once, so its time starts over.
    const savedAt = isExpired(edit, now, keep) || edit.savedAt > now ? now : edit.savedAt;
    edits.push({ ...toSavedEdit(edit.key, opened.state, opened.wall, savedAt, edit.recipe), hadMusic: edit.hadMusic === true });
  }
  const posts: Drafts = Object.create(null) as Drafts;
  for (const [key, row] of Object.entries(copy.posts ?? {})) {
    if (row && valid(row, Number.NEGATIVE_INFINITY)) posts[key] = { post: row.post, at: row.at <= now - keep || row.at > now ? now : row.at };
  }
  return { edits, posts, bad };
}
