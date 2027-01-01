/**
 * The words that go with a clip, and when it goes out. Everything here is worked out on the
 * device from the clip's own captions and file name. Limits come from each site's own documents,
 * read on 24 December 2026.
 */

export type SiteId = 'youtube' | 'tiktok' | 'instagram' | 'facebook';

export type Site = {
  id: SiteId;
  name: string;
  /** 0 when the site has no separate title. */
  titleMax: number;
  captionMax: number;
  tagsMax: number;
  minSeconds: number;
  maxSeconds: number;
  /** What the length rule means on this site. */
  lengthNote: string;
};

export const SITES: readonly Site[] = [
  { id: 'youtube', name: 'YouTube Shorts', titleMax: 100, captionMax: 5000, tagsMax: 15, minSeconds: 1, maxSeconds: 180, lengthNote: 'Over 3 minutes it posts as a normal video, not a Short.' },
  { id: 'tiktok', name: 'TikTok', titleMax: 0, captionMax: 2200, tagsMax: 5, minSeconds: 3, maxSeconds: 600, lengthNote: 'TikTok sets the longest length per account.' },
  { id: 'instagram', name: 'Instagram Reels', titleMax: 0, captionMax: 2200, tagsMax: 30, minSeconds: 3, maxSeconds: 900, lengthNote: 'Reels run from 3 seconds to 15 minutes.' },
  { id: 'facebook', name: 'Facebook Reels', titleMax: 0, captionMax: 2200, tagsMax: 30, minSeconds: 3, maxSeconds: 90, lengthNote: 'Page Reels run from 3 to 90 seconds.' },
];

export const site = (id: SiteId): Site => SITES.find((s) => s.id === id)!;

/** One decimal, or as many as it takes to stay on the right side of every site's limits: 90.005 never reads as 90.0. */
export function secondsText(seconds: number): string {
  const limits = SITES.flatMap((s) => [s.minSeconds, s.maxSeconds]);
  for (let places = 1; places < 6; places++) {
    const text = seconds.toFixed(places);
    if (limits.every((limit) => Math.sign(Number(text) - limit) === Math.sign(seconds - limit))) return text;
  }
  return seconds.toFixed(6);
}

export type PostText = { title: string; caption: string; tags: string[] };

const STOP = new Set((
  'about above after again also always another around away back because been before being below between both came cant come could didnt does doing dont down each even ever every from gets getting give goes going gonna gotta have having here himself into isnt itself just keep know last less like literally little look looks made make many maybe might more most much must never okay only other over please really right said same says shall should some something still such sure take than that thats their them then there these they thing things think this those though through time took under until upon very want wanted wants well were what whats when where which while will with without wont would yeah your youre clip clips video videos final copy edit edited export exported screen recording untitled'
).split(' '));

const cap = (s: string): string => (s ? s[0].toLocaleUpperCase() + s.slice(1) : s);
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A file name as a person would say it: no extension, dates, ids or separators. */
export function nameToTitle(fileName: string): string {
  const words = fileName
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\b\d{4} ?\d{2} ?\d{2}\b/g, ' ')
    .replace(/\b(?=[a-z]*\d)[a-z\d]{8,}\b/gi, ' ')
    .replace(/\(\d+\)/g, ' ')
    .replace(/\b(?:1080p?|720p?|1440p?|2160p?|4k|60fps|30fps|x264|h264|final|copy|export|edit)\b/gi, ' ');
  return cap(squash(words));
}

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** The lines most like a headline, best first: short, with some feeling in them, and early when two tie. */
export function titleIdeas(lines: readonly string[], most = 3): string[] {
  const scored = new Map<string, number>();
  lines.forEach((raw, i) => {
    const line = squash(raw);
    const n = wordCount(line);
    if (n < 3 || n > 14 || line.includes('*')) return;
    let score = 4 - Math.abs(n - 7) * 0.35;
    if (/[!?]$/.test(line)) score += 2;
    if (/\d/.test(line)) score += 0.5;
    score -= (i / Math.max(1, lines.length)) * 0.8;
    if (score > 0 && score > (scored.get(line) ?? 0)) scored.set(line, score);
  });
  return [...scored].sort((a, b) => b[1] - a[1]).slice(0, most).map(([line]) => cap(line));
}
export const bestLine = (lines: readonly string[]): string => titleIdeas(lines, 1)[0] ?? '';

