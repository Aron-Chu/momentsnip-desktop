import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { keepEditsMs } from '../features/quickEditor/editStore.js';
import { HERE, TAB } from '../features/quickEditor/here.js';
import type { PostText } from './post.js';

// One storage item per edit. A tab must never put back a different tab's old list.
const LEGACY = 'tiltup.post.v1';
const PREFIX = 'tiltup.post.v2:';
const UNSAVED = `Couldn’t save your post. Copy the text before closing this ${TAB}.`;
export type Draft = { post: PostText; at: number };
export type Drafts = Record<string, Draft>;

export function valid(value: Draft, cutoff: number): boolean {
  return Number.isFinite(value?.at) && value.at > cutoff && typeof value.post?.title === 'string'
    && typeof value.post.caption === 'string' && Array.isArray(value.post.tags)
    && value.post.tags.every((tag) => typeof tag === 'string');
}

function parse<T>(text: string | null): T | null {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/** Copy old drafts before removing the one shared item. A failed copy is retried on the next visit. */
export function loadDrafts(): Drafts {
  const drafts: Drafts = Object.create(null);
  const cutoff = Date.now() - keepEditsMs();
  try {
    const old = localStorage.getItem(LEGACY);
    for (const [key, row] of Object.entries(parse<Drafts>(old) ?? {})) {
      if (valid(row, cutoff)) drafts[key] = row;
    }
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue;
      const row = parse<Draft>(localStorage.getItem(name));
      if (row && valid(row, cutoff)) drafts[name.slice(PREFIX.length)] = row;
      else localStorage.removeItem(name);
    }
    if (old !== null) {
      for (const [key, row] of Object.entries(drafts)) {
        if (localStorage.getItem(PREFIX + key) === null) localStorage.setItem(PREFIX + key, JSON.stringify(row));
      }
      if (localStorage.getItem(LEGACY) === old) localStorage.removeItem(LEGACY);
    }
  } catch { /* Blocked storage or quota. Keep any readable drafts in memory. */ }
  return drafts;
}

function removeDrafts(key?: string) {
  if (key === undefined) {
    localStorage.removeItem(LEGACY);
    for (const name of Object.keys(localStorage)) if (name.startsWith(PREFIX)) localStorage.removeItem(name);
    return;
  }
  // A full store may have prevented migration. Don't let the old entry reappear.
  const old = parse<Drafts>(localStorage.getItem(LEGACY));
  if (old && Object.prototype.hasOwnProperty.call(old, key)) {
    delete old[key];
    if (Object.keys(old).length) localStorage.setItem(LEGACY, JSON.stringify(old));
    else localStorage.removeItem(LEGACY);
  }
  localStorage.removeItem(PREFIX + key);
}

/** Post words from a copy, for edits that had none. False when this browser had no room for some of them. */
export function bringBackDrafts(drafts: Drafts): boolean {
  let kept = true;
  for (const [key, row] of Object.entries(drafts)) {
    try { if (localStorage.getItem(PREFIX + key) === null) localStorage.setItem(PREFIX + key, JSON.stringify(row)); } catch { kept = false; }
  }
  window.dispatchEvent(new Event('tiltup:drafts-back'));
  return kept;
}

export function usePostDraft(file: File | null, key: string | undefined, tell: Dispatch<SetStateAction<string>>) {
  const [drafts, setDrafts] = useState<Drafts>({});
  const fileKey = file ? `${file.name}|${file.size}|${file.lastModified}` : '';
  const current = key ?? fileKey;

  useEffect(() => {
    setDrafts(loadDrafts());
    const changed = (e: StorageEvent) => {
      if (e.key === null || e.key === LEGACY) {
        setDrafts(loadDrafts());
        return;
      }
      if (!e.key.startsWith(PREFIX)) return;
      // A different clip's save must not replace a field being typed here, even at quota.
      const id = e.key.slice(PREFIX.length);
      let row: Draft | null;
      try { row = parse<Draft>(localStorage.getItem(e.key)); } catch { return; }
      const current = row && valid(row, Date.now() - keepEditsMs()) ? row : null;
      setDrafts((before) => {
        const next = { ...before };
        if (current) next[id] = current;
        else delete next[id];
        return next;
      });
    };
    const back = () => setDrafts(loadDrafts());
    window.addEventListener('storage', changed);
    window.addEventListener('tiltup:drafts-back', back);
    return () => { window.removeEventListener('storage', changed); window.removeEventListener('tiltup:drafts-back', back); };
  }, []);

  useEffect(() => {
    const deleted = (e: Event) => {
      const removed = (e as CustomEvent<string>).detail;
      try {
        removeDrafts(removed);
        if (removed && removed === key && fileKey) removeDrafts(fileKey);
      } catch { tell(removed ? `The edit is deleted, but its post text is still ${HERE}.` : `Your edits are deleted, but some post text is still ${HERE}.`); }
      setDrafts((before) => {
        if (!removed) return {};
        const next = { ...before };
        delete next[removed];
        if (removed === key) delete next[fileKey];
        return next;
      });
    };
    window.addEventListener('tiltup:edits-cleared', deleted);
    window.addEventListener('tiltup:edit-removed', deleted);
    return () => {
      window.removeEventListener('tiltup:edits-cleared', deleted);
      window.removeEventListener('tiltup:edit-removed', deleted);
    };
  }, [fileKey, key, tell]);

  // Early builds saved by file name until the content check finished. Move those words
  // to the verified edit key so a renamed original and a single deletion both work.
  useEffect(() => {
    if (!key || !fileKey || !drafts[fileKey]) return;
    const row = drafts[key] ?? drafts[fileKey];
    try {
      if (!drafts[key]) localStorage.setItem(PREFIX + key, JSON.stringify(row));
      removeDrafts(fileKey);
    } catch { return; }
    setDrafts((before) => {
      const next = { ...before, [key]: row };
      delete next[fileKey];
      return next;
    });
  }, [drafts, fileKey, key]);

  const save = (post: PostText | null) => {
    const row = post && { post, at: Date.now() };
    try {
      if (row) localStorage.setItem(PREFIX + current, JSON.stringify(row));
      else removeDrafts(current);
      // The warning goes once it is no longer true.
      tell((note) => (note === UNSAVED ? '' : note));
    } catch { tell(UNSAVED); }
    setDrafts((before) => {
      const next = { ...before };
      if (row) next[current] = row;
      else delete next[current];
      return next;
    });
  };
  return { draft: (drafts[current] ?? drafts[fileKey])?.post, save };
}
