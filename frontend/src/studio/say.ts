import { CAPTION_FONTS } from '../features/quickEditor/captionFonts.js';
import { cutQuietGaps, deadAirLeft } from '../features/quickEditor/deck.js';
import { applyFormat, focusCard, formatOfState, FORMATS, type FormatId, type WallState } from '../features/quickEditor/formats.js';
import {
  addHookTeaser, clamp, cutOutputRange, cutOutputRanges, cutParts, followFreezes, isHookSegment, nextEditorId, NEUTRAL_ADJUST, putAllBack, removeHookTeaser, retimeEditedLine,
  segmentOutputSpans, sourceRangeToOutputRanges, totalOutputDuration, typedCaption,
  type EditorEffect, type PictureAdjust, type QuickEditorState, type SilenceRegion, type VoiceFxId,
} from '../features/quickEditor/model.js';
import { EditRequestError, planPrompt } from '../features/quickEditor/promptPlan.js';
import { CAPTION_ROWS, COMBOS, FX, fxSpec, LOOK_ROWS, lookLabel, TRANSITION_ROWS, type ColorLook } from '../features/quickEditor/fx/catalog.js';
import { SOUND_ROWS, type SfxKind } from '../features/quickEditor/fx/sounds.js';
import { gamePan, visibleGameRect, withCamSplit, withGamePan } from '../features/quickEditor/stageFrame.js';
import { addCombo, addFx, comboSpec, keepAround, loudestNow, makeReady, willDo, withLoudZoom, zoomOnLoudest } from './ready.js';
import { request } from './request.js';
import type { Waits, Way } from './grammar.js';
import { cutAt, withPieces } from './steps.js';
import { agrees } from './sure.js';
import { ALL, ASIDE, AT_END, AT_START, atTime, clauses, isPlain, KEEP_SIDE, LOUD, plainWords, quoteWords, range, ranges, seconds, spelled } from './words.js';

export { clauses };
export type Found = { silences: SilenceRegion[]; loudest: number | null };
/** Something only the screen can do. It runs, or becomes a button beside the answer. 'offerSave' is a save with part of the request not done, so it waits for a press. */
export type Act = 'undo' | 'reset' | 'save' | 'offerSave' | 'post' | 'captions' | 'camera' | 'music' | 'sticker';
export type Said = {
  state: QuickEditorState; done: string[]; missed: string[]; act?: Act;
  /** Parts with words in them it doesn’t know. They wait for a yes, and this is what to say again with `sure` once it comes. */
  unsure?: string;
  /** Answers to its question: what a button says, and the whole request it stands for. */
  ways?: Way[];
  /** It asked something, and the next thing typed is read as the answer first. */
  waits?: Waits;
  /** What “no, the last 3 instead” came to: the whole request, and whether it is in place of the last one. */
  meant?: { text: string; instead: boolean };
  /** While it waits for a yes: the parts of the video that would change. */
  marks?: SilenceRegion[];
};
type Answer = { state: QuickEditorState; done: string | string[]; act?: Act; /** Tiltup’s own idea of better, so it’s shown before it’s done. */ guess?: true } | { miss: string; act?: Act; waits?: Waits; ways?: Way[] } | { act: Act };

type Ask = {
  /** As it was typed, and as it is read. */
  part: string; words: string; /** What it says in quotes. */ quote: string | null;
  state: QuickEditorState; wall: WallState; aspect: number; found: Found; at: number; total: number;
  /** It asks for the thing to go. */ off: boolean; /** It says “don’t”. */ not: boolean; /** It asks for nothing to happen. */ stay: boolean;
  /** Another part of it said to cut nothing. */ whole: boolean;
};

const did = (state: QuickEditorState, done: string | string[], act?: Act): Answer => ({ state, done, ...(act ? { act } : {}) });
const miss = (text: string, act?: Act): Answer => ({ miss: text, ...(act ? { act } : {}) });
const secs = (n: number): string => `${Number(n.toFixed(1))} s`;
const nothing = ({ part }: Ask): Answer => miss(`OK, “${part}”. That stays as it is.`);

/** “the top-left corner” */
const corner = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }): string => `the ${y + h / 2 < 0.5 ? 'top' : 'bottom'}-${x + w / 2 < 0.5 ? 'left' : 'right'} corner`;

