/** Carries out what `grammar.ts` read, one step at a time, and says what happened in the words of the request. */
import {
  cutOutputRanges, cutParts, isHookSegment, nextEditorId, putAllBack, putBack, retimeSegments, segmentOutputSpans, segmentOutputDuration, sourceRangeToOutputRanges, sourceTimeToOutputTimes,
  splitSegmentAt, totalOutputDuration, type EditorEffect, type QuickEditorState, type SilenceRegion, type TimelineSegment,
} from '../features/quickEditor/model.js';
import { fxSpec } from '../features/quickEditor/fx/catalog.js';
import type { Ask, Over, Step, Which } from './grammar.js';
import { addFx } from './ready.js';
import { scopeText, secs, type Scope } from './times.js';

export type Did = { state: QuickEditorState; done: string[]; /** It couldn’t. */ miss?: string; /** There was nothing to do. */ note?: string } & Partial<Ask>;

export const withPieces = (state: QuickEditorState, segments: TimelineSegment[]): QuickEditorState => retimeSegments(state, segments).state;
/** Splits the clip at both ends of a stretch, and says which pieces are in it. */
export function cutAt(state: QuickEditorState, from: number, to: number): { pieces: TimelineSegment[]; inside: (i: number) => boolean } {
  const pieces = splitSegmentAt(splitSegmentAt(state.segments, state.effects, from).segments, state.effects, to).segments;
  const spans = segmentOutputSpans({ ...state, segments: pieces });
  return { pieces, inside: (i) => { const mid = (spans[i].start + spans[i].end) / 2; return mid > from - 0.01 && mid < to + 0.01; } };
}

export const TITLES = ['big_title', 'slam', 'typed', 'lower_third', 'chapter', 'tag', 'ticker', 'quote', 'end_card'];
export const isTitle = (e: EditorEffect): boolean => e.type === 'fx' && TITLES.includes(e.fx ?? '');
const isZoom = (e: EditorEffect): boolean => e.type === 'zoom_punch' || (e.type === 'fx' && ['push_in', 'crash_zoom', 'pull_out', 'zoom_blur'].includes(e.fx ?? ''));

const joined = (ranges: SilenceRegion[]): SilenceRegion[] => {
  const all: SilenceRegion[] = [];
  for (const r of [...ranges].filter((x) => x.end - x.start > 0.01).sort((a, b) => a.start - b.start)) {
    const last = all[all.length - 1];
    if (last && r.start - last.end < 0.02) last.end = Math.max(last.end, r.end);
    else all.push({ ...r });
  }
  return all;
};
const others = (ranges: readonly SilenceRegion[], total: number): SilenceRegion[] => {
  const all: SilenceRegion[] = [];
  let at = 0;
  for (const r of joined([...ranges])) { if (r.start - at > 0.01) all.push({ start: at, end: r.start }); at = r.end; }
  if (total - at > 0.01) all.push({ start: at, end: total });
  return all;
};

/** A stretch of the video somebody was looking at, where it plays now. */
export function nowAt(was: QuickEditorState, now: QuickEditorState, start: number, end: number): SilenceRegion[] {
  if (was.segments === now.segments && was.effects === now.effects) return [{ start, end }];
  const spans = segmentOutputSpans(was);
  const found = was.segments.flatMap((seg, i) => {
    const [a, b] = [Math.max(start, spans[i].start), Math.min(end, spans[i].end)];
    if (b - a < 0.005 || isHookSegment(seg)) return [];
    const per = (seg.sourceEnd - seg.sourceStart) / Math.max(0.001, segmentOutputDuration(seg));
    return sourceRangeToOutputRanges(now, seg.sourceStart + (a - spans[i].start) * per, Math.min(seg.sourceEnd, seg.sourceStart + (b - spans[i].start) * per));
  });
  return joined(found);
}