/** Words said more than once come first, then the ones in the clip's name. Never a guess at a topic. */
export function findTags(name: string, lines: readonly string[], most = 4): string[] {
  const seen = new Map<string, number>();
  const add = (text: string, weight: number) => {
    for (const w of text.toLocaleLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) continue;
      seen.set(w, (seen.get(w) ?? 0) + weight);
    }
  };
  // One word is often just what the file was called, so it has to be said in the clip as well.
  const title = nameToTitle(name);
  add(title, wordCount(title) > 1 ? 1.5 : 0.5);
  for (const line of lines) if (!line.includes('*')) add(line, 1);
  return [...seen].filter(([, n]) => n >= 1.5).sort((a, b) => b[1] - a[1]).slice(0, most).map(([w]) => w);
}

/** A first draft of the title, the caption and the hashtags. The person always gets to change it. */
export function writePost(name: string, lines: readonly string[], headline = ''): PostText {
  const title = squash(headline) || bestLine(lines) || nameToTitle(name) || 'New clip';
  return { title, caption: '', tags: findTags(name, lines) };
}

export const cleanTag = (raw: string): string => raw.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');

/** Exactly what would be sent to one site: what you copy is what is posted. */
export function textFor(id: SiteId, post: PostText): { title: string; caption: string } {
  const s = site(id);
  const tags = post.tags.map(cleanTag).filter(Boolean);
  if (id === 'youtube' && !tags.some((t) => t.toLowerCase() === 'shorts')) tags.push('shorts');
  const hash = tags.slice(0, s.tagsMax).map((t) => `#${t}`).join(' ');
  const body = squashLines(post.caption);
  // A site with no title of its own gets it as the first line. Said once is enough.
  const title = squash(post.title);
  const caption = [s.titleMax || squash(body).startsWith(title) ? '' : title, s.titleMax && body === title ? '' : body, hash].filter(Boolean).join('\n\n');
  return { title: s.titleMax ? squash(post.title) : '', caption };
}

const squashLines = (s: string): string => s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

export type Problem = { site: SiteId; text: string };

/** What a site would refuse or change. Text is never shortened behind the person's back. */
export function postProblems(id: SiteId, post: PostText, seconds: number): Problem[] {
  const s = site(id);
  const t = textFor(id, post);
  const out: Problem[] = [];
  const say = (text: string) => out.push({ site: id, text });
  if (s.titleMax && !t.title) say('Add a title.');
  if (t.title.length > s.titleMax && s.titleMax) say(`The title is ${t.title.length - s.titleMax} characters too long.`);
  if (t.caption.length > s.captionMax) say(`The caption is ${t.caption.length - s.captionMax} characters too long.`);
  if (id === 'youtube' && /[<>]/.test(t.title + t.caption)) say('YouTube doesn’t accept < or > in the text.');
  if (post.tags.filter((x) => cleanTag(x)).length > s.tagsMax) say(`Only the first ${s.tagsMax} hashtags are used here.`);
  if (seconds < s.minSeconds) say(`${s.name} needs at least ${s.minSeconds} seconds.`);
  if (seconds > s.maxSeconds) say(`${secondsText(seconds)} seconds is over the ${s.maxSeconds}-second limit for ${s.name}. ${s.lengthNote}`);
  return out;
}

/* ---------- When ---------- */

/** Minutes since midnight, on one day of the week (0 is Sunday), in the person's own time. */
export type Slot = { day: number; minutes: number };

/** The next free time in the person's own week, at least `lead` minutes away. */
export function nextSlot(slots: readonly Slot[], taken: readonly number[], now: Date, lead = 15): Date | null {
  if (!slots.length) return null;
  const from = now.getTime() + lead * 60_000;
  const used = new Set(taken.map((t) => Math.floor(t / 60_000)));
  const sorted = [...slots].sort((a, b) => a.minutes - b.minutes);
  for (let ahead = 0; ahead < 7 * 9; ahead += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    for (const slot of sorted) {
      if (slot.day !== day.getDay()) continue;
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, slot.minutes);
      if (at.getTime() >= from && !used.has(Math.floor(at.getTime() / 60_000))) return at;
    }
  }
  return null;
}