/** The longest name the words contain, so “white flash cut” isn’t read as “flash”. */
function named<T>(words: string, rows: readonly T[], name: (row: T) => string): T | undefined {
  const plain = ` ${words.replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return [...rows].sort((a, b) => name(b).length - name(a).length)
    .find((row) => plain.includes(` ${name(row).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `));
}

/** How much more, or less: “a bit”, “a lot”, or neither. */
const much = (words: string): number => (/\b(?:a (?:bit|little|touch|tad)|slightly|tiny bit)\b|(?<!\b(?:the|this|that) (?:\w+ )?)\bbit\b/.test(words) ? 0.6 : /\b(?:a lot|much|way|super|very|far|max\w*|extra|tons?|loads)\b/.test(words) ? 1.8 : 1);

/** “Right before 12” says when it ends. “Before 12” could be any time until then. */
export const BEFORE = /\b(?:right|just|shortly|immediately|straight|directly) before\b/i;
/** Where in the video it goes. Said, or the playhead once somebody has moved it, or the loudest moment. */
function spot({ words, state, found, at, total }: Ask, seconds: number): { start: number; where: string } {
  const fit = (t: number) => clamp(t, 0, Math.max(0, total - seconds));
  // “Just before 12” ends there.
  const until = /\bbefore (?:the )?(\d+(?:\.\d+)?)\b/.exec(words);
  if (until) { const start = fit(Number(until[1]) - Math.max(seconds, 0.5)); return { start, where: `at ${secs(start)}` }; }
  const t = atTime(words);
  if (t !== null) return { start: fit(t), where: `at ${secs(fit(t))}` };
  if (AT_END.test(words)) return { start: fit(total - seconds), where: 'at the end' };
  if (AT_START.test(words)) return { start: 0, where: 'at the start' };
  const loud = loudestNow(state, found.loudest);
  const here = at > 0.05 && at < total - 0.05;
  if (loud !== null && /\bbefore\b/.test(words) && LOUD.test(words)) return { start: fit(loud - Math.max(seconds, 0.5)), where: 'just before the loudest moment' };
  if (loud !== null && (LOUD.test(words) || !here)) return { start: fit(loud), where: 'on the loudest moment' };
  return here ? { start: fit(at), where: `at ${secs(fit(at))}` } : { start: 0, where: 'at the start' };
}

/** Which part of the video a change is for, when a time says so: “from 4 to 6”, “the last 3 s”, “after 8”, “at 5”. */
function stretch(words: string, total: number): { from: number; to: number; where: string } | null {
  const end = (t: number) => Math.min(t, total);
  const run = /\b(first|last) (\d+(?:\.\d+)?) s\b/.exec(words);
  if (run) return { from: run[1] === 'first' ? 0 : Math.max(0, total - Number(run[2])), to: run[1] === 'first' ? end(Number(run[2])) : total, where: `for the ${run[1]} ${run[2]} s` };
  const span = range(words);
  if (span) return { from: span[0], to: end(span[1]), where: `from ${secs(span[0])} to ${secs(end(span[1]))}` };
  const until = /\b(?:before|until|till|up to) (?:the )?(\d+:[0-5]?\d(?:\.\d+)?|\d+(?:\.\d+)?)\b/.exec(words);
  if (until) { const t = seconds(until[1]); return { from: 0, to: end(t), where: `for the first ${secs(end(t))}` }; }
  const t = atTime(words);
  if (t !== null) return /\b(?:after|from|past)\b|\bon(?:wards?)?$/.test(words) || AT_END.test(words) ? { from: t, to: total, where: `from ${secs(t)} to the end` } : { from: t, to: end(t + 1.5), where: `at ${secs(t)}` };
  if (AT_END.test(words)) return { from: Math.max(0, total - 1.5), to: total, where: 'at the end' };
  if (AT_START.test(words)) return { from: 0, to: end(1.5), where: 'at the start' };
  return null;
}

/* ---------- How long it is, and which part ---------- */

/** The quiet goes first. With none left, a third goes, furthest from the loudest moment. */
function shorter(ask: Ask): Answer {
  const { state, found, total: long } = ask;
  // “It drags, but don’t trim anything” leaves the speed.
  if (ask.whole) return speed({ ...ask, words: 'speed it up a bit' }) ?? nothing(ask);
  const cut = (next: QuickEditorState) => (long - totalOutputDuration(next)).toFixed(1);
  const quiet = deadAirLeft(state, found.silences).seconds;
  if (quiet >= 0.3 && long - quiet >= 2) {
    const next = cutQuietGaps(state, found.silences);
    return did(next, `Cut ${cut(next)} s of quiet`);
  }
  if (long < 4) return miss(`It’s only ${long.toFixed(1)} s long already.`);
  const next = keepAround(state, found.loudest, (long * 2) / 3, found.silences);
  if (next === state) return miss('I couldn’t tell which part matters. Say a length, like “make it 10 seconds”.');
  return did(next, `Made it ${cut(next)} s shorter around the loudest moment`);
}

/** A length somebody asked for is that length, so it doesn't move to a pause. */
function toLength({ state, found, total: long }: Ask, seconds: number): Answer {
  if (seconds < 1) return miss('That’s too short to be a video. Try 5 seconds.');
  if (seconds >= long - 0.05) return miss(`It’s ${long.toFixed(1)} s long already.`);
  const around = keepAround(state, found.loudest, seconds, []);
  if (around !== state) return did(around, `Kept ${seconds} s around the loudest moment`);
  return did(cutOutputRange(state, seconds, long), `Kept the first ${seconds} s`);
}

const LENGTH_WORDS = new Set('make makes cut trim get keep shorten bring take it this that the a an clip video down to be about around roughly under below than less max maximum at most long only version for into should total length no more shorter short whole thing of exactly within set duration have is over up post edit result final longer too so be needs need needed has got gotta going want wants fit inside so that lasts last'.split(' '));
const PUT_UP = /\b(?:put|get|stick|throw|chuck|send) (?:it|this|that|the (?:clip|video)) (?:straight |right )?(?:up )?(?:on ?to|on|to) (?:my )?(?:youtube|yt|tik ?tok|instagram|insta|reels|shorts|snapchat|facebook|twitter)\b(?!.*\b(?:shape|size|format|ratio|mode|style|length|ready)\b)/;
const CUTS = /\b(?:cut|trim|remove|delete|take|chop|lop|yank|lose|drop|skip|rid|crop|shave|snip|ditch|clip|axe|shorten)\b/;

function trims(ask: Ask): Answer | null {
  const { words, state, total, off, not, stay, found } = ask;
  const cuts = CUTS.test(words) || /\bstart (?:it )?later\b/.test(words);
  const keeps = /\b(?:keep|only|use|leave|show)\b/.test(words) || /\b(?:trim|cut)(?: it| this| the (?:clip|video))?(?: down)? to\b|\btrim from\b|\bcut (?:it|this|the (?:clip|video)) from\b/.test(words) || /^trim\b/.test(words) && !/\bout\b/.test(words);
  const leaves = (from: number, to: number, done: string): Answer => {
    const [a, b] = [Math.max(0, from), Math.min(total, to)];
    if (b - a < 0.05) return miss(`The video is ${secs(total)} long. Say a time inside it.`);
    if (total - (b - a) < 0.5) return miss('That would leave nothing to watch.');
    return did(cutOutputRange(state, a, b), done);
  };
  const only = (from: number, to: number, done: string): Answer => {
    const [a, b] = [Math.max(0, from), Math.min(total, to)];
    const cut = [{ start: 0, end: a }, { start: b, end: total }].filter((r) => r.end - r.start > 0.01);
    return !cut.length ? miss(`It’s ${secs(total)} long already.`) : b - a < 0.5 ? miss('That would leave nothing to watch.') : did(cutOutputRanges(state, cut), done);
  };
  const drags = /\b(?:feels?|is|gets) (?:so |really |very |a bit |too )?slow\b/.test(words);
  const other = !drags && /\b(?:zoom|freeze|shake|glitch\w*|slow|speed|fast\w*|captions?|text|title|effect|sound|music|volume|mute|color|fade|flash|transition|silence|voice|radio|megaphone|echo|shake|half ?speed|double|\d+(?:\.\d+)?x)\b/.test(words);

  // “Trim the awkward pause at the beginning” is about that pause, not every one and not a second of talking.
  const hushed = /\b(?:silen(?:ce|t)|pauses?|quiet|gap|dead ?(?:air|space))\b/.test(words) && !/\b(?:pauses|silences|gaps|parts|bits|all|every)\b/.test(words);
  const near = AT_START.test(words) ? 'start' : AT_END.test(words) ? 'end' : null;
  const when = atTime(words);
  if (hushed && (cuts || off) && !not && !stay && !range(words) && (near || when !== null) && !/\b(?:mute|speed|fast\w*|slow\w*)\b/.test(words)) {
    const gap = found.silences.flatMap((s) => sourceRangeToOutputRanges(state, s.start, s.end))
      .find((g) => (when !== null ? g.start < when + 0.5 && g.end > when - 0.5 : near === 'start' ? g.start < 0.4 && g.end > 0.3 : g.end > total - 0.4 && g.start < total - 0.3));
    const where = when !== null ? `at ${secs(when)}` : `at the ${near}`;
    return gap ? leaves(gap.start, gap.end, `Cut ${secs(gap.end - gap.start)} of quiet ${where}`) : miss(`There’s no quiet ${where} to cut. “Cut the ${near === 'end' ? 'last' : 'first'} 2 seconds” takes out whatever is there.`);
  }

  if (!other) {
    const cutting = cuts && !not && !stay;
    const meantFor = /\b(?:should|must|has to|have to|needs? to|gotta) be (?:(?:like|about|around|under|only|maybe|max|roughly) )*(\d+(?:\.\d+)?) s\b/.exec(words);
    if (meantFor && !not) return toLength(ask, Number(meantFor[1]));
    const n = Number(/\b(\d+(?:\.\d+)?) s\b/.exec(words)?.[1] ?? 0);
    if (cutting && n && /\b(?:both ends|(?:each|either) (?:end|side)|both sides|the start and (?:the )?end)\b/.test(words)) return only(n, total - n, `Cut ${secs(n)} from the start and ${secs(n)} from the end`);
    if (cutting && n && /\b(?:the|out the) middle \d/.test(words)) return leaves((total - n) / 2, (total + n) / 2, `Cut the middle ${secs(n)}`);
    const half = /\b(first|last|second|front|back) half\b/.exec(words)?.[1];
    if (half && (cuts || keeps) && !not) {
      const front = /first|front/.test(half);
      return front === (keeps && !cuts) ? leaves(total / 2, total, 'Kept the first half') : leaves(0, total / 2, 'Kept the second half');
    }
    // “Trim a tiny bit off the end, like half a second” says how much.
    const bit = n && cutting && !/\b(?:first|last) \d/.test(words) && /\b(?:bit|little|tad|touch|some|sliver) (?:off|from|of)(?: of)?(?: the)? (start|beginning|front|intro|end|back|ending)\b/.exec(words);
    if (bit) return /start|beg|front|intro/.test(bit[1]) ? leaves(0, n, `Cut the first ${secs(n)}`) : leaves(total - n, total, `Cut the last ${secs(n)}`);
    const span = range(words);
    const many = ranges(words).map(([from, to]) => [from, Math.min(to, total)] as const).filter(([from, to]) => to - from > 0.05).sort((a, b) => a[0] - b[0]);
    if (many.length > 1 && (cuts || keeps) && !not) {
      const list = many.map(([from, to]) => `${secs(from)} to ${secs(to)}`).join(' and ');
      const cut = !keeps ? many.map(([start, end]) => ({ start, end })) : [...many, [total, total] as const].map(([from], i) => ({ start: i ? many[i - 1][1] : 0, end: from })).filter((r) => r.end - r.start > 0.01);
      const next = cutOutputRanges(state, cut);
      return totalOutputDuration(next) < 0.5 ? miss('That would leave nothing to watch.') : did(next, `${keeps ? 'Kept' : 'Cut out'} ${list}`);
    }
    if (span && (cuts || keeps || /^(?:from |between )?\d/.test(words))) {
      if (not) return nothing(ask);
      const [from, to] = span;
      if (from >= to || from > total - 0.05) return miss(`The video is ${secs(total)} long. Say a start and an end inside it.`);
      if (!keeps && cuts) return leaves(from, to, `Cut out ${secs(from)} to ${secs(Math.min(to, total))}`);
      if (Math.min(to, total) - from < 0.5) return miss('That would leave nothing to watch.');
      if (from < 0.05 && to > total - 0.05) return miss('That’s all of it already.');
      return did(cutOutputRanges(state, [{ start: 0, end: from }, { start: Math.min(to, total), end: total }].filter((r) => r.end - r.start > 0.01)), `Kept ${secs(from)} to ${secs(Math.min(to, total))}`);
    }
    const edge = /\b(first|last) (\d+(?:\.\d+)?)(?: s)?\b/.exec(words) ?? null;
    const off2 = /\b(\d+(?:\.\d+)?) s (?:off|from|of)(?: of)?(?: the)? (start|beginning|front|intro|end|back|ending|outro)\b/.exec(words);
    // “Just the last 20 seconds” keeps them. “Trim the first 3 seconds” loses them.
    const dull = /\b(?:boring|useless|bad|dull|pointless|dead|nothing)\b/.test(words);
    // “The last 3 seconds matter” isn’t a word for keeping them.
    const alone = /^(?:the )?(?:first|last) \d+(?:\.\d+)?(?: s)?(?: (?:that|this|it|is|are|has|with|the|only|good|best|main|fun|funny|part|bit|stuff|one|clip|video|of|s))*$/.test(words) && !dull;
    if (edge && (cuts || keeps || off || alone || dull)) {
      const [n, first] = [Number(edge[2]), edge[1] === 'first'];
      const kept = alone && !cuts && !off || /\b(?:keep|only|use|leave|show)\b/.test(words) || /\b(?:trim|cut)\b.* to (?:the )?(?:first|last)\b/.test(words);
      const keep = not ? !kept : kept && !/\bout\b|\boff\b/.test(words);
      if (not && !keeps) return nothing(ask);
      if (keep) return n >= total - 0.05 ? miss(`It’s ${secs(total)} long already.`) : leaves(first ? n : 0, first ? total : total - n, `Kept the ${edge[1]} ${secs(n)}`);
      return leaves(first ? 0 : total - n, first ? n : total, `Cut the ${edge[1]} ${secs(n)}`);
    }
    if (off2 && !not) {
      const [n, first] = [Number(off2[1]), /start|beg|front|intro/.test(off2[2])];
      return leaves(first ? 0 : total - n, first ? n : total, `Cut the ${first ? 'first' : 'last'} ${secs(n)}`);
    }
    // “Start right before the good part”, “end after the scream”.
    const loud = loudestNow(state, found.loudest);
    const around = /\b(\d+(?:\.\d+)?) s before after\b/.exec(words);
    if (loud !== null && !not && (around || LOUD.test(words))) {
      if (around) return only(loud - Number(around[1]), loud + Number(around[1]), `Kept ${secs(Number(around[1]))} each side of the loudest moment`);
      const side = /\b(?:everything|anything|all|rest|stuff)\b.*\b(after|before)\b/.exec(words)?.[1];
      if (side && cuts) return side === 'after' ? only(0, loud + 2.5, 'Ends just after the loudest moment') : only(loud - 1.5, total, 'Starts just before the loudest moment');
      if (/^(?:(?:keep|only|use|show|leave|give me|cut (?:it |this )?(?:down )?to) )*(?:the )?(?:loudest|loud|funny|funniest|best|good|main|key|crazy|insane|hype|scream\w*|clutch) (?:part|bit|moment|section|scene)$/.test(words)) return toLength(ask, Math.min(12, Math.max(3, Math.round(total / 3))));
      if (/\b(?:start|begin)\w*\b.*\b(?:before|at|on|from|with)\b/.test(words) && /\bbefore\b/.test(words) && loud > 2) return only(loud - 1.5, total, 'Starts just before the loudest moment');
      if (/\b(?:end|stop|finish)\w*\b.*\bafter\b/.test(words) && loud < total - 3) return only(0, loud + 2.5, 'Ends just after the loudest moment');
    }
    const starts = /\b(?:starts?|begins?|starting|beginning)(?: it| this| the (?:clip|video))?(?: playing)? (?:at|from|on|after)(?: about)?(?: the)? (\d+:[0-5]?\d(?:\.\d+)?|\d+(?:\.\d+)?)/.exec(words);
    const ends = /\b(?:ends?|stops?|finish(?:es)?|ending)(?: it| this| the (?:clip|video))? (?:at|on|after|by)(?: about)?(?: the)? (\d+:[0-5]?\d(?:\.\d+)?|\d+(?:\.\d+)?)/.exec(words);
    const clock = (raw: string) => raw.split(':').reduce((all, n) => all * 60 + Number(n), 0);
    if ((starts || ends) && !not) {
      const [from, to] = [starts ? clock(starts[1]) : 0, ends ? clock(ends[1]) : total];
      if (from >= Math.min(to, total) - 0.5 || (ends && to > total - 0.05 && !starts)) return miss(`The video is ${secs(total)} long. Say a time inside it.`);
      return did(cutOutputRanges(state, [{ start: 0, end: from }, { start: Math.min(to, total), end: total }].filter((r) => r.end - r.start > 0.01)), starts && ends ? `Kept ${secs(from)} to ${secs(to)}` : starts ? `Starts at ${secs(from)} now` : `Ends at ${secs(to)} now`);
    }
    const after = /\b(?:everything|anything|all|rest|stuff)?\s*(after|past|before) (?:the )?(\d+:[0-5]?\d(?:\.\d+)?|\d+(?:\.\d+)?)/.exec(words);
    if (after && cuts && !not) {
      const t = clock(after[2]);
      return after[1] === 'before' ? leaves(0, t, `Cut everything before ${secs(t)}`) : leaves(t, total, `Cut everything after ${secs(t)}`);
    }
    if (cuts && !not && !/\d/.test(words) && /\b(?:first|last) (?:bit|part|section|few)\b/.test(words)) return miss(`How many seconds? Say it like “cut the ${/\blast\b/.test(words) ? 'last' : 'first'} 2 seconds”.`);
    const length = /(?:^|\s)(\d+:[0-5]\d|\d+(?:\.\d+)?)( s)?(?=\s|$)/.exec(words);
    if (length && !not && words.replace(length[0], ' ').split(/[^a-z']+/).every((w) => !w || LENGTH_WORDS.has(w)) && (length[2] || length[1].includes(':') || /\b(?:shorten|down|trim|cut|bring|get)\b.* to \d+$/.test(words))) return toLength(ask, clock(length[1]));
    if (length?.[2] && !not && /\b(?:lets? me|allows?|limit|maximum|max|can only|only (?:get|have))\b/.test(words)) return toLength(ask, clock(length[1]));
    if (/\b(?:middle|start|beginning|end|part|bit|intro)\b.* (?:is|gets|was) (?:\w+ )?(?:mid|boring|slow|bad|dull|long|useless|pointless|lame)\b|\b\d+(?:\.\d+)? s (?:from|out of|in) the middle\b/.test(words)) return miss('Say which seconds to cut, like “cut 10 to 15”, or “cut the pauses”.');
    if (/\bhalf (?:as long|the (?:length|time|size)|its length)\b|\b(?:in|by) half\b|\bhalf the (?:clip|video)\b/.test(words) && !not) return toLength(ask, Number((total / 2).toFixed(1)));
    if (/\b(?:shorter|shorten|too long|less long|tighter|tighten|snappier|condense|trim it|trim this|trim the (?:clip|video|fat)|cut it down|cut (?:it|this) (?:short|up)|drags?|too slow paced|(?:feels?|is|gets) (?:so |really |very |a bit |too )?slow|compress|faster paced?|(?:boring|slow|dull|useless|unnecessary|extra|filler) (?:parts?|bits?|stuff|sections?|moments?|footage))\b/.test(words) && !/\d/.test(words) && !stay) {
      return not ? nothing(ask) : shorter(ask);
    }
    if (/\b(?:longer|too short|extend|lengthen)\b/.test(words) || /\b(?:bring|put|add|restore|get)\b.*\bback\b.*\b(?:cut|pauses?|silences?|quiet|gaps?|everything|rest|parts?|whole|bits?)\b|\b(?:bring|put) back\b|\brestore\b/.test(words) || /\b(?:whole|full|entire) (?:clip|video|length)\b/.test(words) && !/\b(?:for|over|across|throughout|during|on|in|through) (?:the |my )?(?:whole|full|entire)\b/.test(words) && !/\b(?:show|fit|see|picture|frame|visible|view|blur\w*|background|crop\w*|bars|screen)\b/.test(words) && !not) {
      if (not) return nothing(ask);
      if (!cutParts(state).length) return miss('That’s the whole clip. There’s nothing cut to bring back.');
      const back = putAllBack(state);
      return did(back, `Put back ${secs(totalOutputDuration(back) - total)} that was cut`);
    }
  }
  if (!(/\b(?:speed|fast\w*)\b/.test(words) && !cuts) && /\b(?:silen(?:ces?|t (?:parts?|bits?|gaps?|moments?|sections?))|pauses?|dead ?(?:air|space)|gaps?|quiet (?:bits?|parts?|gaps?|moments?|spots?|sections?|stuff)|(?:the|that|all) quiet|ums?|uhs?|nothing happens|no(?:body|one)(?:'?s| is) talking)\b/.test(words)) {
    const keep = /\b(?:keep|leave)\b/.test(words) && !/\bleave out\b/.test(words);
    if (keep !== not) return miss('The quiet gaps stay in. Nothing was cut.');
    if (/\b(?:ums?|uhs?)\b/.test(words)) return miss('It can’t tell an “um” from a word yet. It can cut the pauses.');
    const quiet = deadAirLeft(state, found.silences).seconds;
    if (quiet < 0.1) return miss('There are no quiet gaps left to cut.');
    const next = cutQuietGaps(state, found.silences);
    return did(next, `Cut ${(total - totalOutputDuration(next)).toFixed(1)} s of quiet`);
  }
  return null;
}

/* ---------- What the frame shows ---------- */

function shape(ask: Ask): Answer | null {
  const { words, state, not, off } = ask;
  const to = /\b(?:square|1 ?: ?1|1x1|one by one)\b/.test(words) ? '1:1'
    : /\b(?:landscape|horizontal|wide ?screen|wide|16 ?: ?9|16x9|sideways)\b/.test(words) || (/\byoutube\b/.test(words) && !/\bshorts?\b/.test(words)) ? '16:9'
      : /\b(?:vertical|portrait|tall|upright|9 ?: ?16|9x16|tik ?tok|reels?|shorts|youtube short|instagram|insta|snapchat|story|stories|phones?|mobile)\b/.test(words) ? '9:16' : null;
  if (!to) return null;
  // “It’s sideways” says what is wrong with it.
  if (/\b(?:it is|is|was|looks?) (?:too |so |all )?(?:sideways|wide|tall|horizontal)\b/.test(words)) return null;
  if (/\bready\b/.test(words) && !not) return vague({ ...ask, state: { ...state, aspect: to } });
  if (not || off) return nothing(ask);
  const name = { '9:16': 'tall', '1:1': 'square', '16:9': 'wide' }[to];
  if (state.aspect === to) return miss(to === '9:16' ? 'It’s already tall, the shape TikTok, Reels and Shorts use.' : `It’s already ${name}.`);
  return did({ ...state, aspect: to }, `Made it ${name}`);
}

function frame(ask: Ask): Answer | null {
  const { words, state, wall, aspect, not, off, stay } = ask;
  const go = (id: FormatId, act?: Act): Answer => {
    const name = FORMATS.find((f) => f.id === id)!.name;
    // Nobody has shown it where the camera is, so “already” has to say which part it means.
    if (formatOfState(state) === id && act === 'camera') return miss(`${corner(state.camRect).replace(/^t/, 'T')} is ${id === 'cam_top' ? 'on top' : id === 'cam_below' ? 'at the bottom' : 'in the corner of the video'} already. If that isn’t the camera, show where it is.`, act);
    if (formatOfState(state) === id) return miss(id === 'blur' ? `${/\bblur/.test(words) ? 'The background is blurred already. ' : ''}The whole picture already shows.` : id === 'gameplay' ? 'It already fills the screen.' : 'Your camera is already there.', act);
    return did(applyFormat(state, focusCard(wall, id), id), id === 'blur' ? 'Kept the whole picture' : id === 'gameplay' ? 'Filled the screen'
      // Nobody has said where the camera is, so it says which part it took for one.
      : act === 'camera' ? `Put ${corner(state.camRect)} ${id === 'cam_top' ? 'on top' : id === 'cam_below' ? 'at the bottom' : 'in the corner of the video'}` : name, act);
  };
  const camera = /\b(?:face|camera|me|myself|streamer|my (?:head|video))\b/.test(words) && !/\b(?:give|show|tell|let) me\b/.test(words.replace(/\bshow me (?:at|on|in)\b/, ''));
  const now = formatOfState(state);
  // “Black and white for the whole thing” says how long, not what the frame shows.
  if (/\b(?:for|over|across|through|during) the (?:whole|entire|full)\b/.test(words)) return null;
  const bigger = /\b(?:bigger|larger|enlarge|increase|grow|too small|more of (?:me|my face))\b/.test(words);
  const smaller = /\b(?:smaller|shrink|reduce|decrease|too big|less of (?:me|my face))\b/.test(words);
  if (camera && !/\bblur|captions?|title|text|zoom\b|\bshak|\bwobbl|\bflash|\bcamera (?:sound|click|shutter|noise)\b/.test(words)) {
    const mark: Act | undefined = wall.hasCam ? undefined : 'camera';
    if (stay && (not || !/\b(?:top|bottom|corner|above|below)\b/.test(words))) return nothing(ask);
    if (/\b(?:covering|covers|blocking|blocks|in the way|hiding|hides)\b/.test(words)) return go(now === 'cam_top' ? 'cam_below' : 'cam_top', mark);
    if (bigger || smaller) {
      const by = 0.08 * much(words) * (bigger ? 1 : -1);
      const size = state.layoutMode === 'pip_corner' ? state.pipScale : ['cam_top', 'cam_below'].includes(now ?? '') ? state.camSplitRatio : null;
      if (size === null) return miss('Your camera isn’t in a place of its own yet. Say “put my camera on top” first.', mark);
      const next = state.layoutMode === 'pip_corner' ? { ...state, pipScale: clamp(size + by, 0.18, 0.5) } : withCamSplit(state, aspect, clamp(size + by, 0.2, 0.6));
      return JSON.stringify(next) === JSON.stringify(state) ? miss(`Your camera is as ${bigger ? 'big' : 'small'} as it goes.`) : did(next, `Made your camera ${bigger ? 'bigger' : 'smaller'}`);
    }
    // “Cam up top, gameplay under it”: the place next to the camera is the camera’s.
    const next = /\b(?:camera|face|me|streamer)\b(?: \w+){0,3}? (up top|top|above|bottom|below|under|underneath|beneath)\b/.exec(words)?.[1];
    if (next && !off && !/\b(?:corner|small|bubble|circle)\b/.test(words)) return go(/top|above/.test(next) ? 'cam_top' : 'cam_below', mark);
    const to: FormatId | null = /\b(?:corner|small|bubble|picture in picture|pip|overlay|circle)\b/.test(words) ? 'corner_cam'
      : /\b(?:bottom|below|under|underneath|down|lower|beneath)\b/.test(words) ? 'cam_below'
        : /\b(?:top|above|up|upper|over|split ?screen|split)\b/.test(words) ? 'cam_top' : null;
    if (off) return not ? nothing(ask) : ['cam_top', 'cam_below', 'corner_cam'].includes(now ?? '') ? go('gameplay') : miss('Your camera isn’t in a place of its own, so there’s nothing to take away.');
    if (to) return go(to, mark);
    if (/\b(?:swap|switch)\b|\bflip\b.*\band\b/.test(words)) return go(now === 'cam_top' ? 'cam_below' : 'cam_top', mark);
    if (/\b(?:show|add|include|focus|use|see)\b/.test(words)) return go('cam_top', mark);
  }
  if (/\bsplit ?screen\b|\bstack(?:ed)?\b/.test(words) && !off) return go('cam_top', wall.hasCam ? undefined : 'camera');
  if (/\bpicture in picture\b|\bpip\b/.test(words) && !off) return go('corner_cam', wall.hasCam ? undefined : 'camera');

  const whole = /\b(?:whole|full|entire|complete|original) (?:picture|frame|clip|video|view|scene|thing|image|shot|game|screen shot)\b|\b(?:un ?crop|zoom(?:ed)? out|no crop|fit (?:it|everything|to (?:the )?(?:frame|screen))|blur fit|show (?:it all|everything|all of it|more of)|see (?:it all|everything|more))\b|\b(?:too zoomed in|zoomed in too|cropped (?:out|too)|getting cut off|(?:cut|cutting|cuts|crop|cropping|crops|chopping|chops) (?:off|out) my|anything (?:cropped|cut)|sides? (?:are |is |get |gets )?(?:cut|missing|gone)|in (?:its|it is) entirety|(?:chopped|cropped|cut) off(?: at)?(?: the)? sides?)\b/.test(words.replace(/\b(?:for|over|across|throughout|on|through) (?:the |my )?(?:whole|full|entire) (?:clip|video|thing)\b/g, ' '));
  const bars = /\b(?:bars?|borders?|blank space|empty space|black space|letterbox\w*|edges)\b/.test(words) && !/\b(?:cinema|movie|progress|add)\b/.test(words);
  const crop = /\b(?:crop\w*|fill\w*|full ?screen|cover the (?:whole )?screen|game(?:play)? only|only (?:the )?game(?:play)?)\b/.test(words);
  const behind = /\bblur\w*\b.*\b(?:background|behind|bars?|sides?|edges)\b|\b(?:background|sides?)\b.*\bblur\w*\b/.test(words);
  if (behind || (off && /\bblur\w*\b/.test(words) && !state.effects.some((e) => /blur/.test(e.fx ?? '')))) return off ? go('gameplay') : go('blur');
  if (bars && (off || /\bfill\b|\bwhy\b|\bthere (?:is|are)\b|\bis there\b|\bi (?:see|have|got)\b/.test(words))) {
    const boxed = state.effects.filter((e) => e.fx === 'letterbox');
    return boxed.length ? did({ ...state, effects: state.effects.filter((e) => !boxed.includes(e)) }, 'Removed the cinema bars') : go('gameplay');
  }
  // “Crop it to the left” says which part stays. In a shape the whole picture fits, there is nothing to choose.
  const keep = crop && !not && !off ? KEEP_SIDE.exec(words)?.[1] : undefined;
  if (keep) {
    const filled = now === 'gameplay' ? state : applyFormat(state, focusCard(wall, 'gameplay'), 'gameplay');
    const rect = visibleGameRect(filled, aspect);
    if (!rect || Math.max(1 - rect.w, 1 - rect.h) < 0.0001) return miss('The whole picture fits this shape, so there’s nothing to crop.');
    const { axis, value } = gamePan(rect);
    const mid = /center|centre|middle/.test(keep);
    if (!mid && (axis === 'x') !== /left|right/.test(keep)) return miss(`This shape can only be cropped to the ${axis === 'x' ? 'left, the middle or the right' : 'top, the middle or the bottom'}.`);
    const to = mid ? 50 : /left|top/.test(keep) ? 0 : 100;
    if (now === 'gameplay' && Math.abs(to - value) < 0.5) return miss(`It’s already ${mid ? 'in the middle' : /left|right/.test(keep) ? `on the ${keep}` : `at the ${keep}`}.`);
    return did(withGamePan(filled, aspect, to), `${now === 'gameplay' ? 'Moved the picture to' : 'Filled the screen with'} ${mid ? 'the middle' : `the ${keep} side`.replace(/(top|bottom) side/, '$1')}`);
  }
  if (whole && !(crop && !not && !off)) return not ? go('gameplay') : go('blur');
  if (crop && !/\b(?:move|shift|nudge|slide|pan) the crop\b/.test(words)) return not || off ? go('blur') : go('gameplay');

  const side = /\b(left|right|up|down|higher|lower|center|middle)\b/.exec(words.replace(/\b(?:looks?|sounds?|is|are|feels?|be|get|got|isnt|not|all|thats) right\b/g, ' '));
  // “Brighten it up” isn’t about where the picture is. Up and down need a word for moving.
  if (side && (!/^(?:up|down)$/.test(side[1]) || words === side[1] || /\b(?:move|shift|slide|pan|nudge|push|scoot|drag|put|position|frame|crop|picture|look|too far)\b/.test(words)) && !/\b(?:captions?|text|title|headline|volume|turn|speed|slow|circle|ring|spotlight|mirror|words?|zoom|wipe|push|slide in|arrow|calm)\b/.test(words) && (/\b(?:move|shift|slide|pan|nudge|push|center|frame|crop|position|look|focus|scoot|drag|put|more|bit|too|further|farther|picture|game|video|it)\b/.test(words) || words === side[1])) {
    if (off || stay) return nothing(ask);
    const rect = visibleGameRect(state, aspect);
    if (state.layoutMode === 'blur_fit' || !rect || Math.max(1 - rect.w, 1 - rect.h) < 0.0001) return miss('The whole picture shows, so there’s nothing to move. Say “fill the screen” first.');
    const { axis, value } = gamePan(rect);
    const way = { left: -1, up: -1, higher: -1, right: 1, down: 1, lower: 1, center: 0, middle: 0 }[side[1]]!;
    if (way && (axis === 'x') !== /left|right/.test(side[1])) return miss(`There’s only room to move it ${axis === 'x' ? 'left or right' : 'up or down'}.`);
    // “Too far left” wants it the other way.
    const to = way ? clamp(value + way * (/\btoo (?:far|much)\b/.test(words) ? -1 : 1) * 18 * much(words), 0, 100) : 50;
    if (Math.abs(to - value) < 0.5) return miss(way ? 'That’s as far as it goes.' : 'It’s already in the middle.');
    return did(withGamePan(state, aspect, to), way ? `Moved the picture ${to < value ? (axis === 'x' ? 'left' : 'up') : axis === 'x' ? 'right' : 'down'}` : 'Centered the picture');
  }
  return null;
}

const zoomy = (e: EditorEffect) => e.type === 'zoom_punch' || (e.type === 'fx' && ['push_in', 'crash_zoom', 'pull_out', 'zoom_blur'].includes(e.fx ?? ''));

function zoom(ask: Ask): Answer | null {
  const { words, state, found, off, stay, total } = ask;
  if (!/\b(?:zoom\w*|punch(?:es)? in|close ?-?up|closer)\b/.test(words) || /\b(?:out|blur|crash)\b/.test(words)) return null;
  if (stay) return miss('The zoom stays as it is.');
  const has = state.effects.filter(zoomy);
  const each = has.length > 1 && atTime(words) === null && (/\b(?:zooms|all|every|both|them)\b/.test(words) || /^(?:less|weaker|softer|gentler|stronger|harder|smaller) zoom(?:ing)?$/.test(words));
  if (each && !off) {
    const by = /\b(?:less|softer|smaller|gentler|weaker|too (?:much|strong|close|big)|reduce|lower|decrease|down)\b/.test(words) ? -0.2 : /\b(?:more|closer|bigger|harder|stronger|further|tighter|up)\b/.test(words) ? 0.2 : 0;
    const next = state.effects.map((e) => (zoomy(e) && by ? { ...e, intensity: clamp(e.intensity + by * much(words), 0.2, 1) } : e));
    if (by) return next.every((e, i) => Math.abs(e.intensity - state.effects[i].intensity) < 0.01) ? miss(`They’re as ${by > 0 ? 'strong' : 'soft'} as they go.`) : did({ ...state, effects: next }, `Made ${has.length} zooms ${by > 0 ? 'stronger' : 'softer'}`);
  }
  if (off) return has.length ? did({ ...state, effects: state.effects.filter((e) => !zoomy(e)) }, has.length > 1 ? `Removed ${has.length} zooms` : 'Removed the zoom') : miss('There’s no zoom to remove.');
  if (/\bslow\w*\b|\bgradual\w*\b|\bsmooth\w*\b/.test(words)) {
    const over = range(words) || /\b(?:first|last) \d+(?:\.\d+)? s\b/.test(words) ? stretch(words, total) : null;
    const { start, where } = over ? { start: over.from, where: over.where } : spot(ask, 2.5);
    const added = addFx(state, { ...fxSpec('push_in')!, ...(over ? { seconds: over.to - over.from } : {}) }, start);
    return added.error ? miss(added.error) : did(added.state, `Slow zoom ${where}`);
  }
  const mine = zoomOnLoudest(state, found.loudest) ?? has[0];
  const up = /\b(?:more|closer|bigger|harder|stronger|further|tighter|extra)\b/.test(words);
  const down = /\b(?:less|softer|smaller|gentler|weaker|too (?:much|strong|close|big)|reduce|lower|decrease|turn(?: \w+){0,3} down|tone(?: \w+){0,3} down)\b/.test(words);
  if (!mine && down) return miss('There’s no zoom to turn down.');
  if (mine && (up || down) && atTime(words) === null) {
    const intensity = clamp(mine.intensity + (up ? 0.2 : -0.2) * much(words), 0.2, 1);
    if (Math.abs(intensity - mine.intensity) < 0.01) return miss(`That zoom is as ${up ? 'strong' : 'soft'} as it goes.`);
    return did({ ...state, effects: state.effects.map((e) => (e === mine ? { ...e, intensity } : e)) }, up ? 'Zoomed in closer' : 'Made the zoom softer');
  }
  const { start, where } = spot(ask, Math.min(1.4, total));
  const loud = loudestNow(state, found.loudest);
  // Only a time somebody gave moves it off the loudest moment.
  if (loud !== null && atTime(words) === null && !AT_END.test(words) && !AT_START.test(words) && !/\bbefore\b/.test(words)) {
    const size = much(words);
    const plain = withLoudZoom(state, found.loudest, true);
    // “Zoom in a little” is a small one from the start.
    const next = size === 1 || plain === state ? plain : { ...plain, effects: plain.effects.map((e) => (state.effects.includes(e) ? e : { ...e, intensity: clamp(e.intensity * size, 0.2, 1) })) };
    // The camera can zoom by itself while it has a place of its own.
    const face = /\b(?:face|camera|me)\b/.test(words) && ['cam_top', 'cam_below', 'corner_cam'].includes(formatOfState(state) ?? '');
    if (face && next !== state) return did({ ...next, effects: next.effects.map((e) => (state.effects.includes(e) ? e : { ...e, target: 'cam' as const })) }, `Zoomed on your camera on the loudest moment${/\btalk/.test(words) ? '. It can’t tell when you’re talking' : ''}`);
    return next === state ? miss('It already zooms in on the loudest moment. Say “zoom in more”, or give it a time, like “zoom at 3 seconds”.') : did(next, 'Zoomed on the loudest moment');
  }
  if (state.effects.some((e) => zoomy(e) && Math.abs(e.start - start) < 0.3)) return miss('It already zooms in there.');
  return did({ ...state, effects: [...state.effects, { id: nextEditorId('fx'), type: 'zoom_punch', start, duration: Math.min(1.4, total), intensity: clamp(0.6 * much(words), 0.35, 0.9), target: 'both' }] }, `Zoomed in ${where}`);
}

/* ---------- Words on the screen ---------- */

const PAINT: Record<string, string> = {
  yellow: '#ffe600', red: '#ff4d4d', green: '#5be37c', blue: '#5cb0ff', pink: '#ff7ac8', purple: '#b98bff', violet: '#b98bff', orange: '#ff9d3c', white: '#ffffff', gold: '#ffc93c', cyan: '#4de8f0', teal: '#3fd6c0', lime: '#b8f23c',
};

type Caps = QuickEditorState['captions'];
/** The size, the place and the color a request gives the captions. */
function looksOf(words: string, caps: Caps): { more: Partial<Caps>; done: string[]; already: string } {
  // “Green captions at the bottom, bigger” is three changes in one breath.
  const more: Partial<Caps> = {};
  const done: string[] = [];
  let already = '';
  const bigger = /\b(?:bigger|larger|big|large|huge|massive|giant|increase|too small|(?:can'?t|cannot|hard to|difficult to) read|enlarge)\b/.test(words);
  const smaller = /\b(?:smaller|small|tiny|reduce|decrease|too big|shrink)\b/.test(words);
  if (bigger !== smaller || /\btoo (?:big|small)\b/.test(words)) {
    const up = /\btoo small\b/.test(words) || (bigger && !/\btoo big\b/.test(words));
    const fontSize = Math.round(clamp(caps.fontSize + (up ? 14 : -14) * (/\b(?:huge|massive|giant|tiny)\b/.test(words) ? 2 : much(words)), 28, 110));
    if (fontSize === caps.fontSize) already = `The captions are as ${up ? 'big' : 'small'} as they go.`;
    else { more.fontSize = fontSize; done.push(`Made the captions ${up ? 'bigger' : 'smaller'}`); }
  }
  const place = /\b(top|bottom|middle|center|up|down|higher|lower|raise)\b/.exec(words)?.[1];
  // “The words at the bottom are hard to read” says which words, not where to put them.
  if (place && !/\b(?:hard|difficult|can'?t|cannot) (?:to )?read\b/.test(words)) {
    const yRatio = place === 'top' ? 0.2 : place === 'bottom' ? 0.74 : /middle|center/.test(place) ? 0.5 : clamp(caps.yRatio + (/up|higher|raise/.test(place) ? -0.12 : 0.12) * much(words), 0.16, 0.76);
    if (Math.abs(yRatio - caps.yRatio) < 0.01) already = 'The captions are already there.';
    else { more.yRatio = yRatio; done.push(place === 'top' ? 'Moved the captions to the top' : place === 'bottom' ? 'Moved the captions to the bottom' : /middle|center/.test(place) ? 'Moved the captions to the middle' : `Moved the captions ${/up|higher|raise/.test(place) ? 'up' : 'down'}`); }
  }
  const color = Object.keys(PAINT).find((name) => new RegExp(`\\b${name}\\b`).test(words));
  if (color && caps.highlightColor === PAINT[color]) already = `The word being said already lights up in ${color}.`;
  else if (color) { more.highlightColor = PAINT[color]; done.push(`Captions light up in ${color}`); }
  return { more, done, already };
}

function captions(ask: Ask): Answer | null {
  const { words, quote, state, off, stay, at } = ask;
  const caps = state.captions;
  const lines = caps.lines.filter((l) => l.text.trim()).length;
  const about = /\bcaptions\b/.test(words) || (/\b(?:text|words?|font|letters|transcri\w+|what (?:i|they|we) sa(?:y|id))\b/.test(words) && lines > 0 && !/\b(?:title|headline|add|write|put (?:the )?(?:text|words))\b/.test(words)) || /\btranscri\w+\b/.test(words);
  if (!about) return null;
  const set = (more: Partial<QuickEditorState['captions']>, done: string): Answer => did({ ...state, captions: { ...caps, enabled: true, ...more } }, done);
  if (VOICES.some(([re]) => re.test(words)) && !/\bcaptions\b/.test(words)) return null;
  // “Don’t let them sit over my face”
  if (/\b(?:cover\w*|block\w*|over|on top of|hid(?:e|es|ing)|in front of|in the way)\b/.test(words) && /\b(?:face|camera|me|head)\b/.test(words) && lines) {
    const yRatio = formatOfState(state) === 'cam_below' ? 0.24 : 0.74;
    return Math.abs(caps.yRatio - yRatio) < 0.03 ? miss('The captions are clear of your camera already.') : set({ yRatio, enabled: caps.enabled }, 'Moved the captions off your camera');
  }
  if (stay) return miss('The captions stay as they are.');
  if (quote && !/\bword\b/.test(words)) {
    if (lines <= 1 && at < 0.05) try { const plan = planPrompt(`Caption “${quote}”`, state, ask.wall, ask.aspect); return did(plan.state, plan.changes.join(' · ')); } catch (error) { if (error instanceof EditRequestError) return miss(error.message); throw error; }
    return did(typedCaption(state, spot(ask, 1.8).start, quote).state, `Added the caption “${quote}”`);
  }
  if (/\b(?:swear\w*|curse\w*|cuss\w*|profan\w*|bad words?|censor\w*|bleep\w*)\b/.test(words)) {
    const mask = !(/\b(?:show|uncensor|allow)\b/.test(words) || not(words));
    return caps.profanityMask === mask ? miss(mask ? 'Swearing is already hidden in the captions.' : 'Swearing already shows in the captions.') : set({ profanityMask: mask, enabled: caps.enabled }, mask ? 'Hid swearing in the captions' : 'Showed swearing in the captions');
  }
  if (/^(?:why|where|how come)\b/.test(words) && lines && !caps.enabled) return set({}, 'Turned the captions on. They were hidden');
  if (off && !(ask.not && Object.keys(PAINT).some((c) => words.includes(c)))) return caps.enabled && lines ? did({ ...state, captions: { ...caps, enabled: false } }, 'Turned the captions off') : miss('The captions are already off.');
  if (!lines && !/\b(?:style|font|sync|timing|wrong|fix|spelling|edit)\b/.test(words)) {
    const ready = looksOf(words, caps);
    if (ready.done.length) return did({ ...state, captions: { ...caps, enabled: true, ...ready.more } }, ready.done.map((d) => `When you make captions: ${d.charAt(0).toLowerCase()}${d.slice(1)}`), 'captions');
  }
  if (!lines) return { ...miss(/\b(?:add|turn|make|show|want|give|generate|on|auto\w*|create|put|need|enable|transcri\w+)\b/.test(words) || words === 'captions' ? 'There are no captions yet.' : 'There are no captions yet, so there’s nothing to change.'), act: 'captions' };
  const { more, done, already } = looksOf(words, caps);
  if (done.length) return did({ ...state, captions: { ...caps, enabled: true, ...more } }, done);
  if (already && !caps.enabled) return set({}, 'Turned the captions on');
  if (already) return miss(already);
  const style = named(words, CAPTION_ROWS, (row) => row[1]);
  if (!style && /\b(?:font|typeface|lettering)\b/.test(words)) {
    const asked = /\b(?:normal|regular|default|plain|usual|original|basic) (?:font|typeface|lettering)\b/.test(words) ? CAPTION_FONTS[0] : named(words, CAPTION_FONTS, (font) => font.name);
    if (asked?.id === caps.font) return caps.enabled ? miss(`The captions are in the ${asked.name} font already.`) : set({}, 'Turned the captions on');
    const font = asked ?? CAPTION_FONTS[(CAPTION_FONTS.findIndex((f) => f.id === caps.font) + 1) % CAPTION_FONTS.length];
    return set({ font: font.id }, `${font.name} font for the captions`);
  }
  if (style && style[0] !== caps.style) return set({ style: style[0] }, `${style[1]} captions`);
  if (/\b(?:style|font|different|look|cooler|nicer|better|change|another|new|fancy|animated?|fun)\b/.test(words)) {
    const next = CAPTION_ROWS[(CAPTION_ROWS.findIndex(([id]) => id === caps.style) + 1) % CAPTION_ROWS.length];
    return set({ style: next[0] }, `${next[1]} captions`);
  }
  if (/\b(?:sync|timing|early|late|wrong|fix|spelling|edit)\b/.test(words)) return miss('To fix a caption, press it on the timeline in the editor and type over it.');
  if (caps.enabled && /\b(?:later|earlier|sooner|delay\w*|sync\w*|early|late)\b/.test(words)) return miss('It can’t shift all the captions by typing. On the timeline, drag one to when it should show.');
  if (caps.enabled) return miss(`The captions are already on. You can say bigger, higher, yellow or “change the style”.`);
  return set({}, 'Turned the captions on');
}
const not = (words: string) => /\b(?:dont|never|stop)\b/.test(words);

/** “Change the word hello to hi” */
function respell({ part, state }: Ask): Answer | null {
  if (/\b(?:captions?|subtitles?|subs)\b.*\b(?:wrong|misspel\w*|incorrect\w*|typos?)\b/i.test(part)) {
    if (!state.captions.lines.some((l) => l.text.trim())) return miss('There are no captions yet.', 'captions');
    const right = /\bspel(?:led|t)(?: like)? ["“']?([\p{L}'’-]+)/iu.exec(part)?.[1];
    return miss(`Say which word it got wrong, like “change ${right ? 'Shivon' : 'hello'} to ${right ?? 'hi'}”. You can also press a caption on the timeline and type over it.`);
  }
  // “Remove the word hello from the captions” is one word, not all of them.
  const out = /^\s*(?:please )?(?:remove|delete|take|cut|drop|lose|hide|erase|get rid of)\s+(?:out )?(?:the )?(?:(?:caption |subtitle )?(word|words) )?["“']?([^"”']+?)["”']?\s+(?:from|in|out of)\s+(?:the |my )?(?:captions?|subtitles?|subs)\s*[.!]?$/i.exec(part);
  if (out && (out[1] || /["“]/.test(part))) {
    if (!state.captions.lines.some((l) => l.text.trim())) return miss('There are no captions yet, so there’s no word to take out.', 'captions');
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${out[2].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])[,.!?]?`, 'giu');
    const hits = state.captions.lines.filter((l) => re.test(l.text) || l.text.search(re) >= 0);
    if (!hits.length) return miss(`“${out[2].trim()}” isn’t in the captions.`);
    const lines = state.captions.lines.flatMap((l) => { if (!hits.includes(l)) return [l]; const text = l.text.replace(re, '').replace(/\s+/g, ' ').trim(); return text ? [retimeEditedLine(l, text)] : []; });
    return did({ ...state, captions: { ...state.captions, lines } }, `Took “${out[2].trim()}” out of the captions. It can still be heard`);
  }
  const m = /\b(?:change|replace|fix|swap|correct)\s+(?:the )?(?:caption |subtitle )?(?:word )?["“']?([^"”']+?)["”']?(?:\s+in (?:the |my )?(?:captions?|subtitles?|subs|text))?\s+(?:to|with|for|into)\s+["“']?([^"”']+?)["”']?(?:\s+(?:in|on) (?:the |my )?(?:captions?|subtitles?|subs))?\s*[.!]?$/i.exec(part);
  if (!m) return null;
  const [from, to] = [m[1].trim(), m[2].trim()];
  // “Change the title to Good game” is a new title, not a word somebody said.
  if (!/\bword\b/i.test(part) && /^(?:my |the )?(?:title|headline|heading|header|banner|text|captions?|subtitles?|speed|volume|sound|colou?rs?|shape|frame ?rate|style|font)(?: (?:text|colou?r|style|size))?$/i.test(from)) return null;
  const nth = /^(first|last) (?:word|caption)$/i.exec(from);
  const lines = state.captions.lines.filter((l) => l.text.trim());
  const swap = (text: string): string => {
    if (!nth) return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), () => to);
    const all = text.split(/\s+/);
    all[/first/i.test(nth[1]) ? 0 : all.length - 1] = to;
    return all.join(' ');
  };
  const only = nth && lines.length ? (/first/i.test(nth[1]) ? lines[0] : lines[lines.length - 1]).id : null;
  let n = 0;
  const next = state.captions.lines.map((l) => {
    const text = only && l.id !== only ? l.text : swap(l.text);
    if (text === l.text) return l;
    n += 1;
    return retimeEditedLine(l, text);
  });
  if (n) return did({ ...state, captions: { ...state.captions, lines: next } }, `Changed ${nth ? `the ${nth[1].toLowerCase()} word` : `“${from}”`} to “${to}”`);
  return /\bword\b|caption|subtitle|["“]/i.test(part) ? miss(nth && lines.length ? `The ${nth[1].toLowerCase()} word is “${to}” already.` : lines.length ? `“${from}” isn’t in the captions.` : 'There are no captions yet, so there’s no word to change.') : null;
}