/** Where the steps before it in the same request were. “The rest” is what they left. */
export type Before = { was: QuickEditorState; used: SilenceRegion[]; loudest: number | null; /** The quiet gaps, in the recording’s own time. */ quiet: readonly SilenceRegion[] };
type Found = { ranges: SilenceRegion[]; where: string } | { miss: string } | Ask;
const list = (words: string[]): string => (words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

function find(over: Over, state: QuickEditorState, { was, used, loudest, quiet }: Before, /** What a moment with no length covers. */ moment = 1.5): Found {
  const total = totalOutputDuration(state);
  const long = totalOutputDuration(was);
  const ranges: SilenceRegion[] = [];
  const where: string[] = [];
  const gone: string[] = [];
  const outside = { miss: `The video is ${secs(long)} long. Say a time inside it.` };
  for (const s of over.scopes) {
    const named = (a: number, b: number, words = `${secs(a)} to ${secs(b)}`): void => {
      const now = nowAt(was, state, a, b);
      if (!now.length) gone.push(words);
      ranges.push(...now);
      where.push(words);
    };
    const share = (a: number, b: number, words: string): void => { ranges.push({ start: a * total, end: b * total }); where.push(words); };
    switch (s.k) {
      case 'range':
        if (s.a > s.b + 0.01) return { ask: `That starts at ${secs(s.a)} and ends before it, at ${secs(s.b)}. Did you mean ${secs(s.b)} to ${secs(s.a)}?`, ways: [{ label: `${secs(s.b)} to ${secs(s.a)}`, say: `§${s.b} s to ${s.a} s` }] };
        if (s.b - s.a < 0.05 || s.a > long - 0.05) return outside;
        if (s.b > long + 0.5) return { ask: `The video ends at ${secs(long)}, before ${secs(s.b)}. Did you mean ${secs(s.a)} to the end?`, ways: [{ label: `${secs(s.a)} to the end`, say: `§${s.a} s to the end` }] };
        named(s.a, Math.min(s.b, long)); break;
      case 'at':
        if (s.a > long - 0.05) return outside;
        named(s.a, Math.min(s.a + (over.lasting ?? moment), long), secs(s.a)); break;
      case 'from': if (s.a > long - 0.05) return outside; named(s.a, long, `${secs(s.a)} to the end`); break;
      case 'until': if (s.b < 0.05 || s.b > long + 0.05) return outside; named(0, Math.min(s.b, long), `the first ${secs(s.b)}`); break;
      case 'first': case 'last': case 'middle': {
        if (s.n > total + 0.05) return { miss: `The video is ${secs(total)} long, so there aren’t ${secs(s.n)} to use. Say a shorter time.` };
        const from = s.k === 'first' ? 0 : s.k === 'last' ? total - s.n : (total - s.n) / 2;
        ranges.push({ start: from, end: from + s.n }); where.push(`the ${s.k} ${secs(s.n)}`); break;
      }
      case 'butLast': if (s.n > total - 0.05) return outside; ranges.push({ start: 0, end: total - s.n }); where.push(`everything before the last ${secs(s.n)}`); break;
      case 'share': share(s.a, s.b, s.name); break;
      case 'start': ranges.push({ start: 0, end: Math.min(total, over.lasting ?? moment) }); where.push('the start'); break;
      case 'end': ranges.push({ start: Math.max(0, total - (over.lasting ?? moment)), end: total }); where.push('the end'); break;
      case 'all': share(0, 1, 'the whole video'); break;
      case 'gap': {
        const gaps = joined(quiet.flatMap((q) => sourceRangeToOutputRanges(was, q.start, q.end))).filter((g) => g.end - g.start > 0.3);
        const gap = gaps[s.i < 0 ? gaps.length - 1 : s.i];
        if (!gap) return { miss: gaps.length ? `There ${gaps.length === 1 ? 'is one quiet gap' : `are only ${gaps.length} quiet gaps`} in it.` : 'There are no quiet gaps in it.' };
        named(gap.start, gap.end, `${scopeText(s)}, ${secs(gap.start)} to ${secs(gap.end)}`); break;
      }
      case 'rest': {
        if (!used.length) return { ask: 'The rest of what? Say the part to leave alone, like “5 to 9”.' };
        ranges.push(...others(used, long).flatMap((r) => nowAt(was, state, r.start, r.end))); where.push('the rest'); break;
      }
      // These have been given their times by now, when there is a part to go by.
      case 'after': case 'before': case 'between': return { ask: 'Which part? Say the seconds, like “from 5 to 9”.' };
      default: {
        const loud = loudest === null ? undefined : sourceTimeToOutputTimes(state, loudest)[0];
        if (loud === undefined) return { miss: 'There’s no loud moment in it to go by. Say the seconds.' };
        ranges.push(s.k === 'afterLoud' ? { start: loud + 2.5, end: total } : s.k === 'beforeLoud' ? { start: 0, end: Math.max(0, loud - 1.5) } : { start: Math.max(0, loud - 0.3), end: Math.min(loud + 1.2, total) });
        where.push(s.k === 'afterLoud' ? 'after the loudest moment' : s.k === 'beforeLoud' ? 'before the loudest moment' : 'the loudest moment');
      }
    }
  }
  if (gone.length) return { ask: `${list(gone)} is in a part the same request cuts. Say a time in what’s left.` };
  const got = joined(ranges);
  const names = list([...new Set(where)]);
  if (!over.except) return { ranges: got, where: names };
  return { ranges: others(got, total), where: `everything except ${names}` };
}

/** Which of the titles or zooms was meant, or what to ask. */
function pick(which: Which, all: readonly EditorEffect[], name: 'title' | 'zoom', act: (words: string) => string): EditorEffect[] | { miss: string } | Ask {
  if (!all.length) return { miss: `There’s no ${name} here to change.` };
  const inOrder = [...all].sort((a, b) => a.start - b.start);
  if (which.words) {
    const same = inOrder.filter((e) => e.label?.toLowerCase() === which.words!.toLowerCase());
    return same.length ? same : { miss: `There’s no title that says “${which.words}”.` };
  }
  if (which.every) return inOrder;
  if (which.others && which.nth !== undefined) { const one = inOrder[which.nth < 0 ? inOrder.length + which.nth : which.nth]; return !one ? { miss: `There ${inOrder.length === 1 ? 'is 1' : `are ${inOrder.length}`} ${name}${inOrder.length === 1 ? '' : 's'} in it.` } : inOrder.length === 1 ? { miss: `That’s the only ${name}.` } : inOrder.filter((e) => e !== one); }
  if (which.at !== undefined) {
    const there = inOrder.filter((e) => e.start - 0.3 <= which.at! && e.start + Math.max(e.duration, 0.3) >= which.at!);
    return there.length ? there : { miss: `There’s no ${name} at ${secs(which.at)}.` };
  }
  if (which.nth !== undefined) { const one = inOrder[which.nth < 0 ? inOrder.length + which.nth : which.nth]; return one ? [one] : { miss: `There ${inOrder.length === 1 ? 'is 1' : `are ${inOrder.length}`} ${name}${inOrder.length === 1 ? '' : 's'} in it.` }; }
  if (inOrder.length === 1) return inOrder;
  return {
    ask: `Which ${name}? There are ${inOrder.length}.`,
    ways: inOrder.slice(0, 4).map((e) => ({ label: name === 'title' && e.label ? `“${e.label}”` : `At ${secs(e.start)}`, say: act(name === 'title' && e.label ? `the title “${e.label}”` : `the ${name} at ${Number(e.start.toFixed(2))} s`) })),
    waits: { part: act(`the ${name} §`) },
  };
}

/** The title that stays on all the way through, as one of the titles. */
const HEAD = 'headline';
const titlesOf = (state: QuickEditorState): EditorEffect[] => [
  ...(state.hookHeadline ? [{ id: HEAD, type: 'fx' as const, fx: HEAD, start: 0, duration: totalOutputDuration(state), intensity: 1, target: 'both' as const, label: state.hookHeadline }] : []),
  ...state.effects.filter(isTitle),
];
const without = (state: QuickEditorState, gone: readonly EditorEffect[]): QuickEditorState => ({
  ...state, hookHeadline: gone.some((e) => e.id === HEAD) ? '' : state.hookHeadline, effects: gone.some((e) => e.id !== HEAD) ? state.effects.filter((e) => !gone.includes(e)) : state.effects,
});

const rateText = (rate: number): string => `${Number(rate.toFixed(2))}x speed`;

export function carryOut(step: Step, state: QuickEditorState, before: Before): Did {
  const total = totalOutputDuration(state);
  const did = (next: QuickEditorState, done: string | string[]): Did => ({ state: next, done: [done].flat() });
  const miss = (text: string): Did => ({ state, done: [], miss: text });
  const note = (text: string): Did => ({ state, done: [], note: text });
  const { over } = step;
  const empty = !over.scopes.length;
  const all: Found = { ranges: [{ start: 0, end: total }], where: 'the whole video' };
  const spot = (moment?: number): Found => (empty ? all : find(over, state, before, moment));

  // It knows when it gets loud, not how long the scream goes on for.
  const aSound = over.scopes.length === 1 && over.scopes[0].k === 'loud' && !over.except;
  const howLong = (act: 'cut' | 'mute', at: { start: number; end: number }): Did => {
    const spans = [[at.start, at.end], [Math.max(0, at.start - 1), Math.min(total, at.end + 1)]].map(([a, b]) => [Number(a.toFixed(1)), Number(b.toFixed(1))]);
    return { state, done: [], ask: `It’s loudest around ${secs(Math.min(total, at.start + 0.3))}. How much should ${act === 'cut' ? 'go' : 'be silent'}?`, ways: spans.map(([a, b]) => ({ label: `${secs(a)} to ${secs(b)}`, say: `${act} ${a} to ${b} seconds` })), waits: { part: `${act} §` } };
  };

  switch (step.does) {
    case 'ask': return { state, done: [], ask: step.ask, ways: step.ways, waits: step.waits };
    case 'cannot': return miss(step.why);
    case 'cut': case 'keep': {
      // “Trim the start” is the quiet it opens with. With none there, nobody can say how much that is.
      const side = step.does === 'cut' && over.scopes.length === 1 && !over.except && over.lasting === null && (over.scopes[0].k === 'start' || over.scopes[0].k === 'end') ? over.scopes[0].k : null;
      if (side) {
        const gap = before.quiet.flatMap((s) => sourceRangeToOutputRanges(state, s.start, s.end)).find((g) => (side === 'start' ? g.start < 0.4 && g.end > 0.3 : g.end > total - 0.4 && g.start < total - 0.3));
        if (gap) { const n = side === 'start' ? gap.end : total - gap.start; return did(cutOutputRanges(state, [side === 'start' ? { start: 0, end: n } : { start: gap.start, end: total }]), `Cut ${secs(n)} of quiet from the ${side}`); }
        const which = side === 'start' ? 'first' : 'last';
        return { state, done: [], ask: `How much of the ${side}?`, ways: [2, 4, 6].map((n) => ({ label: `The ${which} ${n} seconds`, say: `cut the ${which} ${n} seconds` })), waits: { n: `cut the ${which} § seconds`, part: 'cut §' } };
      }
      const got = spot();
      if (!('ranges' in got)) return { state, done: [], ...got };
      if (step.does === 'cut' && aSound) return howLong('cut', got.ranges[0]);
      const keeps = step.does === 'keep';
      const gone = keeps ? others(got.ranges, total) : got.ranges;
      if (!gone.length) return note(keeps ? `It’s ${secs(total)} long already.` : 'That part is out already.');
      const lost = gone.reduce((n, r) => n + r.end - r.start, 0);
      if (total - lost < 0.5) return miss(`That would leave nothing to watch. The video is ${secs(total)} long.`);
      const next = cutOutputRanges(state, gone);
      const [one] = over.scopes;
      if (step.shift) return did(next, step.shift === 'start' ? `Starts at ${secs(one.k === 'from' ? one.a : 0)} now` : `Ends at ${secs(one.k === 'until' ? one.b : 0)} now`);
      if (keeps) return did(next, `Kept ${got.where}`);
      // “Cut the first 3 s” and “Cut the last 3 s” are two things. “Cut out 10 s to 15 s and 30 s to 33 s” is one.
      const parts = over.scopes.map((s) => ({ s, where: (find({ ...over, scopes: [s] }, state, before) as { where: string }).where }));
      const spans = parts.filter((p) => p.s.k === 'range').map((p) => p.where);
      return did(next, [...parts.filter((p) => p.s.k !== 'range').map((p) => (p.s.k === 'from' ? `Cut everything after ${secs(p.s.a)}` : p.s.k === 'until' ? `Cut everything before ${secs(p.s.b)}` : `Cut ${p.where}`)), ...(spans.length ? [`Cut out ${list(spans)}`] : [])]);
    }
    case 'back': {
      const gaps = cutParts(state);
      if (!gaps.length) return note('Nothing is cut, so there’s nothing to bring back.');
      const [s] = over.scopes;
      // “Undo the cut” is one of them.
      if (!s && gaps.length > 1 && /\bthe cut$/.test(step.said)) return { state, done: [], ask: `Which cut? There are ${gaps.length}.`, ways: [...gaps.slice(0, 3).map((g) => ({ label: `${secs(g.start)} to ${secs(g.end)} of the clip`, say: `bring back ${Number(g.start.toFixed(2))} to ${Number(g.end.toFixed(2))} seconds` })), { label: 'All of them', say: 'bring back everything that was cut' }] };
      if (!s || s.k === 'all' || s.k === 'rest') { const next = putAllBack(state); return did(next, `Put back ${secs(totalOutputDuration(next) - total)} that was cut`); }
      const front = s.k === 'first' || s.k === 'start' ? true : s.k === 'last' || s.k === 'end' ? false : null;
      if (front !== null) {
        const gap = gaps.find((g) => (front ? g.start < 0.05 : g.end > state.sourceDuration - 0.05));
        if (!gap) return note(`The ${front ? 'start' : 'end'} is all there. Nothing was cut from it.`);
        const n = s.k === 'first' || s.k === 'last' ? Math.min(s.n, gap.end - gap.start) : gap.end - gap.start;
        return did(putBack(state, front ? { start: gap.end - n, end: gap.end } : { start: gap.start, end: gap.start + n }), `Put back ${secs(n)} at the ${front ? 'start' : 'end'}`);
      }
      // A time that was cut is one in the clip itself, since the edit no longer has it.
      const [a, b] = s.k === 'range' ? [s.a, s.b] : s.k === 'from' ? [s.a, state.sourceDuration] : s.k === 'until' ? [0, s.b] : [NaN, NaN];
      const mine = gaps.map((g) => ({ start: Math.max(g.start, a), end: Math.min(g.end, b) })).filter((g) => g.end - g.start > 0.05);
      if (!mine.length) return miss('I can’t tell which cut to bring back. On the timeline, press the cut to put it back, or say “bring back everything that was cut”.');
      const next = mine.reduce(putBack, state);
      return next === state ? miss('That piece can’t come back by itself. Say “bring back everything that was cut”.') : did(next, `Put back ${list(mine.map((g) => `${secs(g.start)} to ${secs(g.end)}`))} of the clip`);
    }
    case 'mute': case 'unmute': {
      const off = step.does === 'mute';
      const got = spot();
      if (!('ranges' in got)) return { state, done: [], ...got };
      if (off && aSound) return howLong('mute', got.ranges[0]);
      const whole = empty || (over.scopes[0].k === 'all' && !over.except);
      if (!off && state.audio.masterVolume === 0) state = { ...state, audio: { ...state.audio, masterVolume: 1 } };
      const was = state;
      let next = state;
      for (const r of got.ranges) {
        const { pieces, inside } = cutAt(next, r.start, r.end);
        if (pieces.some((s, i) => inside(i) && s.muted !== off)) next = { ...next, segments: pieces.map((s, i) => (inside(i) ? { ...s, muted: off } : s)) };
      }
      if (next === was && was === before.was) return note(off ? (whole ? 'It’s muted already.' : 'That part is silent already.') : 'The sound is on already.');
      if (next === was && !was.segments.some((s) => s.muted !== off)) return note(off ? 'It’s muted already.' : 'The sound is on already.');
      return did(next, whole ? (off ? `Muted the clip’s sound${state.audio.music && /\b(?:everything|all)\b/i.test(step.said) ? '. The music still plays' : ''}` : 'Turned the sound back on') : `${off ? 'Muted' : 'Turned the sound back on for'} ${got.where}`);
    }
    case 'speed': {
      if (step.rate < 0.25 || step.rate > 4) return miss('It can go from a quarter of the speed to four times as fast.');
      const got = spot();
      if (!('ranges' in got)) return { state, done: [], ...got };
      const whole = empty || (over.scopes[0].k === 'all' && !over.except);
      const to = (s: TimelineSegment): TimelineSegment => ({ ...s, ramp: null, speed: Math.min(4, Math.max(0.25, step.now ? Number((s.speed * step.rate).toFixed(3)) : step.rate)) });
      let next = state;
      let hit = false;
      // The last stretch first, so the ones before it keep their times.
      for (const r of [...got.ranges].reverse()) {
        const { pieces, inside } = whole ? { pieces: next.segments, inside: () => true } : cutAt(next, r.start, r.end);
        if (!pieces.some((_, i) => inside(i))) return miss('That part is too short to change.');
        if (pieces.some((s, i) => inside(i) && (to(s).speed !== s.speed || s.ramp))) { hit = true; next = withPieces(next, pieces.map((s, i) => (inside(i) ? to(s) : s))); }
      }
      if (!hit) return note(whole ? (step.rate === 1 ? 'It’s at normal speed already.' : 'It plays at that speed already.') : 'That part plays at that speed already.');
      const at = over.scopes.length === 1 && !over.except ? over.scopes[0].k : '';
      const where = at === 'start' || at === 'end' ? `at the ${at}` : at === 'at' ? `at ${got.where}` : /^(?:the|everything)/.test(got.where) ? `for ${got.where}` : /^(?:before|after)/.test(got.where) ? got.where : `from ${got.where}`;
      if (whole) return did(next, step.rate === 1 ? 'Back to normal speed' : step.much ? (step.rate > 1 ? 'Sped it up' : 'Slowed it down') : rateText(step.now ? next.segments[0].speed : step.rate));
      return did(next, `${step.rate === 0.5 ? 'Slow motion' : step.rate === 1 ? 'Normal speed' : rateText(step.rate)} ${where}`);
    }
    case 'mono': {
      const got = spot();
      if (!('ranges' in got)) return { state, done: [], ...got };
      // With the whole video gray already, “only from 5 to 9” gives the rest its color back.
      const gray = state.colorLook === 'noir' || state.colorLook === 'silver';
      if (gray && !/\b(?:only|just)\b/i.test(step.said)) return miss('It’s black and white all the way through already. Say “black and white only from 5 to 9” to give the rest its color back.');
      let next = gray ? { ...state, colorLook: 'none' as const } : state;
      for (const r of got.ranges) { const added = addFx(next, { ...fxSpec('mono')!, seconds: r.end - r.start }, r.start); if (added.error) return miss(added.error); next = added.state; }
      return did(next, `Black and white ${over.scopes[0].k === 'at' ? `at ${got.where}` : /^(?:the|everything)/.test(got.where) ? `for ${got.where}` : /^(?:before|after)/.test(got.where) ? got.where : `from ${got.where}`}`);
    }
    case 'zoom': {
      const got = find(over, state, before, 1.4);
      if (!('ranges' in got)) return { state, done: [], ...got };
      const spots = got.ranges.filter((r) => !state.effects.some((e) => isZoom(e) && Math.abs(e.start - r.start) < 0.3));
      if (!spots.length) return note('It already zooms in there.');
      const added = spots.map((r): EditorEffect => ({ id: nextEditorId('fx'), type: 'zoom_punch', start: r.start, duration: r.end - r.start, intensity: Math.min(0.9, Math.max(0.35, 0.6 * step.size)), target: 'both' }));
      return did({ ...state, effects: [...state.effects, ...added] }, `Zoomed in ${over.scopes.every((s) => s.k === 'at') ? 'at' : over.scopes.every((s) => s.k === 'range') ? 'from' : 'for'} ${got.where}`);
    }
    case 'unzoom': {
      const has = state.effects.filter(isZoom);
      if (!has.length) return note('There’s no zoom to remove.');
      const got = step.which.some && has.length > 1 ? pick({}, has, 'zoom', (w) => `remove ${w}`) : pick(step.which.some ? {} : step.which, has, 'zoom', (w) => `remove ${w}`);
      if (!Array.isArray(got)) return { state, done: [], ...got };
      return did({ ...state, effects: state.effects.filter((e) => !got.includes(e)) }, got.length > 1 ? `Removed ${got.length} zooms` : has.length > 1 ? `Removed the zoom at ${secs(got[0].start)}` : 'Removed the zoom');
    }
    case 'title': {
      const text = step.words;
      if (!/[\p{L}\p{N}]/u.test(text)) return { state, done: [], ask: 'What should it say? Put the words in quotes, like: title “Wait for it”.', waits: { words: 'title §' } };
      const has = titlesOf(state);
      if (step.swap && has.length && empty) return carryOut({ ...step, does: 'retitle', which: step.which ?? {}, words: text }, state, before);
      const label = text.slice(0, 80);
      const put = (id: string, start: number, seconds: number, where: string): Did => {
        const added = addFx(state, { ...fxSpec(id)!, label, seconds: Math.max(0.5, seconds) }, start);
        return added.error ? miss(added.error) : did(added.state, `Put “${text}” ${where}`);
      };
      const id = step.place === 'top' ? 'chapter' : step.place === 'bottom' ? 'lower_third' : step.place === 'end' ? 'end_card' : 'big_title';
      const place = step.place === 'top' ? 'at the top' : step.place === 'bottom' ? 'at the bottom' : step.place === 'middle' ? 'in the middle' : 'on the screen';
      const [s] = over.scopes;
      if (step.place === 'end' && !s) return put('end_card', total - Math.min(total, over.lasting ?? 2.5), over.lasting ?? 2.5, 'at the end');
      if (empty && over.lasting !== null) {
        const n = secs(over.lasting);
        return { state, done: [], ask: `When should “${text}” show for ${n}?`, ways: [{ label: `The first ${n}`, say: `${step.said} from 0 s to ${over.lasting} s`.replace(/ for (?:about )?\d[\d.]* s/, '') }, { label: `The last ${n}`, say: `${step.said} at the end`.replace(/ for (?:about )?\d[\d.]* s/, ` for ${over.lasting} s`) }], waits: { part: `${step.said} §`.replace(/ for (?:about )?\d[\d.]* s/, ''), long: over.lasting } };
      }
      if (empty || s.k === 'all') {
        if (step.place === 'bottom') return put('lower_third', 0, total, 'at the bottom');
        if (step.place === 'middle') return put('big_title', 0, total, 'in the middle');
        if (text.length > 60) return miss('A title can be 60 letters at most.');
        return state.hookHeadline === text ? note('That’s the title already.') : did({ ...state, hookHeadline: text }, `Title: “${text}”`);
      }
      if (s.k === 'end') return put(step.place ? id : 'end_card', total - (over.lasting ?? 2.5), over.lasting ?? 2.5, 'at the end');
      const got = find(over, state, before, 2);
      if (!('ranges' in got)) return { state, done: [], ...got };
      if (got.ranges.length !== 1) return miss('A title can be on for one stretch at a time. Say which, like “from 2 to 5”.');
      const [r] = got.ranges;
      return put(id, r.start, r.end - r.start, `${place} ${s.k === 'at' ? `at ${got.where}` : /^the/.test(got.where) ? `for ${got.where}`.replace('for the start', 'at the start') : `from ${got.where}`}`);
    }
    case 'untitle': case 'retitle': case 'moveTitle': case 'holdTitle': case 'placeTitle': case 'showTitle': {
      const has = titlesOf(state);
      const again = (w: string) => (step.does === 'untitle' ? `remove ${w}` : step.does === 'retitle' ? step.words ? `change ${w.replace(/^the title (?=“)/, '')} to “${step.words}”` : `reword ${w}` : step.said.replace(/\b(?:the |my )?(?:title|headline|text)\b/, w));
      if (!has.length) return step.does === 'untitle' ? note('There’s no title to remove.') : step.does === 'showTitle' ? { state, done: [], ask: 'What should it say? Put the words in quotes, like: title “Wait for it”.', waits: { words: `title § ${over.scopes.map(scopeText).join(' and ')}` } } : { state, done: [], ask: 'There’s no title yet. What should it say? Put the words in quotes, like: title “Wait for it”.', waits: { words: 'title §' } };
      const got = pick(step.which, has, 'title', again);
      if (!Array.isArray(got)) return { state, done: [], ...got };
      if (step.does === 'untitle') return did(without(state, got), got.length > 1 ? `Removed ${got.length} titles` : has.length > 1 ? `Removed the title “${got[0].label}”` : 'Removed the title');
      const [e] = got;
      if (step.does === 'retitle') {
        if (!step.words) return { state, done: [], ask: `What should it say instead of “${e.label}”?`, waits: { words: `change “${e.label}” to §` } };
        if (step.words === e.label) return note('That’s the title already.');
        const next = e.id === HEAD ? { ...state, hookHeadline: step.words.slice(0, 60) } : { ...state, effects: state.effects.map((x) => (x === e ? { ...x, label: step.words.slice(0, 80) } : x)) };
        return did(next, `Changed the title “${e.label}” to “${step.words}”`);
      }
      if (step.does === 'placeTitle' || step.does === 'showTitle') {
        // The headline has one place and is on all the way, so somewhere else it’s a title like the others.
        const where = step.does === 'placeTitle' ? { top: 'at the top', middle: 'in the middle', bottom: 'at the bottom', end: 'at the end' }[step.place] : '';
        const at = step.does === 'showTitle' ? find(over, state, before) : null;
        if (at && !('ranges' in at)) return { state, done: [], ...at };
        if (at && at.ranges.length !== 1) return miss('A title can be on for one stretch at a time. Say which, like “from 2 to 5”.');
        let next = state;
        for (const x of got) {
          const span = at ? at.ranges[0] : { start: x.start, end: x.start + x.duration };
          if (x.id !== HEAD && at) { next = { ...next, effects: next.effects.map((y) => (y.id === x.id ? { ...y, start: span.start, duration: span.end - span.start } : y)) }; continue; }
          const id = step.does === 'placeTitle' ? { top: 'chapter', middle: 'big_title', bottom: 'lower_third', end: 'end_card' }[step.place] : 'big_title';
          if (x.id === HEAD ? step.does === 'placeTitle' && step.place === 'top' : x.fx === id) continue;
          const added = addFx(without(next, [x]), { ...fxSpec(id)!, label: x.label ?? '', seconds: span.end - span.start }, span.start);
          if (added.error) return miss(added.error);
          next = added.state;
        }
        if (next === state) return note(`The title is ${where || 'there'} already.`);
        const name = got.length > 1 ? `${got.length} titles` : `“${got[0].label}”`;
        return did(next, at ? `“${got[0].label}” now shows ${/^the/.test(at.where) ? `for ${at.where}` : `from ${at.where}`}` : `Moved ${name} ${where.replace(/^at|^in/, 'to')}`);
      }
      if (got.length > 1) {
        let next = state;
        for (const x of got.filter((y) => y.id !== HEAD)) next = carryOut({ ...step, which: { at: x.start + 0.01 } } as Step, next, before).state;
        return next === state ? note('They can’t change any further.') : did(next, `Changed ${got.filter((y) => y.id !== HEAD).length} titles`);
      }
      if (e.id === HEAD) return miss('That title is on all the way through, so it has no time to change. Say when it should show, like: title “' + e.label + '” from 2 to 5.');
      const start = step.does === 'moveTitle' ? Math.min(total - e.duration, Math.max(0, step.to ?? e.start + (step.by ?? 0))) : e.start;
      const seconds = step.does === 'holdTitle' ? Math.min(total - e.start, Math.max(0.5, step.to ?? e.duration + (step.by ?? 0))) : e.duration;
      if (Math.abs(start - e.start) < 0.05 && Math.abs(seconds - e.duration) < 0.05) return note('The title is there already.');
      return did({ ...state, effects: state.effects.map((x) => (x === e ? { ...x, start, duration: seconds } : x)) }, `The title “${e.label}” now shows from ${secs(start)} to ${secs(start + seconds)}`);
    }
    default: return note('');
  }
}

/** The part of the video a step was about, on the version somebody asked about, for “the rest”. */
export const usedBy = (step: Step, before: Before): SilenceRegion[] => (step.does === 'guard' ? [] : partOf(step, before));
/** The part of the video a step names. */
export function partOf(step: Step, before: Before): SilenceRegion[] {
  if (!over(step).length) return [];
  const got = find(step.over, before.was, { ...before, used: [] });
  if (!('ranges' in got)) return [];
  return step.does === 'keep' ? others(got.ranges, totalOutputDuration(before.was)) : got.ranges;
}
const over = (step: Step): Scope[] => step.over.scopes;
