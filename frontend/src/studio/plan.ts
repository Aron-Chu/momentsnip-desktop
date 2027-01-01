import type { SiteId, Slot } from './post.js';

/** Posts the person means to make, and the times they like. Kept in this browser only. */
export type Planned = { id: string; at: number; title: string; sites: SiteId[] };
export type Plan = { slots: Slot[]; posts: Planned[] };

const KEY = 'tiltup.plan.v1';
const EMPTY: Plan = { slots: [], posts: [] };
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export function readPlan(raw: string | null, now: number): Plan {
  try {
    const got = JSON.parse(raw ?? '') as Partial<Plan>;
    const slots = (Array.isArray(got.slots) ? got.slots : [])
      .filter((s) => Number.isInteger(s?.day) && s.day >= 0 && s.day < 7 && Number.isInteger(s.minutes) && s.minutes >= 0 && s.minutes < 1440)
      .slice(0, 28).map(({ day, minutes }) => ({ day, minutes }));
    // A day after its time, a plan has done its job.
    const posts = (Array.isArray(got.posts) ? got.posts : [])
      .filter((p) => typeof p?.id === 'string' && Number.isFinite(p.at) && p.at > now - 86_400_000 && typeof p.title === 'string' && Array.isArray(p.sites))
      .slice(0, 100);
    return { slots, posts };
  } catch {
    return EMPTY;
  }
}
export function loadPlan(): Plan {
  try { return readPlan(localStorage.getItem(KEY), Date.now()); } catch { return EMPTY; }
}
/** False when the browser won't keep it. */
export function savePlan(plan: Plan): boolean {
  try { localStorage.setItem(KEY, JSON.stringify(plan)); return true; } catch { return false; }
}

export const slotTime = (minutes: number): string => new Date(2026, 0, 1, 0, minutes).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export const sayWhen = (at: number): string => new Date(at).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const text = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
const stamp = (at: number): string => new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
/** Calendar lines are at most 75 bytes; longer ones carry on after a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = '';
  let size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > 73) { out.push(part); part = ' '; size = 1; }
    part += ch;
    size += n;
  }
  return [...out, part].join('\r\n');
}

/** A calendar entry that rings when it's time to post, with the words ready to paste. */
export function reminder(post: Planned, words: string, now: number): string {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tiltup//Post reminder//EN', 'BEGIN:VEVENT',
    `UID:${post.id}@tiltup.local`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(post.at)}`, 'DURATION:PT15M',
    `SUMMARY:${text(`Post: ${post.title}`)}`, `DESCRIPTION:${text(words)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0M', `DESCRIPTION:${text(`Post: ${post.title}`)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}