const TEXT_FX = ['big_title', 'slam', 'typed', 'lower_third', 'chapter', 'tag', 'ticker', 'quote', 'end_card'];

function titles(ask: Ask): Answer | null {
  const { words, quote, state, off, stay, total } = ask;
  const about = /\b(?:title|headline|heading|header|banner|text|write|type|label|sign|call|name)\b/.test(words) || (quote !== null && /\b(?:words?|say|says|saying|put|add|show|screen)\b/.test(words));
  if (!about || /\b(?:post|description|hashtags?)\b/.test(words)) return null;
  // “Smaller text” is about the captions once there are some.
  if (quote === null && state.captions.lines.length && /\btext\b/.test(words) && /\b(?:bigger|smaller|larger|higher|lower|up|down|too (?:big|small)|yellow|red|green|blue|pink|purple|orange|white|font|style)\b/.test(words)) return null;
  if (stay) return nothing(ask);
  if (off) {
    const had = state.effects.filter((e) => e.type === 'fx' && TEXT_FX.includes(e.fx ?? ''));
    if (!state.hookHeadline && !had.length) return miss('There’s no title to remove.');
    return did({ ...state, hookHeadline: '', effects: state.effects.filter((e) => !had.includes(e)) }, 'Removed the title');
  }
  const text = quote?.trim();
  if (!text) return miss(state.hookHeadline ? 'Say what it should say, like: title “Wait for it”.' : 'What should it say? Put the words in quotes, like: title “Wait for it”.');
  const fx = (id: string, start: number, duration: number, where: string): Answer => {
    const added = addFx(state, { ...fxSpec(id)!, label: text.slice(0, 80), seconds: Math.max(0.5, duration) }, start);
    return added.error ? miss(added.error) : did(added.state, `Put “${text}” ${where}`);
  };
  const t = atTime(words);
  if (t !== null) return fx('big_title', t, 2, `on the screen at ${secs(Math.min(t, total))}`);
  if (AT_END.test(words)) return fx('end_card', total - 2.5, 2.5, 'at the end');
  if (/\b(?:bottom|lower)\b/.test(words)) return fx('lower_third', 0, total, 'at the bottom');
  if (/\b(?:middle|center)\b/.test(words)) return fx('big_title', spot(ask, 2).start, 2, 'in the middle');
  if (text.length > 60) return miss('A title can be 60 letters at most.');
  if (state.hookHeadline === text) return miss('That’s the title already.');
  return did({ ...state, hookHeadline: text }, `Title: “${text}”`);
}

/* ---------- Color ---------- */

const LOOK_WORDS: ReadonlyArray<readonly [RegExp, ColorLook]> = [
  [/\bgrayscale\b|\bno color\b|\bcolorless\b|\bdesaturated?\b/, 'silver'],
  [/\bnoir\b|\bdetective\b/, 'noir'],
  [/\bgolden(?: hour)?\b|\bsunset\b/, 'golden'],
  [/\b(?:warm(?:er|th)?|cozy|cosy|sunny|summer\w*|too cold)\b/, 'warm_irl'],
  [/\b(?:cold(?:er)?|cooler|icy|winter\w*|frosty|blue(?:r|ish)?|too warm|cool (?:tones?|colors?|look|filter))\b/, 'cold_night'],
  [/\b(?:cinematic|cinema look|movie|film ?like|filmic|hollywood|epic look|like a film|teal ember)\b/, 'teal_ember'],
  [/\b(?:vintage|retro|old ?school|nostalgi\w*|faded|throwback|90s|80s|70s|aged)\b/, 'faded'],
  [/\b(?:pastel|cute|candy|bubblegum|soft pink)\b/, 'candy'],
  [/\b(?:moody|night ?time|midnight|spooky|scary|horror|creepy|gloomy)\b/, 'midnight'],
  [/\b(?:arcade|cyberpunk|neon(?: look| colors?)?|synthwave|vaporwave)\b/, 'arcade'],
  [/\b(?:vivid|vibrant|colorful|saturated|saturate|more color|color(?:s)? pop|pop the color(?:s)?|punchy color(?:s)?|bright(?:er)? color(?:s)?|dull|washed out|bland|lifeless|(?:looks?|feels?|is|too|so) flat)\b|\bcolors?\b.*\b(?:pop|stronger|better|richer)\b/, 'vivid_gamer'],
  [/\b(?:clean(?:er)?(?! (?:it|this|up|that))|crisp|sharper|fresh look|hd|better quality|higher quality|nicer color(?:s)?)\b/, 'clean_pop'],
  [/\b(?:rosy|romantic)\b/, 'rose'], [/\b(?:nature|woods|leafy)\b/, 'forest'],
];

function color(ask: Ask): Answer | null {
  const { words, state, off, not: no, stay } = ask;
  const colorish = /\b(?:looks?|filters?|colors?|tones?|vibes?|grad(?:e|ing)|style|feel|aesthetic|tint)\b/.test(words);
  if (/\btransitions?\b|\bfade\b|\bflash|\bsound|\bvoice|\bold (?:film|movie|timey|time)\b|\bnoise\b/.test(words)) return null;
  const clear = (): Answer => {
    const dirty = state.colorLook !== 'none' || (Object.keys(NEUTRAL_ADJUST) as Array<keyof PictureAdjust>).some((k) => state.adjust[k] !== NEUTRAL_ADJUST[k]);
    return dirty ? did({ ...state, colorLook: 'none', adjust: { ...NEUTRAL_ADJUST } }, 'Original color') : miss('It’s the original color already.');
  };
  const nudge = (key: keyof PictureAdjust, by: number, done: string): Answer => {
    const low = key === 'vignette' || key === 'grain' ? 0 : -1;
    const value = Number(clamp(state.adjust[key] + by * much(words), low, 1).toFixed(2));
    return value === state.adjust[key] ? miss('That’s as far as it goes.') : did({ ...state, adjust: { ...state.adjust, [key]: value } }, done);
  };
  if (stay) return colorish ? nothing(ask) : null;
  if (/\bdeep ?-?fr(?:ied|y)\b/.test(words) && !off) return did({ ...state, adjust: { ...state.adjust, contrast: 0.8, saturation: 0.9, grain: 0.35 } }, 'Deep fried it');
  const more = !/\b(?:less|lower|reduce|decrease|drop|too (?:much|high|saturated|bright|colorful)|down|remove|no)\b/.test(words) && !no;
  if (/\bcontrast\b/.test(words)) return named(words, [['high contrast']] as const, (r) => r[0]) && colorish ? pick('high_contrast') : nudge('contrast', more ? 0.25 : -0.25, more ? 'More contrast' : 'Less contrast');
  if (/\bsaturation\b|\b(?:less|too|not (?:so|as)) (?:saturated|colorful|vivid)\b/.test(words)) return nudge('saturation', more ? 0.3 : -0.3, more ? 'Stronger color' : 'Softer color');
  if (/\b(?:vignette|dark(?:er)? edges|dark corners|dark(?:en|er)? (?:up )?(?:the |my )?(?:edges|corners|sides))\b/.test(words)) return more ? nudge('vignette', 0.4, 'Darker edges') : state.adjust.vignette ? nudge('vignette', -1, 'Removed the dark edges') : miss('It has no dark edges to take away.');
  if (/\bgrain\w*\b/.test(words)) return more ? nudge('grain', 0.35, 'Added grain') : state.adjust.grain ? nudge('grain', -1, 'Removed the grain') : miss('It has no grain to take away.');
  // “It’s so dark” is a complaint, like “too dark”.
  const dark = /\b(?:too|so|really|very|bit|it is|is|looks?) (?:dark|gloomy|dim|murky)\b/.test(words) && !/\bmake\b/.test(words);
  if (!no && dark || !no && /\b(?:brighter|brighten|lighter|too dark|lighten|brightness|bright|exposure|can'?t see|hard to see|light(?:en)? (?:it|this) up)\b/.test(words) && !/\bbright(?:er)? colors?\b|\btoo bright\b/.test(words)) return nudge('exposure', more || dark ? 0.22 : -0.22, more || dark ? 'Made it brighter' : 'Made it darker');
  if (!no && /\b(?:darker|darken|too bright|dim|dimmer|dark)\b/.test(words)) return nudge('exposure', -0.22, 'Made it darker');
  function pick(look: ColorLook): Answer {
    if (off) return state.colorLook === look || (look === 'silver' && state.colorLook === 'noir') ? did({ ...state, colorLook: 'none' }, 'Original color') : miss(look === 'silver' ? 'It isn’t black and white.' : `It doesn’t have the ${lookLabel(look)} look.`);
    if (look === 'silver' && (atTime(words) !== null || LOUD.test(words))) {
      const { start, where } = spot(ask, 1.5);
      const added = addFx(state, fxSpec('mono')!, start);
      return added.error ? miss(added.error) : did(added.state, `Black and white ${where}`);
    }
    return state.colorLook === look ? miss('It has that look already.') : did({ ...state, colorLook: look }, look === 'silver' ? 'Made it black and white' : `${lookLabel(look)} look`);
  }
  if (/\b(?:original|normal|natural|regular|default|real) (?:colors?|look)\b/.test(words) || (off && !no && colorish && !LOOK_WORDS.some(([re]) => re.test(words)))) return clear();
  if (/\b(?:tone|turn|bring)\b.*\bcolors? down\b|\b(?:tone|turn|bring) down (?:the |my )?colors?\b|\bless color(?:ful)?\b|\btoo (?:colorful|vivid|saturated)\b/.test(words)) return nudge('saturation', -0.3, 'Softer color');
  const exact = named(words, LOOK_ROWS.filter(([id]) => id !== 'none'), (row) => row[1]);
  const fxName = named(words, FX, (row) => row.name);
  if (exact && !/\d+(?:\.\d+)? s\b/.test(words.replace(exact[1], '')) && (colorish || exact[1].includes(' ') || /^(?:make (?:it|this) |give (?:it|this) |add |use |apply |put )?(?:a |an |the )?[\w ]+$/.test(words) && words.split(' ').length <= 5) && !(fxName && fxName.name.length > exact[1].length)) return pick(exact[0]);
  const found = LOOK_WORDS.find(([re]) => re.test(words));
  if (found && !(fxName && !colorish)) return pick(found[1]);
  if (/\b(?:filter|color grad\w*|look)\b/.test(words) && /\b(?:add|put|use|apply|give|different|another|change|new|random|some|a filter)\b/.test(words) && !off) {
    const order: ColorLook[] = ['clean_pop', 'vivid_gamer', 'warm_irl', 'teal_ember', 'faded', 'golden', 'cold_night', 'noir'];
    return pick(order[(order.indexOf(state.colorLook) + 1) % order.length]);
  }
  return null;
}

/* ---------- Speed ---------- */

function speed(ask: Ask): Answer | null {
  const { words, state, found, off, not: no, stay, at, total } = ask;
  const times = /\b(\d+(?:\.\d+)?) ?(?:x|times)\b|\bx ?(\d+(?:\.\d+)?)\b/.exec(words);
  // “Speed up the slow parts” names the parts, not the speed.
  const dull = /\b(?:boring|slow|dull|dead|empty|useless|uneventful|quiet|silent) (?:parts?|bits?|sections?|stuff|moments?|spots?|segments?)\b/;
  const slow = /\b(?:slow(?:er|ly|s|ed)?|half ?-?speed|half as fast|too fast)\b/.test(words.replace(dull, ' '));
  const fast = /\b(?:fast(?:er)?|speed(?:ed|s|ing)?(?: \w+){0,3} ?up|quick(?:er|en)?|double speed|twice (?:as fast|the speed)|too slow|hurry|sped up|time ?lapse|fast forward)\b/.test(words);
  const normal = /\b(?:normal|regular|original|real) speed\b/.test(words);
  const ramp = /\b(?:speed ramp|velocity|ramp)\b/.test(words);
  if (!(slow || fast || normal || ramp || (times && (/\bspeed|\bplay/.test(words) || (/\dx\b/.test(words) && !/\bzoom|\bbigger|\blouder/.test(words)))) || /\bspeed\b/.test(words))) return null;
  if (stay || (no && !normal)) return nothing(ask);
  const clips = state.segments;
  const flat = clips.map((s) => ({ ...s, speed: 1, ramp: null }));
  if (normal || off) return clips.some((s) => s.speed !== 1 || s.ramp) ? did(withPieces(state, flat), 'Back to normal speed') : miss('It’s at normal speed already.');
  const rate = times ? Number(times[1] ?? times[2]) * (slow && Number(times[1] ?? times[2]) > 1 ? 1 / Number(times[1] ?? times[2]) ** 2 : 1)
    : /\bhalf\b/.test(words) ? 0.5 : /\b(?:double|twice)\b/.test(words) ? 2 : slow && !/\btoo fast\b/.test(words) ? (/\bmotion\b/.test(words) ? 0.5 : 0.75) : /\btoo fast\b/.test(words) ? 0.75 : fast ? 1 + 0.25 * much(words) : null;
  if (ramp) {
    const span = segmentOutputSpans(state);
    const loud = loudestNow(state, found.loudest) ?? at;
    const i = Math.max(0, span.findIndex((s) => loud < s.end));
    return did(withPieces(state, clips.map((s, n) => (n === i ? { ...s, speed: 1, ramp: 'hero' } : s))), 'Speed ramp into the loudest moment');
  }
  if (rate !== null && dull.test(words) || rate !== null && /\bquiet parts\b|\bsilences?\b|\bpauses?\b|\bsilent (?:parts?|bits?)\b/.test(words)) {
    const gaps = found.silences.flatMap((s) => sourceRangeToOutputRanges(state, s.start, s.end)).filter((g) => g.end - g.start > 0.3).sort((a, b) => b.start - a.start);
    if (!gaps.length) return miss('It can only tell which parts are quiet, and there are none. Say which seconds, like “speed up 3 to 6”.');
    const by = times || slow ? rate : 2;
    let next = state;
    for (const g of gaps) {
      const { pieces, inside } = cutAt(next, g.start, g.end);
      next = withPieces(next, pieces.map((s, i) => (inside(i) ? { ...s, ramp: null, speed: by } : s)));
    }
    return did(next, `${by}x speed in ${gaps.length === 1 ? 'the quiet part' : `${gaps.length} quiet parts`}`);
  }
  if (rate === null) return miss('How fast? Try “1.5x speed” or “half speed”.');
  if (rate < 0.25 || rate > 4) return miss('It can go from a quarter of the speed to four times as fast.');
  // A named moment, or “slow motion” with one to use, slows just that. Otherwise it’s all of it.
  const loud = loudestNow(state, found.loudest);
  const part = stretch(words, total)
    ?? (loud !== null && !ALL.test(words) && (LOUD.test(words) || (/\bslow motion\b/.test(words) && !times)) ? { from: Math.max(0, loud - 0.3), to: Math.min(loud + 1.2, total), where: 'on the loudest moment' } : null);
  // A part it can’t find is asked about. Changing the whole clip instead isn’t what was said.
  if (!part && !ALL.test(words) && /\b(?:parts?|sections?|scenes?|moments?|segments?|where|when|while|during|only)\b|\b(?:the|that|this|those|every) (?:\w+ )?bits?\b/.test(words)) return miss(`It can’t tell which part that is. Say the seconds, like “${rate < 1 ? 'slow down' : 'speed up'} 3 to 6”.`);
  const say = rate === 0.5 && part ? 'Slow motion' : `${Number(rate.toFixed(2))}x speed`;
  if (!part) {
    const next = clips.map((s) => ({ ...s, ramp: null, speed: clamp(times || /half|double|twice/.test(words) ? rate : s.speed * rate, 0.25, 4) }));
    if (next.every((s, i) => s.speed === clips[i].speed && !clips[i].ramp)) return miss('It plays at that speed already.');
    return did(withPieces(state, next), times || /half|double|twice|motion/.test(words) ? say : rate > 1 ? 'Sped it up' : 'Slowed it down');
  }
  if (part.to - part.from < 0.2) return miss(`The video is ${secs(total)} long. Say a time inside it.`);
  const { pieces, inside } = cutAt(state, part.from, part.to);
  const next = pieces.map((s, i) => (inside(i) ? { ...s, ramp: null, speed: rate } : s));
  if (next.every((s, i) => s === pieces[i])) return miss('That part is too short to change.');
  if (next.every((s, i) => s.speed === pieces[i].speed)) return miss('That part plays at that speed already.');
  return did(withPieces(state, next), `${say} ${part.where}`);
}

function freeze(ask: Ask): Answer | null {
  const { words, state, off, stay, total } = ask;
  // “The pause at the start” is a thing in the clip. “Pause at 3” is something to do.
  if (!/\b(?:freez\w*|froze|still frame|hold (?:on )?the)\b|^(?:(?:then|to|make it|have it) )?pause (?:it |the (?:video|clip|picture) )?(?:at|on)\b/.test(words)) return null;
  const has = state.effects.filter((e) => e.type === 'freeze_frame');
  if (stay) return nothing(ask);
  if (off || /^(?:cut|trim|skip|drop|ditch|axe|snip)\b/.test(words)) return has.length ? did(followFreezes(state, { ...state, effects: state.effects.filter((e) => e.type !== 'freeze_frame') }), 'Removed the freeze') : miss('There’s no freeze to remove.');
  const long = Number(/\bfor (?:like |about )?(\d+(?:\.\d+)?)/.exec(words)?.[1] ?? 1.1);
  const { start, where } = spot(ask, 0.1);
  if (has.some((e) => Math.abs(e.start - start) < 0.3)) return miss('It already freezes there.');
  const effect: EditorEffect = { id: nextEditorId('fx'), type: 'freeze_frame', start: Math.min(start, Math.max(0, total - 0.05)), duration: clamp(long, 0.3, 5), intensity: 1, target: 'both' };
  return did(followFreezes(state, { ...state, effects: [...state.effects, effect] }), `Freeze ${where}${/\bfor (?:like |about )?\d/.test(words) ? ` for ${secs(effect.duration)}` : ''}`);
}

/* ---------- Sound ---------- */

const NOISES: ReadonlyArray<readonly [RegExp, SfxKind]> = [
  [/\b(?:vine )?boom\b|\bbass\b/, 'bass_boom'], [/\bwhoosh\w*|\bswoosh\w*/, 'whoosh'], [/\bairhorn\b|\bair horn\b/, 'level_up'], [/\b(?:clap\w*|applause)\b/, 'clap'],
  [/\b(?:bell|ding)\b/, 'ding'], [/\bsad (?:trombone|music|sound)\b|\bfail sound\b/, 'womp'], [/\bbuzzer\b|\bwrong (?:answer|sound|noise|buzzer)\b/, 'wrong'], [/\brecord scratch\b|\brewind\b/, 'rewind'], [/\bdrum\s?roll\b/, 'drum_roll'], [/\bpop sound\b/, 'pop'],
  [/\bsuspense\w*\b/, 'tension'], [/\bcamera (?:click|shutter|sound)\b/, 'shutter'], [/\bcoin\b|\bpower ?up\b/, 'level_up'], [/\bpunch sound\b|\bthump\b/, 'thud'],
];
const VOICES: ReadonlyArray<readonly [RegExp, VoiceFxId, string]> = [
  [/\bdeep(?:er)?\b|\blow(?:er)? voice\b|\bmonster\b|\bdemon\b/, 'deep_bass', 'Deeper voice'], [/\bradio\b|\bwalkie\b|\bcomms\b/, 'comms_radio', 'Radio voice'],
  [/\bmegaphone\b|\bmegafone\b|\bbull ?horn\b/, 'megaphone', 'Megaphone voice'], [/\becho\w*\b|\breverb\b|\bcave\b|\bbig room\b/, 'reverb', 'Echo on the voice'],
];

function sound(ask: Ask): Answer | null {
  const { words, state, off, not: no, stay } = ask;
  const { audio } = state;
  const set = (more: Partial<QuickEditorState['audio']>, done: string): Answer => did({ ...state, audio: { ...audio, ...more } }, done);
  if (/\b(?:music|songs?|beats?|lofi|soundtrack|background track)\b/.test(words) && !/\bsing\b/.test(words) && !/\bbeats? ?drop\b/.test(words)) {
    if (stay) return nothing(ask);
    if (off || /\bcut (?:out )?(?:(?:the|my|this|that) )*(?:music|song|beat|soundtrack)\b/.test(words)) return audio.music ? set({ music: null }, 'Removed the music') : miss('There’s no music to remove.');
    if (/\b(?:make|write|generate|create|compose)\b.*\b(?:song|music|beat)\b/.test(words) && !(audio.music && /\bthe (?:song|music|beat)\b/.test(words))) return miss('Tiltup can’t make music. You can add a file you have.', 'music');
    const level = /\b(\d{1,3}) ?%/.exec(words)?.[1];
    if (audio.music && level && !/\d s\b/.test(words)) return Math.abs(audio.music.volume - Math.min(100, Number(level)) / 100) < 0.01 ? miss(`The music is at ${level}% already.`) : set({ music: { ...audio.music, volume: clamp(Number(level) / 100, 0, 1) } }, `Music at ${Math.min(100, Number(level))}%`);
    if (audio.music && /\b(?:quieter|lower|down|louder|up|too loud|too quiet)\b/.test(words)) {
      const up = /\b(?:louder|up|too quiet)\b/.test(words);
      return set({ music: { ...audio.music, volume: clamp(audio.music.volume + (up ? 0.15 : -0.15) * much(words), 0.02, 1) } }, up ? 'Turned the music up' : 'Turned the music down');
    }
    return audio.music ? miss(`“${audio.music.name}” plays all the way through. You can say “music quieter”, “fade the music out” or “remove the music”.`) : miss('Music comes from a file on this device.', 'music');
  }
  const cues = /\b(?:sound effects?|sfx|sounds)\b/.test(words);
  if (cues && off) return stay ? nothing(ask) : audio.sfxCues.length ? set({ sfxCues: [] }, 'Removed the sound effects') : miss('There are no sound effects to remove.');
  if (/\bvoice\b|\bme sound\b|\bmega(?:ph|f)one\b|\bwalkie\b|\becho\w*\b|\breverb\b/.test(words) && !/\b(?:too )?(?:loud|quiet|down)\b/.test(words)) {
    if (/\b(?:first|last) (?:\d|word|line|bit|part)|\bfrom \d/.test(words) || atTime(words) !== null) return miss('A voice effect covers the whole clip. Say it without a time to use it.');
    const voice = VOICES.find(([re]) => re.test(words));
    if (off && audio.voiceFx !== 'none') return set({ voiceFx: 'none' }, 'Normal voice');
    if (/\bnormal\b/.test(words)) return audio.voiceFx === 'none' ? miss('Your voice is normal already.') : set({ voiceFx: 'none' }, 'Normal voice');
    if (voice && !off) return audio.voiceFx === voice[1] ? miss('It has that voice already.') : set({ voiceFx: voice[1] }, voice[2]);
    if (!voice && !off && /\b(?:sounds?|talk) like\b|\bimpression\b|\binto\b/.test(words)) return miss('It can’t copy somebody’s voice. It can make yours deeper, or put it on a radio, in a megaphone or in an echo.');
    // The clip has one sound, so there is no turning up the voice by itself. It says what it did instead.
    if (!off && /\b(?:louder|up|boost|hear)\b/.test(words)) return audio.voiceBoost ? miss('The voice is brought forward already. The clip has one sound, so it can’t turn up the voice alone.') : set({ voiceBoost: true }, 'Brought the voice forward, over the low rumble. It can’t turn up the voice alone');
    if (/\b(?:clear\w*|stand out|better|enhance)\b/.test(words)) return audio.voiceBoost === !off ? miss(off ? 'The voice isn’t boosted.' : 'The voice is boosted already.') : set({ voiceBoost: !off }, off ? 'Voice as recorded' : 'Made the voice clearer');
    if (!voice && !off && !no) return miss('It can make a voice deeper, or put it on a radio, in a megaphone or in an echo.');
  }
  const muted = state.segments.every((s) => s.muted) || audio.masterVolume === 0;
  // “Up” and “down” are about the sound only when it is named, or when nothing else is. “Turn down the saturation” isn’t.
  const heard = /\b(?:volume|sound|audio|loud\w*|quiet\w*|noise|voice)\b/.test(words);
  const bare = (way: string) => new RegExp(`^(?:turn|crank|bring|pump) (?:(?:it|this|that|the (?:clip|video|game|whole thing)) )?${way}(?: (?:a (?:bit|little|lot|tad|touch)|slightly|more|again|by .*|\\d.*))?$`).test(words);
  const loud = (/\b(?:louder|too quiet|(?:can'?t|cannot|hard to|barely) hear|more volume)\b/.test(words) || (heard && /\b(?:up|boost|raise|increase|higher|double)\b/.test(words)) || bare('up')) && !/\bspeed\b/.test(words);
  const hush = (/\b(?:quieter|too loud|less loud)\b/.test(words) || (heard && /\b(?:down|lower|reduce|decrease|softer|halve|half)\b/.test(words)) || /^(?:make (?:it|this) )?(?:a (?:bit|little) )?softer$/.test(words) || bare('down')) && !/\bslow\b/.test(words);
  if (/\bun ?mute\b|\bsound (?:back )?on\b(?! (?:the|my|every|it|at)\b)/.test(words) || (/\bmute\b/.test(words) && no)) {
    return muted ? did({ ...state, segments: state.segments.map((s) => ({ ...s, muted: false })), audio: { ...audio, masterVolume: audio.masterVolume || 1 } }, 'Turned the sound back on') : miss('The sound is on already.');
  }
  const span = stretch(words, ask.total);
  if (span && !no && (/\bmute\w*\b|\bsilen(?:t|ce)\b|\bbleep\b/.test(words) || (off && !cues && /\b(?:sound|audio|volume)\b/.test(words)))) {
    const { from, to } = span;
    if (to - from < 0.1) return miss(`The video is ${secs(ask.total)} long. Say a time inside it.`);
    const { pieces, inside } = cutAt(state, from, to);
    return did({ ...state, segments: pieces.map((s, i) => (inside(i) ? { ...s, muted: true } : s)) }, `Muted ${secs(from)} to ${secs(to)}`);
  }
  if (/\bmuted?\b|\bsilent\b/.test(words) || (off && !no && /\b(?:sound|audio|volume)\b/.test(words) && !cues)) {
    return muted ? miss('It’s muted already.') : did({ ...state, segments: state.segments.map((s) => ({ ...s, muted: true })) }, 'Muted the clip’s sound');
  }
  // “By half” and “by 20 percent” are from where it is now. “To 20 percent” is where it goes.
  const part = /\b(third|quarter|full|max(?:imum)?)\b/.exec(words)?.[1];
  const share = /(\d{1,3}) ?(?:%|percent\b)/.exec(words) ?? (heard && part ? ['', part === 'third' ? '33' : part === 'quarter' ? '25' : '100'] : null);
  const half = /\b(?:half|halve)\b|\btwice as quiet\b/.test(words);
  const twice = /\bdouble\b|\btwice\b/.test(words) && heard && !half;
  if ((share || half || twice) && (heard || bare('up') || bare('down')) && !/\bspeed\b/.test(words)) {
    if (no) return nothing(ask);
    if (part && /full|max/.test(part) && audio.normalize && audio.masterVolume >= 1) return miss('It’s as loud as other posts already. Any louder and the apps turn it back down.');
    const now = audio.normalize ? 1 : audio.masterVolume;
    const n = share ? Number(share[1]) / 100 : 0.5;
    const fall = /\b(?:drop|cut|knock|take|less|off)\b/.test(words);
    const to = twice ? now * 2 : half && !share ? now * 0.5 : /\b(?:to|at)\b/.test(words) || !(loud || hush || fall) ? n : now * (hush || fall ? 1 - n : 1 + n);
    if (to > 1.5) return miss('It goes up to 150% and no louder.');
    const masterVolume = Number(Math.max(0, to).toFixed(2));
    return masterVolume === now && !audio.normalize ? miss(`The volume is at ${Math.round(now * 100)}% already.`) : set({ masterVolume, normalize: false }, `Volume at ${Math.round(masterVolume * 100)}%`);
  }
  if (/\b(?:even(?: out)?|normali[sz]e|balance|level(?: out)?|consistent|fix)\b/.test(words) && /\b(?:audio|sound|volume|loudness|levels?|it out)\b/.test(words) || /\bnormali[sz]e\b/.test(words)) {
    if (off) return audio.normalize ? set({ normalize: false }, 'Loudness as recorded') : miss('The loudness is as recorded already.');
    return audio.normalize ? miss('The loudness is evened out already.') : set({ normalize: true }, 'Evened out the loudness');
  }
  if ((loud || hush) && no) return nothing(ask);
  if ((loud || hush) && (range(words) || atTime(words) !== null || /\b(?:middle|start|end) (?:bit|part)\b/.test(words))) return miss('Volume is for the whole clip. It can silence a part, like “mute 10 to 14”.');
  if (loud) {
    if (!audio.normalize) return set({ normalize: true, masterVolume: Math.max(1, audio.masterVolume) }, 'Made it as loud as other posts');
    return audio.masterVolume < 1 ? set({ masterVolume: 1 }, 'Turned it up') : miss('It’s already as loud as other posts. Any louder and the apps turn it back down.');
  }
  if (hush) return audio.masterVolume <= 0.15 ? miss('That’s as quiet as it goes. Say “mute it” for none.') : set({ normalize: false, masterVolume: Number(clamp((audio.normalize ? 1 : audio.masterVolume) - 0.35 * much(words), 0.1, 1.5).toFixed(2)) }, 'Turned it down');
  const noise = NOISES.find(([re]) => re.test(words))?.[1] ?? ((/\b(?:sound|noise|sfx)\b/.test(words) && named(words, SOUND_ROWS, (row) => row[1])?.[0]) || (cues || /\bsound effect\b/.test(words) ? 'bass_boom' : null));
  if (noise) {
    if (stay || no) return nothing(ask);
    const before = !off && !BEFORE.test(ask.part) && /\bbefore (\d+(?:\.\d+)?)\b/.exec(words);
    if (before) return miss(`Say when the sound should start, like “${noise.replace(/_/g, ' ')} at ${Math.max(0, Math.round(Number(before[1]) - 2))}”.`);
    if (!off && noise === 'bass_boom' && /\bsound effect\b/.test(words) && !/\b(?:bass|boom)\b/.test(words)) return miss('Which sound? Say one by name, like “boom at 10”, “whoosh at 10” or “drum roll at 10”.');
    if (off) return audio.sfxCues.some((c) => c.kind === noise) ? set({ sfxCues: audio.sfxCues.filter((c) => c.kind !== noise) }, 'Removed the sound') : miss('That sound isn’t in it.');
    const { start, where } = spot(ask, AT_END.test(words) && atTime(words) === null ? Math.min(1.5, ask.total) : 0.1);
    return set({ sfxCues: [...audio.sfxCues, { id: nextEditorId('sfx'), kind: noise, time: start, volume: 0.85 }] }, `${SOUND_ROWS.find((r) => r[0] === noise)![1]} ${where}${/\bair ?horn\b/.test(words) ? '. It has no airhorn' : ''}`);
  }
  if (/\b(?:sound|audio|volume)\b/.test(words) && !stay && !no) return miss('For the sound, say “louder”, “quieter”, “mute it”, “deeper voice” or “add a boom”.');
  return null;
}

/* ---------- Effects ---------- */

/** What people call them. The first that fits wins, so the longer ones come first. */
const FX_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:cinema|black|movie) bars\b|\bletterbox\b/, 'letterbox'], [/\bzoom blur\b/, 'zoom_blur'], [/\bcrash zoom\b/, 'crash_zoom'],
  [/\b(?:shak(?:e|es|y|ing)|earthquake|rumble|quake|vibrat\w*)\b/, 'quake'], [/\bwobbl\w*\b|\bhand ?held\b/, 'handheld'],
  [/\b(?:lightning|thunder)\b/, 'lightning'], [/\bstrobe\b/, 'party'], [/\bflash\w*\b/, 'white_out'],
  [/\b(?:vhs|camcorder|old tape|cassette|video ?tape)\b/, 'tape'], [/\bold (?:film|movie|timey|time)\b|\bsilent film\b|\bfilm (?:effect|scratches)\b|\bcrackl\w*\b/, 'old_film'],
  [/\bglitch\w*\b/, 'signal_loss'], [/\b(?:rgb|chromatic)\b/, 'rgb_split'], [/\bscan ?lines?\b|\bcrt\b/, 'scanlines'], [/\b(?:tv )?static\b/, 'static'],
  [/\b(?:confetti|celebrat\w*)\b/, 'confetti'], [/\b(?:explo\w+|shock ?wave|blast)\b/, 'boom'], [/\b(?:fire|flames?|embers|burning)\b/, 'embers'],
  [/\bsnow\w*\b/, 'snow'], [/\brain(?:y|ing)?\b/, 'rain'], [/\b(?:hearts?|love)\b(?! ?beat)/, 'hearts'], [/\b(?:sparkl\w*|glitter|stars)\b/, 'sparkle'], [/\bbubbles?\b/, 'bubbles'],
  [/\bspot ?light\b/, 'spotlight'], [/\b(?:magnif\w*)\b/, 'magnify'], [/\b(?:circle|ring)\b/, 'circle_it'], [/\barrows?\b|\bpoint (?:at|to)\b/, 'arrow'], [/\b(?:target|crosshair|lock on)\b/, 'target'],
  [/\bcount ?downs?\b|\b3 ?2 ?1\b/, 'countdown'], [/\bprogress bar\b|\btime ?bar\b/, 'progress'], [/\bend (?:card|screen)\b/, 'end_card'],
  [/\bheart ?beat\b/, 'heartbeat'], [/\b(?:puls\w*|throb\w*|bop)\b/, 'pulse'], [/\bspin\w*\b/, 'spin_in'], [/\bbounc\w*\b/, 'bounce'], [/\bsway\w*\b/, 'sway'], [/\btilt\b/, 'tilt_snap'],
  [/\bpixel\w*\b/, 'pixelate'], [/\bcensor\w*\b|\bmosaic\b/, 'censor'], [/\bdream\w*\b|\bhaz[ye]\b/, 'dream'], [/\bglow\w*\b/, 'glow'], [/\b(?:lens|sun) ?flare\b/, 'flare'], [/\blight leaks?\b/, 'light_leak'],
  [/\b(?:negative|invert\w*)\b/, 'invert'], [/\b(?:speed|anime|comic|manga) lines?\b/, 'speed_lines'], [/\b(?:comic|cartoon|sketch|drawing|anime)\b/, 'ink_lines'], [/\bnight ?vision\b/, 'night_scope'],
  [/\b(?:recording|rec) (?:overlay|screen|frame|effect)\b|\bviewfinder\b/, 'viewfinder'], [/\bpolaroid\b/, 'instant_photo'], [/\bparty\b|\bdisco\b/, 'party'],
  [/\bmirror (?:effect|look)\b|\bkaleidoscope\b/, 'mirror'], [/\bblur\w*\b/, 'blur_in'],
];
/** These are how a whole video looks, not something that happens in it. */
const ALL_THROUGH = new Set(['old_film', 'tape', 'scanlines', 'viewfinder', 'letterbox', 'film_strip', 'burnt_edge', 'snow', 'rain', 'embers', 'bubbles', 'petals', 'mirror', 'mirror_up', 'twin', 'quad', 'strips', 'soft_edges', 'tilt_shift', 'dream', 'halftone', 'ink_lines', 'night_scope', 'duo_violet', 'duo_ember', 'progress', 'party', 'handheld']);

function fades(ask: Ask): Answer | null {
  const { words, state, off, not: no, stay, total } = ask;
  if (!/\bfad(?:e|es|ing)\b/.test(words) || /\bbetween\b|\btransitions?\b/.test(words)) return null;
  const song = state.audio.music;
  if (/\b(?:music|song|beat)\b/.test(words)) {
    if (!song) return miss('Music comes from a file on this device.', 'music');
    const [start, end] = [/\bin\b/.test(words) || AT_START.test(words), /\bout\b/.test(words) || AT_END.test(words)];
    const len = off || no ? 0 : 1.5;
    return did({ ...state, audio: { ...state.audio, music: { ...song, ...(start || !end ? { fadeIn: len } : {}), ...(end || !start ? { fadeOut: len } : {}) } } }, len ? 'Faded the music' : 'Took the fade off the music');
  }
  const ids = ['fade_in', 'fade_out'];
  const has = state.effects.filter((e) => ids.includes(e.fx ?? ''));
  if (stay || no) return nothing(ask);
  if (off) return has.length ? did({ ...state, effects: state.effects.filter((e) => !has.includes(e)) }, 'Removed the fade') : miss('There’s no fade to remove.');
  if (/\b(?:from|to) (?!black\b|dark\b|the\b)(?:white|red|blue|green|yellow|pink|purple|orange|gr[ae]y|color)\b/.test(words)) return miss('It fades from black and to black. For white, say “flash at the start”.');
  const out = /\bout\b|\bto (?:black|dark)\b/.test(words) || AT_END.test(words);
  const both = /\bboth\b|\bstart and end\b/.test(words) || (!out && !/\bin\b|\bfrom black\b/.test(words) && !AT_START.test(words));
  const want = both ? ids : [out ? 'fade_out' : 'fade_in'];
  // “Fade out over the last 2 seconds”
  const said = both ? null : new RegExp(`\\b(?:${out ? 'last' : 'first'}|over|for|takes?) (\\d+(?:\\.\\d+)?) s\\b|\\b(\\d+(?:\\.\\d+)?) s (?:long )?fade\\b`).exec(words);
  const long = said ? Math.min(Number(said[1] ?? said[2]), total) : null;
  let next = state;
  for (const id of want) if (!has.some((e) => e.fx === id)) next = addFx(next, { ...fxSpec(id)!, ...(long ? { seconds: long } : {}) }, id === 'fade_in' ? 0 : total).state;
  if (next === state) return miss('It already fades there.');
  return did(next, both ? 'Fades in and out' : long ? `Fades ${out ? 'to black' : 'in'} for the ${out ? 'last' : 'first'} ${secs(long)}` : out ? 'Fades to black at the end' : 'Fades in at the start');
}

function transitions(ask: Ask): Answer | null {
  const { words, state, off, stay } = ask;
  const cut = named(words, TRANSITION_ROWS, (row) => row[1]);
  if (!/\btransitions?\b|\bbetween\b(?! (?:it|me|him|her|us|my|\d))|\bevery cut\b|\bwipes?\b|\bcross ?-?(?:fade|dissolve)\b|\bdissolve\b|\bwhip pan\b/.test(words)) return null;
  if (stay) return nothing(ask);
  if (off) return state.segments.some((s) => s.transitionIn) ? did({ ...state, segments: state.segments.map((s) => ({ ...s, transitionIn: null })) }, 'Removed the transitions') : miss('There are no transitions to remove.');
  if (state.segments.length < 2) return miss('A transition goes between two pieces, and this is one. Split the clip or cut the pauses first.');
  const [id, name] = cut ?? TRANSITION_ROWS.find(([key]) => key === (/\bwipe/.test(words) ? 'wipe_left' : /\bglitch/.test(words) ? 'glitch' : /\bflash/.test(words) ? 'flash_cut' : /\bwhip/.test(words) ? 'whip_pan' : /\bzoom/.test(words) ? 'zoom_in' : /\bspin/.test(words) ? 'spin' : /\bslide/.test(words) ? 'slide_over' : /\bblack/.test(words) ? 'dip_black' : 'dissolve'))!;
  if (state.segments.slice(1).every((s) => s.transitionIn === id)) return miss(`Every cut has ${name.toLowerCase()} already.`);
  return did({ ...state, segments: state.segments.map((seg, i) => (i ? { ...seg, transitionIn: id } : seg)) }, `${name} on every cut`);
}

function effects(ask: Ask): Answer | null {
  const { words, state, off, not: no, stay, total } = ask;
  if (/\b(?:effects?|animations?|fx)\b/.test(words) && off && !FX_WORDS.some(([re]) => re.test(words)) && !named(words, FX, (r) => r.name)) {
    return no ? nothing(ask) : state.effects.length ? did(followFreezes(state, { ...state, effects: [] }), 'Removed the effects') : miss('There are no effects to remove.');
  }
  const combo = named(words, COMBOS, (row) => row.name);
  const byName = named(words, FX, (row) => row.name);
  const word = FX_WORDS.find(([re]) => re.test(words))?.[1];
  const id = byName?.id ?? word;
  if (!combo && !id) return null;
  if (stay) return nothing(ask);
  if (off) {
    const ids = combo ? combo.fx.map(([f]) => f) : id === 'boom' ? ['shockwave', 'crash_zoom'] : id === 'quake' ? ['quake', 'handheld', 'jolt'] : id === 'signal_loss' ? ['signal_loss', 'rgb_split', 'static', 'tracking'] : id === 'white_out' ? ['white_out', 'lightning', 'invert'] : [id!];
    const gone = (e: EditorEffect) => (e.type === 'fx' ? ids.includes(e.fx ?? '') : (e.type === 'shake' && id === 'quake') || (e.type === 'flash' && id === 'white_out'));
    const name = !byName && id === 'quake' ? 'shake' : !byName && id === 'white_out' ? 'flash' : (combo?.name ?? fxSpec(id)?.name ?? 'explosion').toLowerCase();
    return state.effects.some(gone) ? did({ ...state, effects: state.effects.filter((e) => !gone(e)) }, `Removed the ${name}`) : miss(no ? `There won’t be one. It has no ${name}.` : `There’s no ${name} to remove.`);
  }
  // “Turn down the shake” never adds one.
  if (/\b(?:less|reduce|lower|decrease|softer|weaker|gentler|too (?:much|strong))\b|\b(?:turn|tone|dial|bring|calm)(?: \w+){0,4} down\b/.test(words)) {
    const mine = state.effects.filter((e) => (e.type === 'fx' ? e.fx === id : (e.type === 'shake' && id === 'quake') || (e.type === 'flash' && id === 'white_out')));
    const name = (combo?.name ?? fxSpec(id)?.name ?? word ?? 'effect').toLowerCase();
    if (!mine.length) return miss(`There’s no ${id === 'quake' ? 'shake' : name} to turn down.`);
    return did({ ...state, effects: state.effects.map((e) => (mine.includes(e) ? { ...e, intensity: Number(clamp(e.intensity * (1 - 0.35 * much(words)), 0.1, 1).toFixed(2)) } : e)) }, `Softer ${id === 'quake' ? 'shake' : name}`);
  }
  if (combo || id === 'boom') {
    const spec = combo ?? comboSpec('big_moment')!;
    const { start, where } = spot(ask, 0.6);
    const added = addCombo(state, spec, start);
    return added.error ? miss(added.error) : did(added.state, `${combo ? spec.name : 'Shockwave and a boom'} ${where}`);
  }
  const spec = fxSpec(id)!;
  // “A countdown from 5” counts five seconds. The 5 isn’t a place.
  const count = spec.id === 'countdown' ? /\bfrom (10|[1-9])\b(?!:|\.\d|(?: s)? ?(?:to|-|until|till)\b)/.exec(words) : null;
  if (count) return effects({ ...ask, words: words.replace(count[0], `for ${count[1]} s`).replace(/\bcount ?down for (\d+) s (.*)$/, 'countdown $2 for $1 s') });
  const timed = atTime(words) !== null || AT_END.test(words) || AT_START.test(words) || LOUD.test(words);
  // “Rain from 5 to 15”, “snow for the last 4 seconds”, “glitch at 5 for 2 seconds”
  const over = range(words) || /\b(?:first|last) \d+(?:\.\d+)? s\b/.test(words) ? stretch(words, total) : null;
  const lasts = over ? null : /\bfor (\d+(?:\.\d+)?) s\b/.exec(words);
  const long = over ? over.to - over.from : lasts ? Math.min(Number(lasts[1]), total) : spec.seconds;
  const through = ALL.test(words) || (!timed && !over && !lasts && ALL_THROUGH.has(spec.id));
  if (through && state.effects.some((e) => e.fx === spec.id && e.duration >= total - 0.1)) return miss(`${spec.name} is on all the way through already.`);
  const { start, where } = through ? { start: 0, where: 'all the way through' } : over ? { start: over.from, where: over.where } : spot(ask, Math.min(long, total));
  if (state.effects.some((e) => e.fx === spec.id && Math.abs(e.start - start) < 0.1)) return miss(`${spec.name} is there already.`);
  const added = addFx(state, { ...spec, seconds: through ? total : long, ...(spec.id === 'countdown' && (over || lasts) ? { label: String(clamp(Math.round(long), 1, 10)) } : {}) }, start);
  return added.error ? miss(spec.flashes ? 'There’s a flash right next to that. Two so close can harm people who are sensitive to flashing.' : added.error) : did(added.state, `${spec.name} ${where}${lasts && !through ? ` for ${secs(long)}` : ''}`);
}

/* ---------- Everything else ---------- */

function hook(ask: Ask): Answer | null {
  const { words, state, found, off, stay } = ask;
  if (!/\b(?:hook|teaser)\b/.test(words) && !(/\b(?:start|open|begin|lead)\b.*\bwith\b/.test(words) && LOUD.test(words)) && !(/\bfirst\b/.test(words) && !/\d/.test(words) && /\b(?:loud|loudest|best|funny|funniest|good|crazy|main) (?:part|bit|moment)\b/.test(words))
    && !(AT_START.test(words) && /\b(?:hits? hard\w*|punch\w*|stronger|harder|grab\w*|catch\w*|attention|more (?:exciting|interesting|hype))\b/.test(words))) return null;
  if (stay) return nothing(ask);
  if (off) { const next = removeHookTeaser(state); return next === state ? miss('It has no opening hook to remove.') : did(next, 'Removed the opening hook'); }
  if (found.loudest === null) return miss('There’s no loud moment to open with.');
  if (state.segments.some(isHookSegment)) return miss('It opens on the loudest moment already.');
  return did(addHookTeaser(state, Math.max(0, found.loudest - 0.2)), 'Opens with a second of the loudest moment');
}

/** Things it’s right to say no to, and what there is instead. */
function cannot({ part, words, off, state }: Ask): Answer | null {
  // “Every time my dog barks”, “the part where I fall”: only what is loud or quiet can be found.
  const when = /\b(?:when(?:ever)?|where|until|till|(?:every|each) time|as soon as|(?:the|that|this) (?:part|bit|moment|second|scene) (?:when|where|that)?) ?((?:i|he|she|we|they|you|somebody|someone|my \w+|his \w+|her \w+|the \w+)\b .+)$/.exec(words)?.[1];
  if (when && !LOUD.test(when) && !/^i am\b|\b(?:loud\w*|quiet\w*|silen\w*|talk\w*|nothing|clip|video|playhead|starts?|ends?|begins?|says?|saying|said|over|done)\b|\d/.test(when)
    || /\b(?:whoever|whichever|who(?: is|s|'s)?) (?:is )?(?:talking|speaking|winning|there)\b/.test(words)
    || /\b(?:part|bit|moment|time|where|when) (?:where |when )?(?:i|he|she|we|they|somebody|someone) (?:say|says|said|mention\w*)\b/.test(words) && !/\b(?:captions|title)\b/.test(words) && !/^(?:(?:cut|trim|remove|delete|take out) )/.test(words)) {
    return miss('It can’t see or hear what happens in the clip, only what is loud or quiet. Say the seconds, or “the loudest part”.');
  }
  if (/https?:\/\/|\bwww\.|\b[\w-]+\.(?:tv|com|gg|be|net|live)\b/i.test(part)) return miss('It can’t fetch a video from a link. Save the clip to this device, then open it from Clips.');
  if (/\b(?:followers?|subscribers?|famous|more (?:views|viewers|likes)|money)\b/.test(words)) return miss('It can’t get you followers. A strong first second and captions help people stay.');
  if (/\b(?:remove|erase|hide|delete|rid|take out|cut out)\b.*\b(?:guy|person|man|woman|girl|boy|people|someone|somebody|friend|viewer|kid|cat|dog|hud|kill ?feed|chat|overlay|alerts?)\b/.test(words) && !/\bcaptions\b/.test(words)) return miss('It can’t take something out of the picture. It can cut that part, or crop the picture so it’s outside.');
  if (/\b(?:remove|mute|delete|silence|take out)\b.*\b(?:friend\w*|his|her|their|other (?:guy|person)\w*|teammate\w*|someone\w*) (?:voice|talking|audio)\b/.test(words)) return miss('It can’t take one person out of the sound. It can silence a part, like “mute 10 to 14”.');
  if (/\b(?:put|add|give|stick|place)\b.*\b(?:on|over|to|onto) (?:my|his|her|their) (?:head|face|eyes?|shoulders?|hand|body|nose)\b/.test(words) && !/\b(?:captions|text|title|zoom|blur|camera|spotlight|circle|arrow)\b/.test(words)) return miss('It can’t put things on a person. A sticker from a picture you have can sit in one place on the video.', 'sticker');
  if (/\b(?:find|get|search|grab|look for)\b.*\b(?:meme|gif|stock|footage|clip|song)\b/.test(words) && /\b(?:me|some|an?)\b/.test(words) && !/\b(?:rid|shorter|smaller)\b/.test(words)) return miss('It can’t look for things online. Add a picture or a song you have on this device.');
  if (/\b(?:look|be) (?:less |more |not )?(?:tired|younger|older|thinner|prettier|slimmer|awake|sick)\b/.test(words)) return miss('It can’t change a face. “Brighter” or “warmer” helps a tired picture.');
  if (/\bwatermark\b/.test(words) && off && !state.stickers.length) return miss('It can’t take a watermark out of the footage. It can crop the picture so it’s outside.');
  if (/\b(?:swap|replace|change) (?:my|his|her|their|the) (?:face|head|hair|clothes|shirt)\b/.test(words)) return miss('It can’t change what’s in the footage.');
  if (/\b(?:download|grab|get|find|fetch|import)\b.*\b(?:stream|vod|twitch|youtube|internet|online)\b/.test(words)) return miss('It can’t fetch a video. Save the clip to this device, then open it from Clips.');
  if (/\bmy (?:character|guy|player)\b|\bmake (?:me|him|her|them) (?:do|say|jump|win|dance|fly|look)\b|\badd (?:my friend|a person|someone|somebody|people)\b/.test(words)) return miss('It can’t change what happens in the footage. It can cut, zoom and time what’s there.');
  if (/\bfad\w*\b/.test(words) && /\b(?:sound|audio|volume)\b/.test(words)) return miss('It can’t fade the clip’s sound yet. It can fade the picture, or turn the sound up or down.');
  if (/\btranslat\w*\b|\b(?:in|to|into) (?:spanish|french|german|japanese|portuguese|korean|chinese|italian|arabic|hindi|russian|english)\b|\bdub(?:bed|bing)?\b/.test(words)) return miss('It can’t translate yet. Captions come in the language that was spoken, and you can type over them.');
  if (/\brevers\w*\b|\bbackwards?\b/.test(words)) return miss('It can’t play a clip backwards yet.');
  if (/\bloop\w*\b/.test(words)) return miss('There’s nothing to set. TikTok, Reels and Shorts loop every video.');
  if (/\b(?:background (?:noise|sound|hum)|noise (?:reduction|removal)|denoise|hiss|echo)\b/.test(words) && (off || /reduc|removal|denoise|less|remove|clean|fix/.test(words))) return miss('It can’t clean up noise yet. “Make my voice clearer” brings the voice forward.');
  if (/\b(?:green ?screen|(?:remove|change|replace|swap|new) (?:out )?(?:the |my )?background|cut ?out (?:me|my))\b/.test(words)) return miss('It can’t take out a background. It can fill the screen, or show the whole picture over a blur.');
  if (/^(?:circle|highlight|outline|ring|point (?:at|to)|track|follow) (?:my|his|her|their|the) (?:face|head|eyes?|hands?|character|player|guy|enemy|gun|person|ball)\b/.test(words)) return miss('It can’t find that in the picture by itself. “Circle at 9” puts a circle in the middle at 9 s.');
  if (/\bsepia\b/.test(words) && !off) return miss('There’s no sepia. The nearest are “warmer” and “old film”.');
  if (/\b(?:4 ?[:x] ?5|5 ?[:x] ?4|4 ?[:x] ?3|3 ?[:x] ?4|21 ?[:x] ?9)\b/.test(words)) return miss('It makes tall (9:16), square (1:1) and wide (16:9) videos. The nearest to that is “make it square”.');
  if (/\bblur\w*\b.*\b(?:face|person|name|people|plate|chat|him|her|them)\b/.test(words)) return miss('It can’t follow a face to blur it. “Hide the middle” covers the center of the picture.');
  if (/\b(?:mirror|flip) (?:it|this|(?:the|my) (?:video|clip|picture|image|camera|face)|horizontally|vertically)\b|^(?:mirror|flip)$|\brotat\w*\b|\b(?:spin|turn|tip) (?:it|this|the (?:video|clip|picture))\b.*\b(?:90|180|270|sideways|upright|around|over|on its side)\b|\bupside down\b/.test(words)) return miss('It can’t flip or turn the picture. The “mirror effect” reflects one half onto the other.');
  if (/\b(?:ai|generate|deep ?fake|face ?swap|avatar)\b.*\b(?:image|video|voice|person|clip|scene|b ?-?roll)\b|\bb ?-?roll\b|\bvoice ?over\b|\btext to speech\b|\bnarrat\w*\b/.test(words)) return miss('It only works with your own clip. It doesn’t make footage or voices.');
  if (/\b(?:generate|create|draw|animate)\b.*\b(?:of|me|intro|scene|image|picture)\b/.test(words)) return miss('It only works with your own clip. It doesn’t make footage or voices.');
  if (/\b(?:another|second|two|multiple|more|other) (?:clips?|videos?)\b|\bcombine\b|\bmerge\b/.test(words)) return miss('It works on one clip at a time.');
  if (/\b(?:[248]k|720p?|480p?|360p?|1440p?|2160p?|resolution|upscale)\b/.test(words) || /^1080p?$/.test(words)) return miss('It saves at 1080 across, the size the apps show.');
  if (SAVES.test(words) && /\b(?:gif|mov|webm|avi|mkv|prores)\b/.test(words)) return miss('It saves an MP4, which every app takes. It can’t make another kind of file.');
  if (/\bas (?:an? )?(?:mp3|wav|m4a)\b|\bto (?:mp3|wav)\b/.test(words) || SAVES.test(words) && /\b(?:mp3|wav|m4a)\b|\b(?:only|just) the (?:sound|audio)\b|\b(?:sound|audio) only\b/.test(words)) return miss('It saves the video. It can’t save the sound by itself.');
  return null;
}

const SAVES = /\b(?:save|download|export|render)\b/;
const RATE = /(?:\b(?:at|in|to|with) )?(?:a )?\b(\d{2,3}) ?(?:fps|hz|frames?(?: (?:a|an|per|1|each|every) ?s(?:ec(?:ond)?)?)?(?: rate)?|p(?= ))(?=\s|$)/;
/** Said with a save, but nothing to change: what it always saves, and where the file goes. */
const PLAIN_SAVE = new Set('save download export render finish finished done how where do does can to i im am ready now the a an this that it my me final whole full video clip file edit mp4 as in for from and then please on onto computer phone device laptop desktop pc mac gallery photos folder files camera roll hd 1080 1080p high good best quality out right away so could you get when time all if its is'.split(' '));

/**
 * “Save it as a square at 60 frames a second” is a save, a rate and a shape. The rate and the shape
 * are read first, so nothing it was asked for is left out without a word.
 */
function saving(ask: Ask, read: (words: string, state: QuickEditorState) => Answer | null): Answer | null {
  const { words, state, off, not: no, stay } = ask;
  const asked = SAVES.test(words);
  if (asked && no) return nothing(ask);
  let next = state;
  const done: string[] = [];
  let rest = words;
  const m = RATE.exec(words) ?? (asked ? /\b(?:at|in) (\d{2,3})(?=$| (?:and|as|for|to)\b)/.exec(words) : null);
  if (m) {
    const fps = Number(m[1]);
    if (off || stay) return state.fps === fps && !stay ? miss(`Say which rate to use, like “${fps === 60 ? 30 : 60} frames a second”.`) : nothing(ask);
    if (fps !== 30 && fps !== 60) return miss(`It saves at 30 or 60 frames a second, not ${fps}.`);
    if (state.fps !== fps) { next = { ...state, fps }; done.push(`${fps} frames a second`); }
    rest = `${words.slice(0, m.index)} ${words.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
    if (!asked && rest.split(' ').every((w) => PLAIN_SAVE.has(w) || /^(?:make|set|use|change|switch|put|run|frame|rate|be|smooth\w*|speed|want|play)?$/.test(w))) return done.length ? did(next, done) : miss(`It’s ${fps} frames a second already.`);
  } else if (!asked) return null;
  const finish = (): Answer => (!asked ? done.length ? did(next, done) : miss(`It’s ${next.fps} frames a second already.`) : done.length ? did(next, done, 'save') : { act: 'save' });
  if (asked && /^how\b/.test(words)) return finish();
  if (rest.split(' ').every((w) => !w || PLAIN_SAVE.has(w))) return finish();
  // Only what the save is told to be is read here. “I saved the best till last” is about something else.
  const head = /^(?:(?:now|then|and|please|ready to|im ready to|time to) )*(?:save|download|export|render)\b/.test(words);
  if (asked && !head) return done.length ? did(next, done, 'save') : null;
  const more = rest.replace(SAVES, ' ').replace(/^\s*(?:(?:it|this|that|the (?:video|clip|file)|a|an|my (?:video|clip))\b\s*)?(?:(?:as|in|for|with|to)\b\s*)?(?:an? )?/, '').replace(/\bmp4\b/, ' ').replace(/\s+/g, ' ').trim();
  const got = more ? read(spelled(more, KNOWN), next) : null;
  if (!got || 'miss' in got) {
    // It is that way already, so there is only the saving left to do.
    if (got && /\balready\b/.test(got.miss)) return finish();
    const why = got ? got.miss : `I couldn’t match “${more}” to anything Tiltup does.`;
    return done.length ? did(next, done) : miss(asked ? `${why} Nothing was saved.` : why, got?.act);
  }
  if (!('state' in got)) return done.length ? did(next, done, got.act) : got;
  return did(got.state, [...done, ...[got.done].flat()], asked ? 'save' : got.act);
}

function acts(ask: Ask): Answer | null {
  const { words, state, off } = ask;
  if (/^(?:undo|undo (?:that|it|this|(?:the |that |my )?last .*)|(?:oops )?go back(?: one)?|(?:oops )?take (?:that|it|the last|that last)(?: (?:one|thing|bit|change|edit))? back|revert(?: that| it)?|never ?mind|oops|not like (?:that|this)|(?:i )?(?:hate|no) (?:it|that|this)|(?:thats|that is|it is) (?:worse|bad|ugly|wrong|not it)|put (?:that|it) back|(?:put |take |set |bring |change )?(?:it |that |this )?back (?:to )?(?:how|the way|what|like) it was(?: before)?)$/.test(words)) return { act: 'undo' };
  if (/^(?:start (?:over|again|fresh)|(?:start )?from scratch|reset(?: (?:everything|it|this|all|the (?:clip|video|edit)))?|(?:clear|scrap|bin|trash|wipe|ditch|delete|lose) (?:everything|all|it all|all of it)|(?:a )?(?:fresh|clean) (?:slate|start)|undo (?:everything|all(?: of it)?)|remove everything|(?:clear|scrap|wipe|delete|remove|undo|reset) (?:all )?(?:of )?(?:my |the |these )?(?:edits|changes)|(?:go )?back to the original|(?:put |take |set |bring |change )?(?:it |everything |that |this )?all back (?:to )?(?:how|the way|what|like) it was(?: before)?|put everything back(?: (?:to )?(?:how|the way|what|like) it was(?: before)?)?|original(?: (?:clip|video))?)$/.test(words)) return { act: 'reset' };
  if (/^(?:(?:im|i am|we are|were|all|it is|this is) )?(?:done|finished|finish(?: (?:it|this|up|the (?:video|clip)))?)$|^(?:give|send|hand) me (?:it|this|the (?:file|video|clip|mp4|final (?:video|clip)))$/.test(words) && !off) return { act: 'save' };
  if (/^(?:redo(?: (?:it|that|this))?|bring (?:it|that|them) back|(?:i )?(?:want|liked) (?:it|that) back|.*\b(?:before|undo) (?:i pressed |the |my )?(?:the )?undo)$/.test(words)) return miss('To bring back something you undid, press the Redo arrow.');
  if (/\bschedul\w*\b/.test(words)) return miss('It can’t post at a set time. It can save the video and write the post for you.', 'post');
  if (/\b(?:post|publish|upload|share|hashtags?|description)\b/.test(words) && !off) return { act: 'post' };
  // “Put it on YouTube” is about posting. “Put it in TikTok shape” is about the picture.
  if (PUT_UP.test(words) && !off) return { act: 'post' };
  if (/\b(?:logo|stickers?|emojis?|emotes?|watermark|image|photo|meme|gif|png)\b/.test(words)) {
    if (off) return state.stickers.length ? did({ ...state, stickers: [] }, 'Removed the stickers') : miss('There are no stickers to remove.');
    if (/\bgif\b/.test(words) && !/\b(?:add|put|place|stick|on top|overlay|insert)\b/.test(words)) return miss('It saves an MP4 video, not a GIF. To put a GIF on the video, add it as a sticker.', 'sticker');
    return miss('A picture comes from a file on this device.', 'sticker');
  }
  return null;
}

/** Nothing particular was asked for, so it does the things that nearly always help. */
function vague(ask: Ask): Answer | null {
  const { words, state, found, off, not: no, stay } = ask;
  if (/^(?:help|what (?:can|do) (?:you|i|it|this) (?:do|say|type|ask).*|what.*(?:can|could) (?:i|you).*|how (?:does|do) .*|commands|options|examples?|hi|hello|test|idk(?!.*\b(?:good|whatever|best|better)\b).*|i dont know(?!.*\b(?:good|whatever|best|better)\b).*|.*\bcringe\b.*|(?:it |this )?(?:looks?|feels?|is) (?:weird|off|wrong|bad)|what should.*|not sure.*|what|suggest\w*|ideas?|any ideas?.*|meh|less|more|something(?: is|s)? (?:off|wrong|missing).*|i cant tell.*)$/.test(words)) {
    return miss('Say it in your own words: “make it shorter”, “captions bigger”, “black and white”, “slow motion on the loud part”, “title “Wait for it”” or “cut the first 2 seconds”.');
  }
  // Something particular was asked for and not understood. Doing a lot of other things isn’t an answer to it.
  if (no || off || stay || /\b(?:again|colors?|front|captions|titles?|(?:part|bit|moment) to)\b/.test(words) || /\b(?:cut|trim|remove|delete|chop|snip|mute|rotate|flip|before|after|until|start it|end it|put|split)\b/.test(words)) return null;
  // “OK, looks good” is about what’s there, not something to do.
  if (/^(?:nice|great|perfect|awesome|amazing|cool|love it|lovely)(?: (?:one|job|work))?$/.test(words) || /^(?:it |this |that |all )*(?:looks?|is|seems?|sounds?) (?:so |very |pretty |all )?(?:good|great|nice|perfect|amazing|awesome|cool|sick|fine)(?: (?:now|to me))?$/.test(words)) return miss('Glad you like it. To keep it, press “Save the video”.');
  const excite = /\b(?:exciting|hype\w*|boring|energy|energetic|intense|crazy|wild|viral|engaging|epic|dramatic|attention|fun(?:ny|nier)?|cooler|awesome|sick|fire|dynamic|like (?:those|the|a) .*(?:clips?|videos?|edits?|streamers?|youtubers?)|spic[ey]\w*|catchy|insane|hard|streamers do|montage)\b/.test(words);
  const good = /\b(?:ready|good|better|nice(?:r)?|great|best|perfect|professional|pro|improve|fix|enhance|polish|clean (?:it|this)? ?up|everything|it all|all (?:of )?(?:it|the work)|for me|magic|auto(?:matic\w*)?|edit (?:it|this)|do (?:it|your thing|something)|surprise me|amazing|cool|pop|presentable|optimi[sz]e|work|whatever)\b/.test(words);
  if (!excite && !good) return null;
  const ready = makeReady(state, ask.whole ? { ...found, silences: [] } : found, state.aspect === '16:9' ? '9:16' : state.aspect);
  let next = ready.state;
  const done = [...ready.done];
  // It was ready before anybody asked, so “better” has to mean something they can see.
  const more = excite || !done.length;
  if (more) {
    const loud = loudestNow(next, found.loudest);
    if (loud !== null && !next.effects.some((e) => e.fx === 'shockwave')) {
      const boom = addCombo(next, comboSpec('big_moment')!, loud);
      if (!boom.error) { next = boom.state; done.push('Added a hit on the loudest moment'); }
    }
    if (next.colorLook === 'none') { next = { ...next, colorLook: excite ? 'vivid_gamer' : 'clean_pop' }; done.push(`${lookLabel(next.colorLook)} look`); }
  }
  // Words on the screen help more than anything else here, and they are one press away.
  // “Make it ready” is the name of a thing it does. “Make it better” could be anything.
  const guess = !/\bready\b/.test(words) && { guess: true as const };
  return done.length ? { ...did(next, done, state.captions.lines.length ? undefined : 'captions'), ...guess } : miss(ready.left[0] ?? 'There’s nothing left to do. It’s ready.');
}

const INTENTS = [acts, respell, titles, captions, hook, freeze, trims, transitions, fades, zoom, speed, sound, frame, shape, color, effects, vague];

const KNOWN: ReadonlySet<string> = new Set([
  ...'the a an it this that clear file chop shave snip axe make shorter longer remove pauses silence quiet black white captions subtitles bigger smaller larger higher lower move left right center middle top bottom camera corner face title headline text add put cut trim first last seconds second start beginning end from until keep only zoom loudest loud moment part slow motion fast faster speed double half freeze frame shake flash glitch confetti transition transitions between fade mute volume sound audio louder quieter music square vertical landscape horizontal portrait tiktok instagram youtube shorts reels crop fill screen whole picture entire full background blur blurry warm warmer cold colder cooler vintage retro cinematic vivid vibrant colorful color colors brighter darker contrast saturation bright dark filter look normal original undo reset save download export share post hook boring exciting better good ready effects effect sticker logo emoji voice deeper echo clearer grayscale yellow green blue pink purple orange white style change with without turn off show hide delete like more less much little some every cut cuts video clip please want need time zooming moving style bars borders sides stop dont never keep leave please spotlight countdown explosion progress mirror reverse translate swap grab stick stack loop best funny funniest biggest over again everything sing song this what sound already enough throw away rest instead kindly possible difficult rather because thats that they them there here where when which while who how why think know really very just game gameplay play player kill kills team chat stream streamer friend friends time long short huge tiny level round match people person thing things stuff kind sort same other others after before again under over into onto down good nice best great love hate beach place room house world walk walking talk talking said says saying look looks looking feel feels part parts clip clips ones mine yours your their about around against between next last back front side wide high also still even more most than then well work works working right wrong with without have been were does done will would could should might must let lets come came goes went gone take took make made find found tell told ask asks see seen saw watch watched'.split(' '),
  ...[...FX, ...COMBOS].flatMap((row) => row.name.toLowerCase().split(/[^a-z]+/)), ...LOOK_ROWS.flatMap((row) => row[1].toLowerCase().split(/[^a-z]+/)),
].filter((w) => w.length > 2));

/** What things in the library are called, so “heat” isn’t put right to something else. */
const NAMES: ReadonlySet<string> = new Set([...KNOWN, ...[...SOUND_ROWS.map((row) => row[1]), ...TRANSITION_ROWS.map((row) => row[1]), ...CAPTION_ROWS.map((row) => row[1])].flatMap((name) => name.toLowerCase().split(/[^a-z]+/))].filter((w) => w.length > 2));

/** In KNOWN so a typo of them is put right, but about what’s in the clip or in somebody’s life, not about editing. */
const ELSEWHERE: ReadonlySet<string> = new Set('beach place room house world walk walking person people friend friends watch watched saw seen came comes goes went found told asks'.split(' '));
/** Words that ask for something here, or that say how, how much or how politely. */
const USUAL: ReadonlySet<string> = new Set([...`applause clapping portrait mode ways i it im you u we he she is am be been are was has got get gets of in on at to by or if my me so as up its ur r us all any no not yes too way via per s x vs hey one two three four five six seven eight nine ten twenty thirty sixty
 abit lot lots lil bits couple few most least max maximum minimum super extra slightly touch tad ton tons amount approximately roughly around exactly nearly almost simply quick quickly slowly smooth smoothly gradually gently softly subtle subtly hard strong stronger intense heavy light soft softer gentle natural neutral clean cleaner simple plain proper properly nicely
 pls plz please thanks thank man guys mate buddy omg lmao haha ugh wow damn hell heck fucking freaking bloody gotta gonna wanna kinda idk nah nvm yeah yep sure alright cool sweet awesome sick epic fun funny funnier cute pretty beautiful amazing insane crazy wild lit fire dope clean crisp crispy fancy
 everybody everyone nobody anybody anything nothing somewhere anywhere everywhere always constantly permanent permanently throughout during while until till past onwards onward along across through thru inside outside within near close closer
 able allow set setting apply use using used give gives giving want wants wanted wish needs needed prefer rather try trying keep keeps keeping stay stays leave leaves let bring brings brought push pull drag slide slap throw toss chuck drop stick place placed position positioned adjust tweak fix fixed improve enhance increase increased decrease reduce reduced raise boost bump crank dial tone turn turned turning lift lighten brighten darken sharpen soften strengthen weaken warm cool lower lowered higher shorten shortened lengthen extend tighten condense compress crop cropped trim trimmed snip chop chopped shave lop slice sliced clip ditch lose rid kill clear erase wipe skip mute muted unmute silence silent silenced split merge center centered align fit fits fill filled cover covers covered covering block blocks blocking hide hidden show shown appear appears swap switch switched flip revert restore undo redo replace rename call called name named title titled titles headline header heading caption captions subs subtitle subtitles words word text font line lines label banner write written type typed read reads says saying
 awkward boring useless dead dull empty slow slower slowed slowly fast faster fastest quick quicker speed speeds speeding rate normal regular double triple half halve twice quarter percent times motion ramp freeze frozen hold pause pauses paused gap gaps silences quiet quieter quietest stretch stretches chunk chunks section sections segment bit piece pieces middle intro outro opening ending ends begins begin starts starting stops tail front back edge edges corners corner sides border borders bars bar outline background backdrop backgrounds foreground picture image frame frames fps screen view size sized big bigger biggest small smaller smallest large larger huge tiny massive short shorter long longer wide wider tall taller narrow vertical vertically horizontal portrait landscape square aspect ratio shape layout format post posts upload tiktok reel reels shorts story instagram insta youtube snapchat phone mobile desktop
 face cam camera webcam facecam streamer speaker gameplay game split stacked stack pip overlay circle bubble minimap hud
 zoom zooms zoomed zooming punch closeup dramatic dramatically impact shake shakes shaky shaking wobble wobbly quake jolt rattle rumble earthquake flash flashes flashing strobe glitch glitches glitchy effect effects fx animation transition transitions fade fades fading dissolve wipe confetti explosion boom bang blast hit hits punchy pop pops popping sparkle sparkles snow rain hearts fire flames embers bubbles spotlight arrow countdown progress pulse pulsing bounce bouncy spin mirror pixelate pixelated censor blur blurry blurred blurs vignette grain grainy film old vhs retro vintage cinematic cinema movie noir scanlines static tv comic cartoon anime sketch glow glowing dream dreamy letterbox polaroid
 colour color colors colours colorful colored colorless saturation saturated saturate vibrant vibrance vivid bright brighter brightness brightest dark darker darkness darkest contrast exposure shadows highlights hue tint filter look looks looking feel feeling vibe vibes mood moody grade grading warm warmer warmth cold colder icy frosty cozy sunny sunset golden orange teal red blue green yellow pink purple white black gray grayscale neon pastel faded washed muted sepia
 volume sound sounds audio loud louder loudest loudness voice voices music song track beat bass echo echoey radio megaphone robot deep deeper deepest high chipmunk squeaky helmet phone clearer noise hum balanced even level
 moment moments peak climax highlight hype scream screams screaming yell yelling shout shouting laugh laughing clutch happens happen happening exciting ready viral better best good great nice perfect professional pro
 save export download render mp4 hd 1080p tiktoks video vid videos clips version footage original whole entire full complete everything rest else again instead already still yet really very just only also even maybe actually basically literally honestly obviously currently anyway though although because since unless whichever whatever whoever however myself yourself itself this that these those there here where when which who what why how
 for with without visible version widescreen shut air tape afterwards sec secs second seconds minute minutes min mark point time start beginning end first last next comes come go goes an can but do did had having being wait now then than more less much many other others same different third both either each every own once something somehow someone oops scrap sorry meant say spot spots playhead cutting above below ums final crossfade say tell means
 dumb stupid ugly bland flat muddy muffled tinny harsh blinding dim gloomy murky moodier audible barely hardly noisy messy cluttered cheesy cringe corny annoying distracting fuzzy fine ok okay weird bad worse worst terrible horrible trash meh lame bored tired lazy chill serious juicy juice hate hates love loves tad bad boy hear heard see
 yank grid feed facebook page shop getting forward reaction ish sudden suddenly blow sized going theres dont doesnt isnt arent wont cant didnt back over under between around after before from out off up down top bottom left right middle
 walkie talkie robotic announcer whoosh swoosh ding airhorn horn record scratch beep click drop riser one thing whatever completely totally entirely fully bigger edit`.split(/\s+/),
  ...[...SOUND_ROWS.map((row) => row[1]), ...TRANSITION_ROWS.map((row) => row[1]), ...CAPTION_ROWS.map((row) => row[1])].flatMap((name) => name.toLowerCase().split(/[^a-z]+/)),
].filter(Boolean));
/**
 * What a part says that nothing here reads. “Take that dog out from 4 to 6” would cut two seconds,
 * and the dog is why that may not be what was meant.
 */
const strange = (part: string): string[] => plainWords(part).split(/[^\p{L}\p{N}']+/u)
  .filter((w) => w.length > 1 && !/^\d/.test(w) && !USUAL.has(w) && (!KNOWN.has(w) || ELSEWHERE.has(w)) && !(!isPlain(w) && typoOf(w)));
/** A word that is only spelled wrong isn’t strange. */
const typoOf = (word: string): boolean => [USUAL, KNOWN].some((set) => {
  const best = spelled(word, set);
  // Four letters are too few to guess from, unless they are the right ones in another order.
  return best !== word && best[0] === word[0] && (word.length > 4 || [...best].sort().join() === [...word].sort().join());
});

function answer(part: string, state: QuickEditorState, wall: WallState, aspect: number, found: Found, at: number, whole: boolean): Answer {
  const quote = /"([^"]*)"|“([^”]*)”/.exec(part);
  const total = totalOutputDuration(state);
  const read = (words: string, now = state): Answer | null => {
    const no = /\b(?:dont|never)\b/.test(words);
    const keep = /\b(?:keep|leave)\b/.test(words) && !/\bleave out\b/.test(words);
    const less = /\b(?:no|off|without|remove|hide|delete|rid|disable|lose|ditch|clear|stop|undo|hate|kill(?= (?:the|that|all|my|this)\b))\b|^not (?:the|that|so|with|this)\b|\btake (?:\w+ ){0,3}(?:out|away)\b|\bget rid\b|\bturn(?:ed)? off\b/.test(words);
    // “Don't remove it” and “keep it” ask for nothing. “Don't show it” asks for it to go.
    const ask: Ask = { part, words, quote: quote ? quote[1] ?? quote[2] : null, state: now, wall, aspect, found, at, total, not: no, stay: (keep && !no) || (no && less), off: less || no, whole };
    for (const intent of [cannot, (a: Ask) => saving(a, read), ...INTENTS]) {
      const got = intent(ask);
      if (got) return got;
    }
    return ask.stay || no ? nothing(ask) : null;
  };
  // “Everything before where I am now”
  const words = plainWords(part).replace(/\b(before|after|from|until|till|past|at|start(?: it)?|end(?: it)?|stop(?: it)?) (?:right )?(?:here|now|where (?:im|i am)(?: now| at)?|(?:this|the current) (?:point|spot|moment|frame)|the playhead)$/, (_, w: string) => `${w}${/^(?:start|end|stop)/.test(w) ? ' at' : ''} ${Number(at.toFixed(2))} s`)
    .replace(/^(?!.*\b(?:cut|trim|split|chop)\b)(.*)(?<!\b(?:in|from|out|over|around|up|down|everything|is) )\bhere\b(?! (?:is|are)\b)/, `$1at ${Number(at.toFixed(2))} s`);
  const got = read(words);
  if (got) return got;
  const fixed = spelled(words, KNOWN);
  const again = fixed === words ? null : read(plainWords(fixed));
  if (again) return again;
  try {
    const plan = planPrompt(part, state, wall, aspect);
    return did(plan.state, plan.changes.join(' · '));
  } catch (error) {
    // Its own words help when it understood the request; otherwise ours say what to try.
    if (error instanceof EditRequestError && !/^(?:I couldn’t match|Describe|Use seconds)/.test(error.message)) return miss(error.message);
    return miss(`I couldn’t match “${part}” to anything Tiltup does.`);
  }
}

/** “Will the sound still work if I speed it up?” wants an answer, not an edit. “Can you speed it up?” wants the edit. */
const QUESTION = /^\s*(?:(?:hey|hi|ok|so|and|but|um)[,\s]+)*(?:will|would (?:it|that|this|the)|does|did|do (?:i|you|we|they)|is (?:it|this|that|there|the)|are (?:there|you|we|they)|why|how|should i|has|what (?:happens|if|does|is))\b.*\?\s*$/i;

/** A size, a place or a color with nothing said about what it’s for. */
const MORE_OF_IT = /^(?:(?:make|move|put|turn|set|have) (?:it|them|those) |(?:they )?(?:be|look) |could they be )?(?:a (?:bit|little|lot|tad) |much |way |in |to |at |on |the |more )*(?:bigger|smaller|larger|big|small|huge|tiny|massive|higher|lower|up|down|quieter|louder|top|bottom|middle|corner|yellow|red|green|blue|pink|purple|orange|white|gold|cyan|teal|lime)(?: (?:please|pls|too|a (?:bit|little|lot)|of the screen))*$/i;

/**
 * The order to do the parts in. Every time somebody types is one they read off the video in front of
 * them, so what happens at a time goes in before anything is cut, and later cuts go before earlier ones.
 */
function asSeen(parts: readonly string[]): number[] {
  const read = parts.map((part) => {
    const words = plainWords(part);
    const span = range(words);
    const first = Number(/\bfirst (\d+(?:\.\d+)?)/.exec(words)?.[1] ?? 0);
    // A transition needs a cut to go on, so it waits for all of them.
    if (/\btransitions?\b|\bbetween (?:the |every |all )?cuts?\b/.test(words)) return { cut: false, t: 0, first: 0, last: true };
    // Filling the screen takes the camera’s own place away, so a camera asked for as well goes in after.
    if (/\bfill\w*\b|\bfull ?screen\b/.test(words)) return { cut: false, t: 0, first: 0, last: false };
    return { last: false, cut: CUTS.test(words) || /\b(?:keep|only|start|end)\b/.test(words), t: span?.[0] ?? atTime(words), first };
  });
  const lost = Math.max(0, ...read.map((r) => (r.cut ? r.first : 0)));
  const rank = (r: typeof read[number]) => (r.last ? 2 : r.t === null || (!r.cut && r.t < lost) ? 1 : r.cut ? 0.9 - r.t / 1e5 : 0);
  return parts.map((_, i) => i).sort((a, b) => rank(read[a]) - rank(read[b]) || a - b);
}

/** “Make it 3 seconds with a warm look” is two requests: a length, and what else to do. */
function lengthFirst(text: string): string {
  const join = /^(.*?\b\d+(?:\.\d+)?\s*(?:s|secs?|seconds?)(?:\s+(?:long|video|clip|short))?)\s+(?:with|in|and|plus|but)\s+(?=\S)/i.exec(text);
  if (!join || !plainWords(join[1]).replace(/\d+(?:\.\d+)?( s)?/, ' ').split(/[^a-z']+/).every((w) => !w || LENGTH_WORDS.has(w))) return text;
  return `${join[1]}, ${text.slice(join[0].length)}`;
}

/** “Shake at 5… actually no, flash instead” and “cut the first 3, sorry I meant the last 3” ask only for the second thing. */
function corrected(text: string): string {
  const turn = /^(.*?)[\s.,;…-]+(?:(?:oh |oops,? )?(?:actually,? no|no,? actually|no,? wait|wait,? no|(?:sorry|oops|no),? (?:i )?mean(?:t)?|i mean(?:t)?))[,.…]*\s+(\S.*)$/i.exec(text);
  if (!turn || /["“]/.test(text)) return text;
  const [, was, now] = turn;
  const start = Math.max(...[...was.matchAll(/[,;.\n]\s+|\band\s+/gi)].map((m) => m.index + m[0].length), 0);
  const [kept, wrong] = [was.slice(0, start), was.slice(start)];
  // “Cut from 4 to 5.5, no wait, 4 to 6” still means cut.
  const verb = /^(?:the )?(?:first|last)\b/i.test(now) && CUTS.test(plainWords(wrong)) ? 'cut '
    : /^(?:from |between )?\d[\d:.]*\s*(?:s|secs?|seconds?)?\s*(?:to|-|–|until|till|and)\s*\d/i.test(now) && /\d/.test(wrong) ? `${wrong.slice(0, wrong.search(/\d/)).replace(/\s*\b(?:from|between)\s*$/i, '')} ${/^(?:from|between)/i.test(now) ? '' : 'from '}` : '';
  const time = verb || range(plainWords(now)) || atTime(plainWords(now)) !== null ? null : /\b(?:at|from) \d[\d:.]*(?: ?(?:to|-) ?\d[\d:.]*)?/i.exec(wrong)?.[0];
  return `${kept}${verb}${now.replace(/\s+instead\b/i, '')}${time ? ` ${time}` : ''}`;
}

/** The closest thing Tiltup does to each part of a request, and plainly which parts it couldn’t do. */
function closest(
  text: string, start: QuickEditorState, wall: WallState, sourceAspect: number, found: Found, at: number, /** Somebody has said yes to it. */ sure = false,
): Said {
  let state = start;
  let act: Act | undefined;
  const parts: string[] = [];
  const refused: string[] = [];
  // What a part is about carries into the next: “captions on, smaller and green”.
  let about = '';
  // “When the shouting happens, slow it down and add a flash.”
  let moment = '';
  // “Green no wait blue”, “I meant the last 10 seconds, not the first”, “never mind, start over”
  const meant = text.replace(/(\S+?),?\s+(?:no,? wait|wait,? no|no,? actually|or rather)[,.]?\s+(\S+)(?!\S*\s+(?:to|-|until|till)\s)/gi, '$2')
    .replace(/\bkeep (?:everything|it all|all of it) (?:but|except|apart from)(?: for)?\b/gi, 'cut')
    .replace(/^\s*(?:no,? )?i mean(?:t)? /i, '').replace(/,? not the (?:first|last)(?: one)?[.!]?\s*$/i, '')
    .replace(/^\s*(?:nvm|never ?mind|nah|scratch that)[,.]?\s+(?=\S)/i, '');
  const all = clauses(lengthFirst(quoteWords(corrected(meant))));
  // “Don’t cut anything, just make it look better” holds for the whole request.
  const whole = all.some((c) => { const w = plainWords(c); return /\b(?:dont|never|without|no)\b.*\b(?:cut\w*|trim\w*|short\w*|remov\w* (?:the |any )?(?:gaps?|pauses?|silences?|anything|quiet))\b/.test(w) && !/\d/.test(w); });
  // “Cut the pauses but keep the one before the scream”
  const hold = /\b(?:keep|leave|except|not|but)\b[^.;]*\b(?:one|pause|gap|silence)\b[^.;]*\b(before|after)\b/i.exec(meant);
  // “…but leave the one at the beginning alone”
  const which = /\b(?:keep|leave|except|not)\b[^.;,]*?\b(?:(first|last|second) (?:one|pause|gap|silence)|(?:one|pause|gap|silence) (?:at|in|near|by) (?:the )?(?:very )?(start|beginning|front|end))\b/i.exec(meant);
  const spared = which ? found.silences[/last|end/i.test(which[1] ?? which[2]) ? found.silences.length - 1 : /second/i.test(which[1] ?? '') ? 1 : 0]
    : hold && LOUD.test(plainWords(meant)) && found.loudest !== null ? hold[1].toLowerCase() === 'before' ? [...found.silences].filter((s) => s.start < found.loudest!).sort((a, b) => b.start - a.start)[0] : found.silences.find((s) => s.start >= found.loudest!)
    : undefined;
  const heard = spared ? { ...found, silences: found.silences.filter((s) => s !== spared) } : found;
  for (const typed of all) {
    const last = parts.length - 1;
    const before = last >= 0 ? plainWords(parts[last]) : '';
    const said = typed.replace(/[?!.]+$/, '');
    const words = spelled(plainWords(said), KNOWN);
    if (spared && /^(?:keep|leave|except|not)\b.*\b(?:one|pause|gap|silence)\b/.test(words) && !CUTS.test(words)) continue;
    if (!spared && last >= 0 && /^(?:keep|leave|except|not)\b.*\b(?:ones?|pause|gap|silence)\b/.test(words) && /quiet|pause|gap|silen|dead/.test(before)) { parts.pop(); refused.push('It couldn’t tell which quiet part to leave. Say it like “keep the first one” or “cut 7 to 8”.'); continue; }
    if (all.length > 1 && ASIDE.test(words) && !/^(?:start|end)/.test(words)) continue;
    // “From 4 s to 10 s, slow it down”: the time belongs to what comes next.
    if (last < 0 && all.length > 1 && /^(?:from |between )?[\d:.]+(?: s)? ?(?:-|–|to|until|till) ?[\d:.]+(?: s)?$/.test(words) && !CUTS.test(plainWords(all[1]))) { moment = ` from ${range(words)!.join(' to ')}`; continue; }
    // “Never mind the effects, clear them”
    if (/\b(?:messed|screwed) (?:it|this|that|everything) up\b/.test(words) && all.length > 1) continue;
    const drop = /^\s*(?:actually,? |ok,? )?(?:nvm|never ?mind|forget)(?: about)? ((?:the|those|that|my) \S.*)$/i.exec(said);
    if (drop) { parts.push(`remove ${drop[1]}`); continue; }
    if (last >= 0) {
      if (/^(?:clear|remove|delete|lose|ditch|drop|get rid of) (?:it|them|those|that)$/.test(words) && /^remove\b/.test(before)) continue;
      // “Keep 3 to 9, bin the rest” and “save the last 4, throw away everything before” say one thing twice.
      if (/^(?:bin|trash|lose|ditch|drop|cut|remove|delete|clear|scrap|throw away|throw out|get rid of) (?:all )?(?:the rest|the other (?:bits?|parts?)|everything(?: else| before| after)?(?: (?:it|that))?)$/.test(words) && /\b(?:keep|only|just|save|use|want|from)\b/i.test(parts[last])) continue;
      // “There’s awkward silences in this, get rid”
      if (/^(?:get rid|get rid of (?:it|them|that|those)|(?:cut|remove|delete) them)$/.test(words) && !CUTS.test(before)) { parts[last] = `cut ${parts[last]}`; continue; }
      // “Colours look dead, make them pop”
      if (/^make (?:it|them) (?:pop|stronger|brighter|stand out|better)$/.test(words) && /\bcolors?\b/.test(before) && !/^(?:make|add|more)\b/.test(before)) { parts[last] = 'make the colors pop'; continue; }
      // “Feels slow… make it a bit faster”
      if (/\bfast\w*|\bspeed\b/.test(words) && /^(?:it |this |that )?(?:feels?|is|seems?|looks?) (?:\w+ )?slow$/.test(before)) { parts[last] = said; continue; }
      // “Thank you, Margaret”
      if (/^\p{Lu}\p{L}+$/u.test(said) && /thank|cheers|regards/i.test(meant)) continue;
      // “Go square, not vertical” and “cut the start, nothing happens there” say it twice.
      if (/^not (?:a |the )?(?:square|vertical|landscape|horizontal|portrait|wide|tall|upright)$/.test(words)) continue;
      if (/^\s*(?:nothing|nobody|no ?one)\b/i.test(said) && CUTS.test(before)) continue;
      // It can’t leave one part out of a change, so it says so and changes nothing.
      if (/\b(?:keep|leave|except|not)\b/.test(words) && (LOUD.test(words) || /\d/.test(words)) && /\b(?:normal|regular|as (?:it )?is|alone)\b/.test(words) && /\b(?:speed|fast\w*|slow\w*)\b/.test(before)) { parts.pop(); refused.push(`It can’t leave one part out of a speed change. Say which seconds to change, like “${/\bslow/.test(before) ? 'slow down' : 'speed up'} 0 to 4”.`); continue; }
      if (/^(?:from |between |also )?[\d:.]+(?: s)? ?(?:-|–|to|until|till) ?[\d:.]+(?: s)?$/.test(words) && range(before)) { parts[last] += ` + ${said}`; continue; }
      if (/^(?:not (?:too|so|that|very) (?:much|hard|strong|big|crazy|intense|far|close)|subtle|subtly|gently|softly|a (?:bit|little))$/.test(words)) { parts[last] += ' a bit'; continue; }
      if (/^(?:only |just )?(?:for|in|during|on|over) (?:the )?(?:first|last) \d+(?:\.\d+)? s$/.test(words)) { parts[last] += ` ${said}`; continue; }
      // “Chop off the last bit, like 3 seconds”
      if (/^(?:(?:about|like|around|roughly|say) )*\d+(?:\.\d+)? s$/.test(words) && CUTS.test(before) && /\b(?:first|last) (?:bit|part|section)\b/.test(before)) { parts[last] = `cut the ${/\blast\b/.test(before) ? 'last' : 'first'} ${/\d+(?:\.\d+)?/.exec(words)![0]} seconds`; continue; }
      // “It’s way too loud, half it”
      if (/^(?:half|halve) (?:it|that)$/.test(words) && /\b(?:loud|volume|sound)\b/.test(before)) { parts[last] = 'volume down by half'; continue; }
      // “Too much talking at the beginning, cut it”
      if (/^(?:cut|remove|delete|trim|(?:get )?rid of|take) (?:it|that|them|this)(?: out| off)?$/.test(words) && !CUTS.test(before)) { parts[last] = `cut ${parts[last]}`; continue; }
      if (/\b(?:the rest|everything else)\b/.test(words) && CUTS.test(words.replace('throw away', 'cut')) && /\b(?:keep|only)\b/.test(before)) continue;
      if (/^(?:move|fix|add|put|stick) (?:it|that|them)(?: (?:on|in|there|to it))?$/.test(words)) continue;
      // “Take the sound off, but only seconds 6 to 9”
      if (/^(?:only |just )?(?:for |from |between |on |at )?(?:s |seconds )?[\d:.]+(?: s)? ?(?:-|–|to|until|till) ?[\d:.]+(?: s)?$/.test(words) && !range(before) && /\b(?:sound|audio|mute|volume|louder|quieter|speed|slow\w*|fast\w*|zoom)\b/.test(before)) { parts[last] = `${/\b(?:sound|audio)\b.*\boff\b|\b(?:no|without|remove|cut|kill) (?:the )?(?:sound|audio)\b/.test(before) ? 'mute' : parts[last]} from ${range(words)!.join(' to ')}`; continue; }
      // “Slower. Not slow motion, a bit slower” says how much.
      if (/^it is spel(?:led|t)\b/.test(words)) { parts[last] += ` ${said}`; continue; }
      if (/^not slow motion\b/.test(words) && /\bslow/i.test(before)) { parts[last] += ' a bit'; continue; }
      if (/^(?:it|they|that) (?:covers?|blocks?|hides?|is over|is on|are over|are on)\b/.test(words) && about === 'captions') continue;
      if (/\bnormal speed\b|\bspeed (?:it )?(?:back )?up(?: again)?$|\bback to (?:normal|full|regular)\b/.test(words) && /\bback|normal|again\b/.test(words) && parts.some((p) => /\bslow/i.test(p))) continue;
    }
    if (/^(?:when|once|as soon as|while)\b/.test(words) && LOUD.test(words) && words.split(' ').length <= 6) { moment = ' on the loud part'; continue; }
    const timeless = range(words) === null && atTime(words) === null && !LOUD.test(words) && !AT_END.test(words) && !AT_START.test(words);
    const part = about && MORE_OF_IT.test(words) ? `${about} ${words}`
      : about === 'captions' && /\b(?:them|it|they)\b.*\b(?:over|cover\w*|block\w*|on top of|hide)\b/.test(words) ? `captions ${words}`
      : last >= 0 && /^(?:the )?(?:first|last) \d/.test(words) && CUTS.test(before) ? `cut ${said}`
        : timeless && moment && /\b(?:slow\w*|speed|fast\w*|mute|flash|shake|zoom|freeze|glitch|boom|confetti|effect)\b/.test(words) ? `${said.replace(/\b(?:it|this) down\b/i, 'motion')}${moment}`
          : last >= 0 && timeless && !/\bafter\b|\bhere\b/.test(words) && /\b(?:boom|whoosh|ding|flash|shake|glitch|zoom)\b/.test(words) && !/\b(?:no|dont|remove|without)\b/.test(words) && !CUTS.test(before) && /\b(?:boom|whoosh|ding|flash|shake|glitch|zoom|punch|freeze|hit)\b/.test(before) && (LOUD.test(before) || atTime(before) !== null) ? `${said} ${LOUD.test(before) ? 'on the loudest moment' : `at ${atTime(before)}`}`
          : last >= 0 && timeless && /\bslow\w*\b.*\b(?:it|that)\b/.test(words) && LOUD.test(before) ? 'slow motion on the loud part' : said;
    about = /\b(?:captions|words|text)\b/.test(plainWords(part)) && !/["“]/.test(part) ? 'captions' : /\bcamera\b/.test(plainWords(part)) ? 'camera' : /\bmusic\b/.test(words) ? 'music' : about && /^\S+$/.test(part) ? about : '';
    parts.push(part);
  }
  if (!parts.length && !refused.length) parts.push(text);
  const said = parts.map(() => ({ done: [] as string[], missed: [] as string[], asks: [] as string[] }));
  let open: Pick<Said, 'ways' | 'waits'> = {};
  for (const i of asSeen(parts)) {
    const got = answer(parts[i], state, wall, sourceAspect, heard, at, whole);
    // Words it wrote down or named back, like a title or a word put right in a caption, were understood.
    const told = 'state' in got ? [got.done].flat().join(' ').toLowerCase().split(/[^\p{L}\p{N}']+/u) : [];
    const cutAnyway = whole && !/\d/.test(parts[i]) && 'state' in got && Math.abs(totalOutputDuration(got.state) - totalOutputDuration(state)) > 0.01 && [got.done].flat().some((d) => /^(?:Cut|Kept|Starts|Ends|Made it .* shorter)/.test(d));
    if (!sure && 'state' in got && (got.guess || cutAnyway || QUESTION.test(text) || strange(parts[i]).some((w) => !told.includes(w)) || ![parts[i], spelled(plainWords(parts[i]), KNOWN)].some((p) => agrees(p, [got.done].flat(), at, parts.some((other, n) => n !== i && (atTime(plainWords(other)) !== null || LOUD.test(plainWords(other)))))))) { said[i].asks = [got.done].flat(); continue; }
    // “Brighten it up, it’s so dark” asks once and says why.
    if ('state' in got && [got.done].flat().every((d) => said.some((x, n) => n !== i && x.done.includes(d)))) continue;
    if ('miss' in got) { said[i].missed.push(got.miss); open = { ways: got.ways, waits: got.waits }; }
    else if ('state' in got) { state = got.state; said[i].done.push(...[got.done].flat()); }
    act = got.act ?? act;
  }
  let done = said.flatMap((s) => s.done);
  for (const s of said) if (s.asks.every((d) => done.includes(d))) s.asks = [];
  // A cut moves every time after it, so a request with one waits whole. Otherwise “at 5” would be somewhere else by the yes.
  if (said.some((s) => s.asks.length) && Math.abs(totalOutputDuration(state) - totalOutputDuration(start)) > 0.01) {
    for (const s of said) s.asks.push(...s.done.splice(0));
    [state, done] = [start, []];
  }
  const titled = done.some((d) => d.startsWith('Title:'));
  // Why somebody wants it isn’t something to do, once the thing itself is done.
  const why = (i: number) => /^(?:i (?:said|was|am|have|hate|did|cant)|it (?:gives|is|was|feels|looks)|the \w+ (?:looks?|feels?|is|are)|because|cause|since|so that)\b/i.test(parts[i].trim());
  const missed = [...new Set([...refused, ...said.flatMap((s, i) => s.missed.filter((m) => !(done.length && why(i) && m.startsWith('I couldn’t match'))))])]
    .filter((m) => (!titled || !m.startsWith('What should it say')) && !(m.startsWith('The whole picture already') && done.includes('Kept the whole picture')));
  const unsure = parts.filter((_, i) => said[i].asks.length);
  // One that only asks for the screen, like “save it”, goes along when everything waits.
  const again = unsure.length && !done.length && act ? parts : unsure;
  if (unsure.length) missed.push(`I’m not sure what you meant by “${unsure.join('” and “')}”. Do you want this: ${said.flatMap((s) => s.asks).map(willDo).join(' · ')}?`);
  if (act === 'save' && missed.length) act = 'offerSave';
  return { state, done, missed, ...(parts.length === 1 && !unsure.length ? open : {}), ...(act ? { act } : {}), ...(unsure.length ? { unsure: again.join(', ') } : {}) };
}

const isEnglish = (word: string): boolean => USUAL.has(word) || KNOWN.has(word) || word.length < 2;

/** Does what the words ask, all of it or none of it, and asks when it can’t tell. */
export function doWhatISay(
  text: string, start: QuickEditorState, wall: WallState, sourceAspect: number, found: Found, at: number, /** Somebody has said yes to it. */ sure = false,
): Said {
  return request(text, start, at, {
    closest: (words, state, yes) => closest(words, state, wall, sourceAspect, found, at, yes), known: NAMES, english: isEnglish, question: QUESTION, loudest: found.loudest, quiet: found.silences,
  }, sure);
}
