/**
 * Carries out a whole typed request, or none of it. `grammar.ts` reads the parts it fully understands,
 * the matcher in `say.ts` has a go at the others, and this holds the result to the rules: what it was
 * told to leave alone is left alone, a change for one part never lands on the whole video, and when any
 * of it couldn’t be done, nothing is until the person says yes.
 */
import { cutParts, totalOutputDuration, type QuickEditorState, type SilenceRegion } from '../features/quickEditor/model.js';
import { editFacts, type Fact } from './editFacts.js';
import { kept, placeText, rateOf, readPlan, THERE, type Kept, titled, type Ask, type Plan, type Step, type Waits, type Way } from './grammar.js';
import { willDo } from './ready.js';
import type { Act, Said } from './say.js';
import { carryOut, nowAt, partOf, usedBy, type Before } from './steps.js';
import { readScopes, scopeText, secs, tidyTimes, type Scope } from './times.js';
import { inEnglish } from './tongues.js';
import { LOUD, plainWords } from './words.js';

export type Reader = {
  /** The matcher, with the clip it is for. */ closest: (text: string, state: QuickEditorState, sure: boolean) => Said;
  known: ReadonlySet<string>; english: (word: string) => boolean; question: RegExp; loudest: number | null; quiet: Before['quiet'];
};

/* ---------- What was said before ---------- */

type Told = { before: QuickEditorState; plan: Plan; at: number };
/** By what the edit is, not which object it is: the editor keeps copies, and undo brings old ones back. */
const memory = new Map<string, Told>();
const keyOf = (state: QuickEditorState): string => JSON.stringify(state, (name, value) => (/^(?:id|selectedSegmentId|dataUrl|src|url)$/.test(name) ? undefined : value));
function remember(after: QuickEditorState, told: Told): void {
  const key = keyOf(after);
  memory.delete(key);
  memory.set(key, told);
  if (memory.size > 80) memory.delete(memory.keys().next().value!);
}

/* ---------- Rules ---------- */

/** Answers that aren’t a problem: it is that way already, or there was nothing there. */
const FINE = /\balready\b|nothing left|^There’s no (?!loud|quiet)|^There (?:are|is) no\b|stays? as (?:it is|they are)|stay in\.|^OK, “|^OK\.|won’t be one|^Nothing is cut|is all there|^It isn’t /;
const HELD = /^I’m not sure what you meant/;
/** Nothing was recognised, so it may be an answer nobody planned for. Any other reply knows what was asked for. */
const LOST = /^(?:I couldn’t match|It can(?:’|')t answer|It knows simple requests)/;
/** “Make it funnier” and “can you find the best part” ask for something, whether or not it can be done. */
const ANOTHER = /^(?:(?:please|now|also|then|and|ok(?:ay)?|instead|(?:can|could|would|will) (?:you|it|we|i)|i (?:want|need|would like)(?: (?:you|it))?(?: to)?),? )*(?:add|put|make|turn|give|find|join|merge|combine|change|use|show|write|draw|generate|create|insert|import|upload|share|send|export|replace|rotate|flip|fix|improve|animate)\b(?:\s+\S+){2}/i;
const whole = (f: Fact, total: number): boolean => f.kind === 'set' || ((f.kind === 'speed' || f.kind === 'mute' || f.kind === 'unmute') && f.to - f.from > total - 0.3);
const local = (scopes: readonly Scope[]): boolean => scopes.some((s) => !(s.k === 'all' || s.k === 'rest'));

const BREAKS: Record<Exclude<Kept, 'all'>, [(f: Fact) => boolean, string]> = {
  length: [(f) => f.kind === 'cut' || f.kind === 'speed', 'the length'],
  sound: [(f) => f.kind === 'mute' || f.kind === 'unmute' || (f.kind === 'set' && /volume|loudness|voice|music/.test(f.what)) || ('what' in f && f.what.startsWith('sound ')), 'the sound'],
  captions: [(f) => 'what' in f && f.what.startsWith('caption'), 'the captions'],
  title: [(f) => 'what' in f && /^(?:headline|big_title|slam|typed|lower_third|chapter|tag|ticker|quote|end_card)$/.test(f.what), 'the title'],
  color: [(f) => 'what' in f && /^(?:look|exposure|contrast|saturation|vignette|grain|mono)$/.test(f.what), 'the color'],
  zoom: [(f) => 'what' in f && /zoom|push_in|pull_out/.test(f.what), 'the zoom'],
  frame: [(f) => 'what' in f && /^(?:shape|frame|framing)$/.test(f.what), 'the frame'],
  speed: [(f) => f.kind === 'speed', 'the speed'],
  effects: [(f) => f.kind === 'add' && !f.what.startsWith('sound ') && !/title|lower_third|chapter|end_card/.test(f.what), 'the effects'],
};
/** What a change would do to something it was told to leave alone. */
function broken(guards: readonly Step[], facts: readonly Fact[], before: Before): string | null {
  for (const g of guards) {
    if (g.does !== 'guard') continue;
    const voice = g.kept.includes('sound') && !/\bmut|\bsilen/i.test(g.said) && facts.find((f) => f.kind === 'speed');
    if (voice && voice.kind === 'speed') return `It can’t keep the sound the same at another speed: ${Number(voice.rate) < 1 ? 'slower makes voices lower' : 'faster makes voices higher'}.`;
    if (/^not\b/i.test(g.said) && g.kept.includes('sound') && facts.some((f) => f.kind === 'cut')) return 'A cut takes the sound of that part out too.';
    const parts = partOf(g, before);
    const near = (f: Fact) => 'from' in f && parts.some((r) => f.from < r.end - 0.1 && f.to > r.start + 0.1);
    if (parts.length) { if (facts.some((f) => near(f) && (g.kept.length ? g.kept.some((k) => k === 'all' || BREAKS[k][0](f)) : true))) return `That would change ${parts.map((r) => `${secs(r.start)} to ${secs(r.end)}`).join(' and ')}, which you said to leave alone.`; continue; }
    // “Don’t cut anything” beside a trim somebody asked for by name is about everything else.
    // “Don’t mute it” leaves the volume open, and “don’t cut anything” the speed.
    const verb = /\b(?:mut|silenc)/i.test(g.said) ? 'mute' : /\b(?:cut|trim|remov|delet|los)/i.test(g.said) && !/\b(?:length|duration|long|short)/i.test(g.said) ? 'cut' : null;
    // “Not the music” is about the music, and not the clip’s own sound.
    const tune = /\b(?:music|song|soundtrack)\b/i.test(g.said) && !/\b(?:sound|audio|voice|volume)\b/i.test(g.said);
    for (const k of g.kept) if (k !== 'all' && facts.some((f) => BREAKS[k][0](f) && (!tune || k !== 'sound' || ('what' in f && /music/.test(f.what))) && (!verb || !(k === 'sound' || k === 'length') || f.kind === verb))) return `That would change ${BREAKS[k][1]}, which you said to leave alone.`;
  }
  return null;
}

const CUTTING_OF = /\b(?:cut\w*|trim\w*|remov\w+|delet\w+|tak(?:e|es|en|ing)|rid|drop\w*|los(?:e|t|ing)|throw\w*|toss|chop\w*|skip\w*|snip\w*|shav\w+|ditch\w*|eras\w+|scrap|discard|bin|yank|lop|axe|exclude|nuke|zap|crop|quit|clean\w*|gone|out|off|away|keep\w*|kept|only|just|leave|leaving|left|use|save|short\w*|long\w*|length|half|third|quarter|pauses?|paus\w+|silen\w+|quiet|gaps?|dead|boring|slow|drags?|tight\w*|condense|compress|fast\w*|snapp\w+|start\w*|begin\w*|end\w*|stop\w*|finish\w*|ready|last|first|run|runs|play|seconds?|\\d+ s|s|back|undo|good|best|loud\w*|want|need|show|give|get|make it \\d+)\b/;
const GOING = /\b(?:cut|trim|remove|delete|take|get rid|drop|lose|throw|toss|chop|skip|snip|shave|ditch|erase|scrap|discard|bin|yank|lop|axe|exclude|nuke|zap|gone|off|out|away|not needed)\b/;
const STAYING = /\b(?:keep\w*|kept|only|just|leave|left|use|save|down|start\w*|begin\w*|end|ends|finish\w*|stop\w*|short\w*|length|long\w*|make|under|within|half|third|quarter|rest|else|except|pauses?|silen\w+|quiet|gaps?|dead|loud\w*|boring)\b|(?<!\d s |\d )\bto (?=\d)/;
const POINTING = /\b(?:the|that|this|those|these) (?:\w+ )?(?:part|bit|section|piece|moment|scene|spot)s?\b|\b(?:after|before) (?:it|that|this)\b|\bin between\b/;
/**
 * A last look at what a request came to, whoever read it: a cut nobody asked for, a cut much bigger than the
 * part that was named, or the whole video changed when only a part was pointed at. Those are asked about first.
 */
function odd(plan: Plan, facts: readonly Fact[], before: Before): string | null {
  const words = plainWords(tidyTimes(plan.clauses.join(', ').replace(/“[^”]*”/g, ' ').toLowerCase()));
  const total = totalOutputDuration(before.was);
  const gone = facts.flatMap((f) => (f.kind === 'cut' ? [{ start: f.from, end: f.to }] : []));
  const sum = (parts: readonly SilenceRegion[]): number => parts.reduce((n, r) => n + r.end - r.start, 0);
  if (sum(gone) > 0.3) {
    const that = `That would cut ${secs(sum(gone))} of the video`;
    if (plan.praised) return `${that}, and you said there’s something good in it.`;
    if (/\b(?:part|bit|section|piece) (?:where|when) (?:nothing|not much)\b/i.test(plan.clauses.join(' '))) return `It can’t see what happens in the clip, only hear where it goes quiet. ${that}.`;
    // “Just the funny part” is a part to keep, though it has no word for cutting.
    if (!CUTTING_OF.test(words) && !/^(?:just|only)\b/i.test(plan.clauses.join(' ').trim()) && !/^(?:the )?(?:loud\w*|funn\w+|main|key|clutch|craz\w+|insane|hype|scream\w*) (?:part|bit|moment|scene|section|clip)$/.test(words.trim())) return `${that}, and you didn’t ask for a cut.`;
    const parts = plan.steps.filter((s) => s.does !== 'guard' && !s.over.except && s.over.scopes.length);
    const named = parts.every((s) => s.over.scopes.every((x) => !['start', 'end', 'loud', 'gap', 'rest', 'all', 'afterLoud', 'beforeLoud'].includes(x.k))) ? parts.flatMap((s) => partOf({ ...s, does: 'cut' } as Step, before)) : [];
    if (named.length && !STAYING.test(words) && GOING.test(words) && sum(gone) > sum(named) + 1) return `${that}, much more than the part you named.`;
    // “Keep everything but the first 3 seconds” names what goes.
    if (named.length && /\b(?:keep|only)\b/.test(words) && !/\b(?:but|except\w*|besides|apart|other than|minus)\b/.test(words) && !GOING.test(words) && named.some((r) => gone.some((g) => Math.min(g.end, r.end) - Math.max(g.start, r.start) > 0.3))) return `${that}, and some of it is what you said to keep.`;
  }
  if (POINTING.test(words) && facts.length && facts.every((f) => whole(f, total) && !('what' in f && /^caption|^headline|^music|^opening hook|^transitions/.test(f.what)))) return 'That would change the whole video, not one part of it.';
  return null;
}

/* ---------- One plan ---------- */

type Ran = { state: QuickEditorState; done: string[]; problems: string[]; notes: string[]; ask?: Ask; act?: Act; doubt: boolean; /** It did something, but a word in it may turn the meaning. */ unclear?: true };
const TURNS = /\b(?:if|unless|except|excluding|or|every|each|other|another|twice|never|instead|than|almost|nearly|why|who|did|was|were|had|until|till|while|when|where|whenever|gradually|increasingly|progressively|bit by bit|little by little|over time|most|some of|one of|either|neither)\b/;
const SHARES = /\b(?:half|third|quarter|halve)\b/;
const CUTTING = /\b(?:cut|trim|remove|delete|keep|only|shorter|shorten|pauses?|long)\b/;

/** Things that happen at a moment, and don’t fill the stretch before or after one. */
const MOMENTS = /\b(?:zoom|flash|shake|glitch|boom|whoosh|ding|bell|clap|freeze|explosion|sound|noise|pop|punch|title|headline)\w*\b/i;
/** A change for one part that the matcher made to the whole video, said the way it can be done. */
function tooWide(clause: string, step: Step, state: QuickEditorState, reader: Reader): string | null {
  const { scopes, except, lasting } = step.over;
  // “Export at 60” is a rate.
  if ((!local(scopes) && !except && lasting === null) || /\b(?:save|export|render|download)\b/i.test(clause)) return null;
  const alone = reader.closest(/\b(?:keep|leave|want|have|use)\b/i.test(clause) ? clause : clause.replace(/\b(?:only|just)\b ?/gi, ''), state, true);
  const facts = editFacts(state, alone.state);
  const total = totalOutputDuration(state);
  if (!facts.length || !facts.every((f) => whole(f, total))) return except && facts.length ? 'It can’t leave one part out of that. Say which seconds to change instead, like “from 5 to 9”.' : null;
  // “Make it 10 seconds” and “captions at the top” name no part of the video.
  if (facts.every((f) => f.kind === 'set' && /^caption|^headline|^music fade|^opening hook|^transitions/.test(f.what)) && !scopes.some((s) => ['range', 'at', 'first', 'last', 'from', 'until', 'share', 'middle'].includes(s.k))) return null;
  if (facts.every((f) => f.kind === 'set' && /volume|loudness/.test(f.what))) return 'Volume is for the whole clip. It can silence a part, like “mute 10 to 14”.';
  const name = alone.done.map(willDo).join(' and ');
  return `It can’t do that to one part: “${name}” changes the whole video. Say it without a time to do that.`;
}

/** “The part after it” is worked out from the part named just before it, in this request or the last one. A guess would change the whole video. */
function pointed(plan: Plan, before: Before, at: number): Plan | Ask {
  const start = before.was;
  const told = memory.get(keyOf(start));
  const old = told && lastOf(told.plan);
  const steps: Step[] = [];
  const clauses: string[] = [];
  for (const [i, step] of plan.steps.entries()) {
    const points = (s: Scope): s is Extract<Scope, { k: 'after' | 'before' | 'between' }> => s.k === 'after' || s.k === 'before' || s.k === 'between';
    const one = step.over.scopes.find(points);
    // “Zoom in just before 12” ends at 12. It doesn’t fill everything up to there.
    const [till] = step.over.scopes;
    if (!one && step.over.scopes.length === 1 && till.k === 'until' && !step.over.except && ['match', 'zoom'].includes(step.does) && MOMENTS.test(step.said) && /\bbefore \d/.test(step.said) && !/\b(?:no|dont|not|every|all|keep|only)\b/.test(step.said)) {
      const next = placed(step, [{ k: 'at', a: Number(Math.max(0, till.b - (/\bzoom/i.test(step.said) ? 1.4 : 1)).toFixed(2)) }], at, new Set());
      steps.push(next.step); clauses.push(next.clause); continue;
    }
    if (!one) { steps.push(step); clauses.push(plan.clauses[i]); continue; }
    // A moment has no length, so nobody can say where the part after it begins.
    const near = [...steps].reverse().find((s) => s.over.scopes.some((x) => x.k !== 'all' && x.k !== 'rest'));
    const own = near ?? (old && told ? old : undefined);
    const vague = own?.over.scopes.some((s) => ['start', 'end', 'loud'].includes(s.k) || (s.k === 'at' && one.k !== 'between' && own.does !== 'title'));
    const parts: SilenceRegion[] = !own || vague ? [] : partOf({ ...own, does: 'cut' } as Step, near ? before : { ...before, was: told!.before }).sort((a, b) => a.start - b.start);
    const [first, last] = [parts[0], parts[parts.length - 1]];
    const now = (a: number, b: number) => (near ? [{ start: a, end: b }] : nowAt(told!.before, start, a, b));
    const end = totalOutputDuration(near ? start : told?.before ?? start);
    const from = last && one.k === 'after' ? now(0, last.end).slice(-1)[0]?.end ?? 0 : null;
    const until = first && one.k === 'before' ? now(first.start, end)[0]?.start ?? totalOutputDuration(start) : null;
    const gap = one.k === 'between' && parts.length > 1 ? now(parts[0].end, parts[1].start) : [];
    const tidy = (n: number) => Number(n.toFixed(2));
    const spot: Scope | null = from !== null ? (one.n ? { k: 'range', a: tidy(from), b: tidy(from + one.n) } : { k: 'from', a: tidy(from) })
      : until !== null ? (one.n ? { k: 'range', a: tidy(Math.max(0, until - one.n)), b: tidy(until) } : { k: 'until', b: tidy(until) })
        : gap.length ? { k: 'range', a: tidy(gap[0].start), b: tidy(gap[gap.length - 1].end) } : null;
    if (!spot) {
      const say = (part: string) => [...clauses, blank(step, at).replace('§', part), ...plan.clauses.slice(i + 1)].join(', ');
      return one.k === 'between' ? { ask: 'Between what? Say the seconds, like “5 to 9”.', waits: { part: say('§') } }
        : { ask: `${one.k === 'after' ? 'After' : 'Before'} what? Say the seconds, like “${one.k} 9”.`, waits: { part: say(`${one.n ? `the ${one.n} seconds` : 'everything'} ${one.k} §`) } };
    }
    // “A whoosh right before it” is at a moment, and ends where the part begins.
    const moment = !one.n && ['match', 'zoom', 'title'].includes(step.does) && MOMENTS.test(step.said);
    const n = step.does === 'title' ? 2 : /\bzoom/i.test(step.said) ? 1.4 : 1;
    const there: Scope = !moment ? spot : from !== null ? { k: 'at', a: tidy(from) } : { k: 'at', a: tidy(Math.max(0, until! - n)) };
    const next = placed(step, step.over.scopes.map((s) => (points(s) ? there : s)), at, new Set());
    steps.push(next.step); clauses.push(next.clause);
  }
  return { ...plan, steps, clauses };
}

function run(given: Plan, start: QuickEditorState, reader: Reader, sure: boolean, typed: string, at: number): Ran {
  const before: Before = { was: start, used: [], loudest: reader.loudest, quiet: reader.quiet };
  const plan = pointed(given, before, at);
  const out: Ran = { state: start, done: [], problems: [], notes: [], doubt: false };
  if ('ask' in plan) return { ...out, ask: plan };
  const { steps, clauses } = plan;
  if (clauses.some((c, i) => c !== given.clauses[i])) typed = clauses.join(', ');
  const guards = steps.filter((s) => s.does === 'guard');
  const says: { i: number; done: string[] }[] = [];
  const asIf = (i: number, say: string): string => clauses.map((c, n) => (n === i ? say : c)).join(', ');
  /** The answer goes into the whole request, not only the part that asked. */
  const fit = (w: Waits, i: number): Waits => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, typeof v === 'string' ? asIf(i, v) : v]));

  /** An answer in words that asks for something says what it is waiting for. */
  const open = (text: string, i: number): Waits | undefined => {
    const spot = blank(steps[i], at);
    return /\bHow many seconds\b/.test(text) ? { n: 'cut § seconds', part: 'cut §' } : /\b(?:Say|Give it|Which part\b.*)\b.*\b(?:time|seconds|start and an end)\b/.test(text) && !/^Say it in your own words/.test(text) ? { part: spot } : /\bsay(?:ing)? what it should say|What should (?:it|the title) say/i.test(text) ? { words: ['title §', ...steps[i].over.scopes.map(scopeText), ...(steps[i].over.lasting === null ? [] : [`for ${steps[i].over.lasting} s`])].join(' ') } : /^How fast/.test(text) ? { rate: `play it at § speed` } : undefined;
  };
  const matcher = (list: number[]): void => {
    if (!list.length) return;
    for (const i of list) { const wide = tooWide(clauses[i], steps[i], out.state, reader); if (wide) out.problems.push(wide); }
    if (out.problems.length) list = list.filter((i) => tooWide(clauses[i], steps[i], out.state, reader) === null);
    if (!list.length) return;
    const alone = list.length === steps.length;
    // In “make it warm only from 10 to 15”, “only” isn’t about what to keep.
    const say = (i: number): string => (local(steps[i].over.scopes) && !/\b(?:keep|leave|want|have|use)\b/i.test(clauses[i]) ? clauses[i].replace(/\b(?:only|just)\b ?/gi, '') : clauses[i]);
    const holds = guards.filter((g) => g.does === 'guard' && g.kept.includes('length')).map((g) => g.said);
    const got = reader.closest(alone ? typed : [...holds, ...list.map(say)].join(', '), out.state, sure);
    let { state } = got;
    let done = [...got.done];
    // “Snow from 5 to 10”: the matcher places it, and this gives it the length that was said.
    const only = list.length === 1 ? steps[list[0]].over : null;
    // “Make it ready but don’t zoom” is ready without the zoom.
    if (guards.some((g) => g.does === 'guard' && g.kept.includes('zoom')) && done.some((d) => /^Zoomed/.test(d)) && done.length > 1) {
      state = { ...state, effects: state.effects.filter((e) => e.type !== 'zoom_punch' || out.state.effects.some((x) => x.id === e.id)) };
      done = done.filter((d) => !/^Zoomed/.test(d));
    }
    const added = state.effects.filter((e) => !out.state.effects.some((x) => x.id === e.id));
    if (only && added.length === 1 && added[0].type === 'fx' && !only.except && !(MOMENTS.test(clauses[list[0]]) && /\b(?:before|after)\b/.test(clauses[list[0]])) && (only.lasting !== null || only.scopes.some((s) => !['at', 'start', 'end', 'loud', 'all'].includes(s.k)))) {
      const [e] = added;
      const spot = only.lasting !== null && !only.scopes.length ? [{ start: e.start, end: Math.min(totalOutputDuration(state), e.start + only.lasting) }] : usedBy(steps[list[0]], { ...before, was: state });
      if (spot.length === 1) { state = { ...state, effects: state.effects.map((x) => (x === e ? { ...x, start: spot[0].start, duration: spot[0].end - spot[0].start } : x)) }; done = done.map((d) => `${d.replace(/ (?:at [\d.]+ s|at the (?:start|end)|on the loudest moment|all the way through|from .* s|for .* s)\b.*$/, '')} from ${secs(spot[0].start)} to ${secs(spot[0].end)}`); }
    }
    out.act = got.act ?? out.act;
    if ((got.ways || got.waits) && !got.done.length) { out.ask ??= { ask: got.missed.join(' '), ways: got.ways?.map((w) => ({ ...w, say: asIf(list[0], w.say) })), waits: got.waits && fit(got.waits, list[0]) }; return; }
    // The matcher goes by the words it knows. When one of these is there too, the request may mean something else.
    if (!sure && !got.unsure && done.length && list.some((i) => {
      const words = plainWords(clauses[i]).replace(/“[^”]*”/g, ' ').replace(/\b(?:each|either) (?:end|side)\b|\bthan (?:that|this|now|it is)\b|\b(?:no )?(?:longer|more|less|shorter) than (?=\d|half|a |one )|\b(?:until|till) (?=\d)/g, ' ');
      return TURNS.test((LOUD.test(words) ? words.replace(/\bwhen\b/, ' ') : words).replace(/\bwhen (?:it|that|this) happens\b/, ' ')) || (SHARES.test(words) && !done.some((d) => /%|half/.test(d)));
    })) out.unclear = true;
    // “Flash at 5 and 9” done in one place is half of it.
    const spots = only?.scopes.filter((s) => local([s])).length ?? 0;
    if (spots > 1 && !got.unsure && added.length === 1 && editFacts(out.state, state).length === 1) out.problems.push('It put that in one place only. Ask for one place at a time.');
    if (got.unsure) out.doubt = true;
    for (const m of got.missed) {
      // “Faster, but keep it 30 seconds” can’t have both.
      const wanted = Number(/\b(\d+(?:\.\d+)?) s\b/.exec(clauses[list[0]])?.[1] ?? 0);
      const is = Number(/^It’s ([\d.]+) s long already/.exec(m)?.[1] ?? NaN);
      if (steps.length > 1 && wanted > is + 0.5) { out.problems.push(`That makes it ${secs(is)} long, not ${secs(wanted)}.`); continue; }
      // “Keep 7” beside a cut isn’t kept just because nothing was done about it.
      if (/stays as it is\.$/.test(m) && /^OK, /.test(m) && (/\d/.test(m) || (steps.length > 1 && !kept(plainWords(/“([^”]*)”/.exec(m)?.[1] ?? '')).length && !/everything|\ball\b/.test(m)))) { out.problems.push(`I’m not sure what “${/“([^”]*)”/.exec(m)?.[1] ?? clauses[list[0]]}” should do here.`); continue; }
      if (HELD.test(m)) { out.problems.push(m); continue; }
      // A button beside the answer finishes these.
      const waits = got.done.length ? undefined : open(m, list[0]);
      if (waits) { out.ask ??= { ask: got.missed.join(' '), waits: fit(waits, list[0]) }; return; }
      (FINE.test(m) || (got.act && !/^(?:It can’t|I couldn’t match)/.test(m)) ? out.notes : out.problems).push(m);
    }
    if (editFacts(out.state, state).length || done.length) out.state = state;
    says.push({ i: list[0], done });
  };

  const clocked = (s: Step): boolean => s.over.scopes.some((x) => ['at', 'range', 'from', 'until'].includes(x.k));
  const tops = steps.filter((s) => s.does === 'title' && !s.over.scopes.length && s.over.lasting === null && s.place !== 'bottom' && s.place !== 'middle' && s.place !== 'end');
  if (tops.length > 1) { out.ask = { ask: 'Those titles would sit on top of each other. Say when each one shows, like “title “A” at 2 seconds”.' }; return out; }
  const old = steps.flatMap((s, i) => (s.does === 'match' ? [i] : []));
  if (old.length === steps.length) matcher(old);
  else {
    const edge = (i: number) => !clocked(steps[i]) && !CUTTING.test(plainWords(clauses[i]));
    // Times are read off the video as it was, so what has one goes in before anything is cut.
    matcher(old.filter((i) => clocked(steps[i])));
    const rest = steps.map((_, i) => i).filter((i) => steps[i].does !== 'guard' && !(steps[i].does === 'match' && clocked(steps[i])));
    // What goes at the start or the end goes on what the cuts leave.
    const late = (i: number): boolean => (steps[i].does === 'match' ? edge(i) : ['title', 'zoom', 'mono'].includes(steps[i].does) && !clocked(steps[i]));
    for (const i of [...rest.filter((x) => !late(x)), ...rest.filter((x) => late(x) && steps[x].does !== 'match')]) {
      const step = steps[i];
      if (step.does === 'match') { matcher([i]); continue; }
      before.used = steps.slice(0, i).flatMap((s) => usedBy(s, before));
      // “Mute 5 to 9”, then “speed up the rest”
      const told = before.used.length ? undefined : memory.get(keyOf(start));
      const old = told && lastOf(told.plan);
      if (told && old && !['cut', 'keep', 'back'].includes(old.does)) before.used = partOf(old, { ...before, was: told.before }).flatMap((r) => nowAt(told.before, start, r.start, r.end));
      const got = carryOut(step, out.state, before);
      if (step.cant) out.problems.push(step.cant);
      if (got.ask) {
        const open = blank(step, at);
        const ways = (got.ways ?? []).map((w) => ({ label: w.label, say: asIf(i, w.say.startsWith('§') ? open.replace('§', `from ${w.say.slice(1)}`) : w.say) }));
        out.ask ??= { ask: got.ask, ways, waits: fit(got.waits ?? (step.does === 'ask' ? {} : { part: step.over.scopes.some((s) => s.k === 'rest') ? open.replace('§', 'everything except §') : open }), i) };
        continue;
      }
      const waits = got.miss && open(got.miss, i);
      if (waits) { out.ask ??= { ask: got.miss!, waits: fit(waits, i) }; continue; }
      if (got.miss) out.problems.push(got.miss);
      // “Cut the first 5 but start at 3”
      if (got.note) (step.shift && steps.some((s) => s.does === 'cut') ? out.problems : out.notes).push(step.shift && steps.some((s) => s.does === 'cut') ? `The cut and “${clauses[i]}” don’t go together.` : got.note);
      if (got.done.length) { out.state = got.state; says.push({ i, done: got.done }); }
    }
    matcher(rest.filter((i) => late(i) && steps[i].does === 'match'));
  }
  // “Remove silence but keep the first pause” did both halves.
  if (says.some((s) => s.done.some((d) => /\bquiet\b/.test(d)))) out.notes = out.notes.filter((n) => !/quiet gaps stay in/.test(n));
  // “It needs a title. Call it My First Victory.”
  if (steps.some((s) => s.does === 'title')) out.problems = out.problems.filter((p) => !/^(?:Say what it should say|What should it say)/.test(p));
  out.done = [...new Set(says.sort((a, b) => a.i - b.i).flatMap((s) => s.done))];
  return out;
}

/* ---------- Following on from the last request ---------- */

/** “No mute” is without it. “No, mute it” is a change of mind. */
const LEAD = /^\s*(?:(?!no (?:more )?(?:mut(?:e|ing)|zoom\w*|titles?|text|cut(?:s|ting)?|sounds?|audio|music|captions?|subtitles|effects?|color|filters?|transitions?|speed\w*)(?: please)?\s*[.!]*$)(?:no+|nope|nah|actually|sorry|oops|wait|hmm+|ok(?:ay)?|well|and|but|or rather|not (?:there|then)|not that(?! (?:much|strong|bright|dark|loud|big|fast|slow)\b)|(?:do )?(?:it )?the other way(?: a?round)?|please)\b[\s,.!…-]*)+/i;
const TIMES_ONLY = /^(?:§|and|the|for|from|it|that|this|to|of|make|do|on|only|just|should|be|say|like|s|\s)*$/;
type Next = { plan: Plan; base: QuickEditorState; took: boolean } | Ask | { state: QuickEditorState; done: string[]; base: QuickEditorState } | null;

const PAINTS = 'red|green|blue|yellow|pink|purple|orange|white|black|gold|cyan|teal|lime|violet|gray|brown';
/** The words of the title a step was about, or null when it was about something else. */
const name0 = (step: Step): string | null => (step.does === 'title' || step.does === 'retitle' ? step.words : step.does === 'moveTitle' || step.does === 'holdTitle' || step.does === 'placeTitle' || step.does === 'showTitle' ? step.which.words ?? '' : null);
/** What people do with a part of a video. */
const partWays = (spot: string): Way[] => [{ label: 'Keep only that', say: `keep only ${spot}` }, { label: 'Cut it out', say: `cut ${spot}` }, { label: 'Mute it', say: `mute ${spot}` }];

const lastOf = (plan: Plan): Step | undefined => plan.steps.filter((s) => s.does !== 'guard').slice(-1)[0];
/** A step in its own words, with a § where its part goes. */
function blank(step: Step, at: number): string {
  const own = readScopes(plainWords(tidyTimes(step.said.toLowerCase())), at);
  const [head, ...tail] = own.scopes.length ? own.rest.split('§') : [`${own.rest} `, ''];
  return `${head}§${tail.join(' ')} ${step.said.match(/“[^”]*”/g)?.join(' ') ?? ''}`.replace(/\s+/g, ' ').trim();
}
/** Moves a step to another part, in its own terms. */
function elsewhere(step: Step, scopes: Scope[], at: number): { step: Step; clause: string } {
  const clause = blank(step, at).replace('§', scopes.map(scopeText).join(' and '));
  return { step: { ...step, over: { scopes, except: false, lasting: null }, said: clause, ...(step.shift ? { shift: undefined } : {}) } as Step, clause };
}
/** Goes part of the way, or further, along what the last change did to a number. */
function stretched(was: QuickEditorState, now: QuickEditorState, k: number): QuickEditorState | null {
  const go = (a: number, b: number, low: number, high: number) => Number(Math.min(high, Math.max(low, a + (b - a) * k)).toFixed(3));
  const adjust = Object.fromEntries(Object.entries(now.adjust).map(([key, v]) => [key, go(was.adjust[key as keyof typeof was.adjust], v, -1, 1)])) as typeof now.adjust;
  const loud = (s: QuickEditorState) => (s.audio.normalize ? 1 : s.audio.masterVolume);
  const same = was.segments.length === now.segments.length;
  const next: QuickEditorState = {
    ...now, adjust,
    audio: loud(was) === loud(now) ? now.audio : { ...now.audio, normalize: false, masterVolume: go(loud(was), loud(now), 0.05, 1.5) },
    captions: { ...now.captions, fontSize: Math.round(go(was.captions.fontSize, now.captions.fontSize, 28, 110)), yRatio: go(was.captions.yRatio, now.captions.yRatio, 0.16, 0.76) },
    effects: now.effects.map((e) => { const old = was.effects.find((x) => x.id === e.id); return e.label ? e : { ...e, intensity: go(old?.intensity ?? 0, e.intensity, 0.1, 1) }; }),
  };
  if (same && was.segments.some((s, i) => s.speed !== now.segments[i].speed)) return null;
  return editFacts(now, next).length ? next : null;
}

/** The same, read again when the matcher had it, so “black and white” gets its own part. */
function placed(step: Step, scopes: Scope[], at: number, known: ReadonlySet<string>): { step: Step; clause: string } {
  const moved = elsewhere(step, scopes, at);
  const again = step.does === 'match' ? readPlan(moved.clause, at, known) : null;
  return again?.steps.length === 1 ? { step: again.steps[0], clause: again.clauses[0] } : moved;
}

const GONE = '(?:(?:that|this|the) (?:part|bit|piece|section|one)|it|that|them)';
/** “Put that bit back in”, “actually keep that part”, “that part should stay”, after a cut. */
const OUT_AGAIN = new RegExp(`^(?:(?:bring|put|give|get|have|want|i want|i need|need|can i have) (?:me )?${GONE} back(?: in)?(?: again)?|${GONE} back(?: in)?|(?:bring|put) back ${GONE}|(?:keep|leave) (?:that|this) (?:part|bit|piece|section)(?: in| there| after all)*|(?:that|this) (?:part|bit|piece|section) (?:should|must|has to|needs to|can) (?:stay|be kept|be there)(?: in| there)*)$`);
function follow(text: string, start: QuickEditorState, at: number, known: ReadonlySet<string>): Next {
  const last = memory.get(keyOf(start));
  const lead = LEAD.exec(text)?.[0] ?? '';
  const meant = /^(?:(?:i|we) (?:mean(?:t)?|said|wanted|asked for)|(?:it|that) should (?:be|have been)|make (?:it|that)|change (?:it|that) to)\b/i.test(text.slice(lead.length));
  const instead = /\b(?:instead|rather)\b[.!]?\s*$/i.test(text);
  const turns = /\b(?:no+|nope|nah|actually|sorry|oops|wait|not that|not there|not then|other way)\b/i.test(lead);
  const rest = text.slice(lead.length).replace(/^(?:i|we) (?:mean(?:t)?|said|wanted|asked for)\b[\s,]*/i, '').replace(/,? not (?:the )?(?:first|last|start|end|beginning|other)(?: one| \d+)?[.!]?\s*$/i, '').replace(/\s+(?:instead|rather)\b[.!]?\s*$/i, '').replace(/[.!]+\s*$/, '').trim();
  const words = plainWords(tidyTimes(rest.toLowerCase()));
  const quote = /["“]([^"”]+)["”]/.exec(rest)?.[1];
  const none = (what: string): Next => ({ ask: `There’s no last change to go by. ${what}` });
  const other = /^(?:do |remove |cut )?(?:the )?other (?:one|title|zoom|text)$/.test(words);
  const SAME = /^(?:(?:do|and|also|now) )*(?:the )?same(?: thing)?(?: again)?\b|^(?:(?:and|also|now) )*do (?:that|it|this)(?= (?:to|at|for|on|from|in)\b)/;
  const again = SAME.test(words);
  const less = /^(?:(?:that is|thats|it is|its) )?(?:not (?:that|so|as|too|this) (?:much|strong|bright|dark|loud|big)|(?:a |tiny )*(?:bit |little )?less|(?:a (?:bit|little) )?(?:too|much too|way too) much|a bit much|half (?:of )?that|halfway(?: back)?)$/.test(words);
  const more = /^(?:(?:(?:do|make) (?:it|that) )?(?:a (?:bit|little|lot)|even|much|some|lots|slightly) )(?:more|further|stronger)$|^(?:more|not enough|further|more of (?:it|that))$/.test(words);
  if (/^(?:undo|revert|reset|take back) (?:everything|all(?: of (?:it|that))?|all (?:the |my )?(?:changes|edits)) (?:except|but|apart from|other than)\b/.test(words)) return { ask: 'It can’t take back everything but one thing. Undo takes changes back one at a time, newest first.' };
  if (!last) {
    if (THERE.test(rest) && !quote && /\b(?:there|that|this)\b/i.test(rest) && /\b(?:zoom|put|add|title|text|boom|sound|flash|shake|effect|freeze|glitch)\b/.test(words) && !readScopes(words, at).scopes.length) return { ask: 'Where? Say the seconds, like “at 8”.', waits: { part: rest.replace(THERE, ' §').trim() }, ways: [{ label: `At ${secs(at)}, where the playhead is`, say: rest.replace(THERE, ` at ${Number(at.toFixed(2))} seconds`).replace(/\s+/g, ' ').trim() }] };
    if (other) return { ask: 'Which one, and what should happen to it? For example “remove the title “Wait for it””.' };
    if (again) return none('Say what to do as well, like “mute 20 to 22”.');
    if (less || (more && words !== 'more')) return none('Say what should change, like “a bit brighter” or “slower”.');
    // “I meant 5 to 8” with nothing before it to mean.
    const part = readScopes(words, at);
    if ((turns || meant || instead) && part.scopes.length && !part.except && TIMES_ONLY.test(part.rest) && !/\b(?:just|only)\b/i.test(rest) && !/\bnot (?:the )?(?:first|last|start|end|beginning)\b/i.test(text)) {
      const spot = part.scopes.map(scopeText).join(' and ');
      return { ask: 'There’s no last change to go by. Do what with that part?', ways: partWays(spot), waits: { act: `§ ${spot}` } };
    }
    return null;
  }
  const { plan, before } = last;
  const i = plan.steps.map((s) => s.does !== 'guard').lastIndexOf(true);
  const step = plan.steps[i];
  if (!step) return null;
  /* “That part”, after a cut, is footage that isn’t in the video any more. */
  if (step.does === 'cut') {
    if (OUT_AGAIN.test(words)) return { state: before, base: start, done: ['Took back the last change'] };
    const within = /^(?:(bring back|put back|restore|keep|leave)|(?:just|only) (?:cut|trim|remove) |(?:cut|trim|remove) (?:just|only) )(?! ?(?:just|only)\b) ?(.+?)( (?:of|from|in) (?:that|this|the) (?:part|bit|piece|section|cut))?$/.exec(plainWords(tidyTimes(rest.toLowerCase())).replace(/ (?:back|in)$/, ''));
    const [part, more] = partOf(step, { was: before, used: [], loudest: null, quiet: [] });
    const asked = within && part && !more ? readScopes(within[2], at) : null;
    const [s] = asked?.scopes ?? [];
    if (within && asked && s && asked.scopes.length === 1 && !asked.except && TIMES_ONLY.test(asked.rest)) {
      const long = part.end - part.start;
      const span = s.k === 'range' ? { start: s.a, end: s.b } : within[3] && s.k === 'first' && s.n < long ? { start: part.start, end: part.start + s.n } : within[3] && s.k === 'last' && s.n < long ? { start: part.end - s.n, end: part.end } : null;
      const spot = span && `${Number(span.start.toFixed(2))} to ${Number(span.end.toFixed(2))}`;
      // “Keep 7 to 8” could be some of what was just cut, or all that is left of the video.
      if (span && !within[3] && /^(?:keep|leave)$/.test(within[1] ?? '') && span.start < part.end && span.end > part.start) return { ask: `Put ${spot} s back, or keep only ${spot} s of the video as it is now?`, ways: [{ label: 'Put it back', say: `bring back ${spot} of that part` }, { label: 'Keep only that', say: `keep only ${spot} seconds` }] };
      if (span && !within[1] && span.start < part.end && span.end > part.start && (span.start < part.start - 0.05 || span.end > part.end + 0.05)) return { ask: 'Instead of the last cut, or as well?', ways: [{ label: 'Instead of it', say: `no, ${spot} instead` }, { label: 'As well', say: `cut ${spot} seconds` }] };
      if (span && span.start >= part.start - 0.05 && span.end <= part.end + 0.05) {
        const left = within[1] ? [{ start: part.start, end: span.start }, { start: span.end, end: part.end }].filter((r) => r.end - r.start > 0.05) : [span];
        if (!left.length) return { state: before, base: start, done: ['Took back the last change'] };
        const now = placed(step, left.map((r) => ({ k: 'range', a: Number(r.start.toFixed(2)), b: Number(r.end.toFixed(2)) })), at, known);
        return { base: before, took: true, plan: { steps: plan.steps.map((x, n) => (n === i ? now.step : x)), clauses: plan.clauses.map((c, n) => (n === i ? now.clause : c)) } };
      }
    }
    if (/\b(?:that|this) (?:part|bit|section|piece)\b/.test(words) && !readScopes(words, at).scopes.length && /\b(?:mut\w+|silen\w+|slow\w*|fast\w*|speed\w*|zoom\w*|grayscale|bright\w*|dark\w*|loud\w*|quiet\w*|freeze|flash|shake|blur)\b/.test(words)) return { ask: 'That part is cut, so it isn’t in the video any more. Say other seconds, or put it back first.', ways: [{ label: 'Put it back', say: 'put that part back' }], waits: { part: rest.replace(THERE, ' §').trim() } };
  }
  const swap = (next: Step, clause: string): Next => ({ base: before, took: true, plan: { steps: plan.steps.map((s, n) => (n === i ? next : s)), clauses: plan.clauses.map((c, n) => (n === i ? clause : c)) } });
  if (other) {
    if (!('which' in step)) return { ask: 'The other what? Say it by its words or its time, like “the title at 20 s”.' };
    const all = (s: QuickEditorState) => [...s.effects.filter((e) => (step.does === 'unzoom' ? /zoom/.test(e.type + (e.fx ?? '')) : e.label && e.type === 'fx'))];
    const spared = all(before).filter((e) => { const now = start.effects.find((x) => x.id === e.id); return now && now.label === e.label && now.start === e.start && now.duration === e.duration; });
    if (spared.length !== 1) return { ask: 'Which one? Say it by its words or its time, like “the title at 20 s”.' };
    return swap({ ...step, which: { at: spared[0].start + 0.1 } } as Step, step.said);
  }
  if (again) {
    const where = readScopes(words.replace(SAME, ' ').replace(/\b(?:too|also|as well|but)\b/g, ' ').replace(/\s+/g, ' ').trim(), at);
    // The same at the end, after the first 3 seconds, is the last 3.
    const [own] = step.over.scopes;
    if (own && (own.k === 'first' || own.k === 'last')) where.scopes = where.scopes.map((s) => (s.k === 'start' ? { k: 'first', n: own.n } : s.k === 'end' ? { k: 'last', n: own.n } : s));
    if (!where.scopes.length || !TIMES_ONLY.test(where.rest)) return { ask: 'The same where? Say the seconds, like “the same from 20 to 22”.', waits: { part: 'the same §' } };
    const moved = placed(step, where.scopes, at, known);
    return { base: start, took: false, plan: { steps: [moved.step], clauses: [moved.clause] } };
  }
  // “Wait, keep the sound on there”
  if (turns && step.does === 'mute' && /\b(?:keep|leave)\b.*\b(?:sound|audio)\b/.test(words)) return { state: before, base: start, done: ['Took back the last change'] };
  /* “Zoom in there”, “make that part black and white too” */
  if (THERE.test(rest) && !readScopes(words, at).scopes.length && !/^(?:not|no)\b/.test(words)) {
    const parts = partOf(step, { was: before, used: [], loudest: null, quiet: [] });
    const now = step.does === 'cut' || step.does === 'keep' || step.over.except ? [] : parts.flatMap((r) => nowAt(before, start, r.start, r.end));
    const point = step.over.scopes.length === 1 && step.over.scopes[0].k === 'at';
    if (now.length === 1 && placeText(step.over.scopes)) {
      const [a, b] = [Number(now[0].start.toFixed(2)), Number(now[0].end.toFixed(2))];
      const typed = rest.replace(THERE, point ? ` at ${a} s` : ` from ${a} s to ${b} s`).replace(/\b(?:too|also|as well)\b/gi, ' ').replace(/\s+/g, ' ').trim();
      return { base: start, took: false, plan: { ...readPlan(typed, at, known), leans: true } };
    }
    if (/\b(?:zoom|put|add|title|text|boom|sound|flash|shake|effect|freeze|glitch|mute|slow|fast|speed|grayscale)\w*\b/.test(words)) return { ask: 'Where? Say the seconds, like “at 8” or “from 5 to 9”.', waits: { part: rest.replace(THERE, ' §').trim() } };
  }
  /* “Another one at 15”, “remove both” */
  const kind = step.does === 'zoom' || step.does === 'unzoom' ? 'zoom' : name0(step) !== null ? 'title' : null;
  if (kind && !quote && !new RegExp(`\\b${kind}`).test(words) && /\b(?:(?:first|second|third|last|another|new) one|(?:one|1) more|both(?: of them)?|all of them)\b/i.test(rest) && /\b(?:remove|delete|drop|lose|add|put|another|more|make|move|one)\b/i.test(rest)) {
    const typed = rest.replace(/\b(?:another|a new) one\b|\bone more\b/i, `a ${kind}`).replace(/\b(first|second|third|last) one\b/i, `$1 ${kind}`).replace(/\b(?:both|all)(?: of them)?\b/i, `all the ${kind}s`);
    const put = readPlan(typed, at, known);
    if (put.steps.length && put.steps.every((s) => s.does !== 'match')) return { base: start, took: false, plan: put };
  }
  // “Cut 2 more”, “another second off the end”
  const trimmed = step.does === 'cut' && step.over.scopes.length === 1 && (step.over.scopes[0].k === 'first' || step.over.scopes[0].k === 'last') ? step.over.scopes[0].k : null;
  const extra = /^(?:(?:cut|trim|take|remove|lose|chop) )?(?:(\d+(?:\.\d+)?)(?: s)? (?:more|extra)(?: s| 1 s)?|(?:another|one more|1 more|an extra)(?: (\d+(?:\.\d+)?))?(?: s| second)?)(?: (?:off|from))*(?: (?:the )?(start|beginning|front|end|ending))?$/.exec(words.replace(/\bseconds?\b/g, 's'));
  if (extra && (trimmed || (step.does === 'cut' && extra[3]))) {
    const side = extra[3] ? (/^end/.test(extra[3]) ? 'last' : 'first') : trimmed;
    const n = Number(extra[1] ?? extra[2] ?? 1);
    // “2 more seconds” could be 2 more gone, or 2 more to watch.
    if (!/^(?:cut|trim|take|remove|lose|chop)\b|\boff\b/.test(words)) return { ask: `${secs(n)} more cut, or ${secs(n)} more of the video?`, ways: [{ label: `Cut ${secs(n)} more`, say: `cut the ${side} ${n} seconds` }, { label: `Put ${secs(n)} back`, say: `put back the ${side} ${n} seconds` }] };
    return { base: start, took: false, plan: readPlan(`cut the ${side} ${n} seconds`, at, known) };
  }
  /* The speed again, after only a part of it changed */
  const pace = /^(?:(?:make |play )?(?:it |that )?)?(?:(?:still |now |even |much |way |a (?:bit|little|lot) |too |bit |it is |thats |that is )*)(faster|slower|fast|slow)(?: (?:still|now|again|than that))?$/.exec(words)?.[1];
  if (pace && step.does === 'speed' && step.over.scopes.length && step.over.scopes[0].k !== 'all') {
    const quick = /\btoo\b/.test(words) ? pace === 'slow' : pace.startsWith('fast');
    if (/\b(?:even|still|again|than that|too)\b/.test(words)) return swap({ ...step, rate: Number(Math.min(4, Math.max(0.25, step.rate * (quick ? 1.25 : 0.75))).toFixed(2)) }, step.said);
    const part = placeText(step.over.scopes);
    if (part) return { ask: 'The same part, or the whole video?', ways: [{ label: 'The same part', say: `even ${quick ? 'faster' : 'slower'}` }, { label: 'The whole video', say: `play the whole video ${quick ? 'faster' : 'slower'}` }] };
  }
  // “Just 6 to 7” after a cut is a change of mind, or all that should be left.
  if (!turns && !meant && !instead && ['cut', 'mute', 'speed', 'mono', 'zoom'].includes(step.does)) {
    const part = readScopes(words.replace(/\b(?:of it|of that)$/, '').trim(), at);
    const spot = part.scopes.length && !part.except && /\b(?:only|just)\b/i.test(rest) && TIMES_ONLY.test(part.rest) ? placeText(part.scopes) : null;
    if (spot) return { ask: `Only ${spot.replace(/^from /, '')}: what should happen there?`, ways: [{ label: 'The last change, only there', say: `no, ${spot} instead` }, { label: 'Keep only that part', say: `keep only ${spot}` }] };
  }
  // “Make it end at 11 instead” moves one end of the last part.
  const end = instead || turns ? /^(?:(?:make|have) (?:it|that) )?(start|begin|end|stop|finish)s?(?: (?:it|that))? (?:at |on )?(\d+(?:\.\d+)?)(?: s)?$/.exec(words) : null;
  if (end && step.over.scopes.length === 1 && step.over.scopes[0].k === 'range') {
    const { a, b } = step.over.scopes[0];
    const n = Number(end[2]);
    const moved = elsewhere(step, [/start|begin/.test(end[1]) ? { k: 'range', a: n, b } : { k: 'range', a, b: n }], at);
    return swap(moved.step, moved.clause);
  }
  // “Undo the last cut” goes back one step only when that step was a cut.
  const named = /^(?:undo|revert|cancel|take back) (?:the |my |that |this |last )*(cut|trim|mute|speed|zoom|title|text)$/.exec(words)?.[1];
  if (named && plan.steps.length === 1 && ({ cut: 'cut keep', trim: 'cut keep', mute: 'mute', speed: 'speed', zoom: 'zoom', title: 'title', text: 'title' }[named] ?? '').split(' ').includes(step.does)) return { state: before, base: start, done: ['Took back the last change'] };
  // “Undo the brightness”: back, if that was the last change. Never the word on its own, which would do more of it.
  const undid = /^(?:undo|revert|reverse|cancel|take back) (?:the |my |that |this |last )*(brightness|darkness|contrast|warmth|vignette|grain|volume|shape|crop|frame|framing|fade|flash|shake|glitch|effect|filter|look|color)$/.exec(words)?.[1];
  if (undid) {
    const about = /bright|dark/.test(undid) ? /exposure/ : /warm|filter|look|color/.test(undid) ? /look|temperature|saturation|mono/ : /crop|frame|framing|shape/.test(undid) ? /shape|frame/ : undid === 'volume' ? /volume|loudness/ : undid === 'effect' ? /./ : new RegExp(undid);
    if (editFacts(before, start).some((f) => 'what' in f && about.test(f.what))) return { state: before, base: start, done: ['Took back the last change'] };
    if (!/filter|look|color/.test(undid)) return { ask: `The last change wasn’t the ${undid}. Undo takes changes back one at a time, newest first.` };
  }
  /* “It” is the title that was just put there */
  const name = name0(step) || undefined;
  if (/^(?:delete|remove|drop|lose|erase|clear|hide|get rid of|take) (?:it|that|this)(?: (?:off|out|away|again))?$/.test(words)) {
    if (name) return { base: start, took: false, plan: { steps: [{ said: text, over: { scopes: [], except: false, lasting: null }, does: 'untitle', which: { words: name } }], clauses: [text] } };
    if (step.does === 'zoom' || step.does === 'mono') return { state: before, base: start, done: ['Took back the last change'] };
  }
  if (name && !quote && /^(?:move|shift|delay|bring|extend|shorten|hold|keep|show|make|put|have|place|only)\b.*\b(?:it|that|this)\b/.test(words)) {
    const put = readPlan(rest.replace(/\b(?:it|that|this)\b/i, 'the title').replace(/\b(?:but|and)\b/gi, ' '), at, known);
    const [one] = put.steps;
    if (put.steps.length === 1 && (one.does === 'moveTitle' || one.does === 'holdTitle' || one.does === 'placeTitle' || one.does === 'showTitle')) return { base: start, took: false, plan: { steps: [{ ...one, which: { words: name } }], clauses: put.clauses } };
  }
  const spot = /^(?:but )?(?:at|to|in|on) (?:the )?(top|bottom|middle|center)(?: of the (?:screen|picture|video))?$/.exec(words)?.[1];
  const [turn, way] = /^(?:move|put|bring|shift|make|have) (?:it|that|this) (?:a (?:bit|little) )?(?:further )?(up|down|higher|lower)$/.exec(words) ?? [];
  if (name && turn) {
    const here = start.effects.find((e) => e.label === name)?.fx;
    const up = way === 'up' || way === 'higher';
    return { base: start, took: false, plan: { steps: [{ said: text, over: { scopes: [], except: false, lasting: null }, does: 'placeTitle', which: { words: name }, place: up ? (here === 'lower_third' ? 'middle' : 'top') : here === 'chapter' ? 'middle' : 'bottom' }], clauses: [text] } };
  }
  // “One second earlier”
  if (name && /^(?:(?:\d+(?:\.\d+)? s|a (?:bit|little)|(?:one|1) second|half a second|0\.5 s) )(?:earlier|later|sooner)$/.test(words)) { const put = readPlan(`move the title ${words}`, at, known); if (put.steps[0]?.does === 'moveTitle') return { base: start, took: false, plan: { steps: [{ ...put.steps[0], which: { words: name } }], clauses: put.clauses } }; }
  if (name && new RegExp(`^(?:make |turn |have )?(?:it |that )?(?:a (?:bit|little) |much |way )?(?:in )?(?:bigger|smaller|larger|huge|tiny|bold|${PAINTS})$`).test(words)) return { ask: `It can’t change the ${/bigger|smaller|larger|huge|tiny/.test(words) ? 'size' : /bold/.test(words) ? 'letters' : 'color'} of a title yet. It can change the words, the place and when it shows.` };
  if (name && spot) return { base: start, took: false, plan: { steps: [{ said: text, over: { scopes: [], except: false, lasting: null }, does: 'placeTitle', which: { words: name }, place: spot === 'center' ? 'middle' : (spot as 'top' | 'middle' | 'bottom') }], clauses: [text] } };
  // “Change the word to STOP”, “make it say STOP”
  const reworded = name && !quote ? /^(?:(?:change|swap|replace) the (?:words?|text|title|wording) (?:to|for|with)|(?:make|have) (?:it|that|the title|the text) (?:say|read)|(?:it|that) should (?:say|read))\s+(\S.*)$/i.exec(rest)?.[1] : undefined;
  if (name && reworded) return { base: start, took: false, plan: { steps: [{ said: text, over: { scopes: [], except: false, lasting: null }, does: 'retitle', which: { words: name }, words: reworded }], clauses: [text] } };
  const [length0, much, length] = /^(?:(?:make |keep )?(?:it|that) )?(?:a (?:bit|little) |much |even |(\d+(?:\.\d+)?) s |a second )?(longer|shorter)$/.exec(words) ?? [];
  if (length0 && name) return { base: start, took: false, plan: { steps: [{ said: text, over: { scopes: [], except: false, lasting: null }, does: 'holdTitle', which: { words: name }, by: (length === 'longer' ? 1 : -1) * Number(much ?? 1) }], clauses: [text] } };
  if (length0 && ['mute', 'mono', 'zoom'].includes(step.does) && step.over.scopes.length) return { ask: 'How long should it last? Say it like “make that 4 seconds”.', waits: { n: 'make that § seconds' } };
  if (less || more) {
    const k = less ? 0.5 : /\blot|much\b/.test(words) ? 2 : 1.5;
    if (step.does === 'speed') return swap({ ...step, rate: Number((1 + (step.rate - 1) * k).toFixed(2)) }, step.said);
    const next = stretched(before, start, k);
    if (next) return { state: next, base: before, done: [less ? 'Made that change half as strong' : 'Took that change further'] };
    return step.does === 'cut' || step.does === 'keep' ? { ask: 'How many seconds, and from where? For example “cut the first 5 seconds”.', waits: { n: 'cut § seconds', part: 'cut §' } } : { ask: 'How much? Say it with a number, or what should change.' };
  }
  if (/^(?:bring|put|give) (?:it|that|them|that part|that bit) back(?: in)?$/.test(words)) return { state: before, base: start, done: ['Took back the last change'] };
  if (/^(?:keep|leave) (?:it|that|them)(?: (?:after all|in|there))?$|^dont do that$|^dont$/.test(words) && (turns || /after all/.test(words))) return { state: before, base: start, done: ['Took back the last change'] };
  // “Not 5 to 9, 6 to 9” and “5 to 8, not 5 to 9”
  const [, wrong1, right1, right2, wrong2] = /^(?:not (.+?)(?:,| but) (?:but )?(.+)|(.+?),? (?:and )?not (.+))$/.exec(plainWords(tidyTimes(text.toLowerCase().replace(/[.!]+\s*$/, '')))) ?? [];
  const [bad, good] = [wrong1 ?? wrong2, right1 ?? right2].map((t) => (t ? readScopes(t, at) : null));
  if (bad && good && good.scopes.length && !good.except && TIMES_ONLY.test(good.rest) && TIMES_ONLY.test(bad.rest) && bad.scopes.map(scopeText).join() === step.over.scopes.map(scopeText).join()) { const moved = placed(step, good.scopes, at, known); return swap(moved.step, moved.clause); }
  // “Till the end”, “up to 12”
  const reach = /^(?:up )?(?:to|till|until) (?:the end|(\d+(?:\.\d+)?)(?: s)?)$/.exec(words);
  if (reach && step.over.scopes.length === 1 && step.over.scopes[0].k === 'range' && Number(reach[1] ?? Infinity) > step.over.scopes[0].a) {
    const { a } = step.over.scopes[0];
    return { ask: 'Should the last change reach further?', ways: [{ label: `Yes, ${secs(a)} to ${reach[1] ? secs(Number(reach[1])) : 'the end'}`, say: `no, ${a} to ${reach[1] ?? 'the end'} instead` }] };
  }
  // “And also 20 to 22” is the last change, once more. Bare times on their own could be anything.
  const place = readScopes(words, at);
  if (!turns && !meant && !instead && place.scopes.length && !place.except && place.scopes.every((s) => ['range', 'at', 'first', 'last', 'from', 'until', 'middle'].includes(s.k)) && TIMES_ONLY.test(place.rest.replace(/\b(?:also|too|again|as well)\b/g, ' ')) && !/\b(?:just|only)\b/i.test(rest) && step.over.scopes.length) {
    const moved = placed(step, place.scopes, at, known);
    if (/\band\b/i.test(lead) || /\b(?:also|too|again|as well)\b/.test(words)) return step.does === 'ask' ? null : { base: start, took: false, plan: { steps: [moved.step], clauses: [moved.clause] } };
    const spot = place.scopes.map(scopeText).join(' and ');
    return { ask: 'Do what there?', ways: [{ label: 'The same as last time', say: moved.clause }, { label: 'Cut it out', say: `cut ${spot}` }, { label: 'Keep only that', say: `keep only ${spot}` }], waits: { act: `§ ${spot}` } };
  }
  if (!turns && !meant && !instead) return null;
  if (quote && step.does === 'title' && /^(?:change|make|it|that|to|say|should|read|the|title|text|call|put|write|is|be|\s)*$/.test(words)) return swap({ ...step, words: quote }, step.said.replace(/“[^”]*”/, `“${quote}”`));
  if (quote) return null;
  const where = readScopes(words, at);
  const rate = rateOf(where.rest);
  if (step.does === 'speed' && rate && !where.scopes.length && /^(?:make|it|that|this|to|at|go|play|do|speed|normal|half|double|triple|twice|as|fast|the|slow|slower|faster|a|bit|much|lot|x|\d+(?:\.\d+)?x?%?|\s)*$/.test(where.rest)) {
    if (!rate.now) return swap({ ...step, rate: rate.rate, now: false, much: undefined } as Step, step.said);
    if (turns) { const ways = (rate.rate < 1 ? [0.75, 0.5] : [1.5, 2]).map((r) => ({ label: `${r}x speed`, say: `play it at ${r}x speed` })); return { ask: rate.rate < 1 ? 'How much slower? Say a speed, like “1.5x” or “half speed”.' : 'How much faster? Say a speed, like “2x”.', ways }; }
  }
  if (where.scopes.length && TIMES_ONLY.test(where.rest)) { if (step.does === 'ask' || step.does === 'back') return null; if ('which' in step) { const spot = where.scopes.map(scopeText).join(' and '); return { ask: 'Do what with that part?', ways: partWays(spot), waits: { act: `§ ${spot}` } }; } const moved = placed(step, where.scopes, at, known); return swap(moved.step, moved.clause); }
  const long = /^(?:make |it |that |should |be |to |only |just |cut )*(\d+(?:\.\d+)?) s$/.exec(where.rest) ?? (where.lasting !== null && TIMES_ONLY.test(where.rest) ? [where.rest, String(where.lasting)] : null);
  if (long && step.over.scopes.length === 1) {
    const [s] = step.over.scopes;
    const n = Number(long[1]);
    if (s.k === 'first' || s.k === 'last') {
      const said = `cut the ${s.k} ${n} seconds`;
      if (step.does === 'cut' && /\bmake (?:it|that)\b/.test(where.rest)) return { ask: `${secs(n)} cut from the ${s.k === 'first' ? 'start' : 'end'}, or a video ${secs(n)} long?`, ways: [{ label: `Cut the ${s.k} ${secs(n)}`, say: `no, ${said} instead` }, { label: `Make it ${secs(n)} long`, say: `make it ${n} seconds long` }] };
      const moved = elsewhere(step, [{ k: s.k, n }], at);
      return swap(moved.step, moved.clause);
    }
    if (s.k === 'range' || s.k === 'at') { const moved = elsewhere(step, [{ k: 'range', a: s.a, b: s.a + n }], at); return swap(moved.step, moved.clause); }
  }
  // “No, cut the last 3 seconds instead”
  if ((/\bno+\b|\bnope\b|\bnot that\b|\bother way\b/i.test(lead) || instead) && rest) {
    const next = readPlan(rest, at, known);
    if (next.steps.length === 1 && plan.steps.length === 1 && next.steps[0].does !== 'match' && next.steps[0].does !== 'guard') return { plan: next, base: before, took: true };
  }
  return null;
}

/** “Scratch that, mute 3 to 4” takes the last change back and does the rest. */
const SCRATCH = /^\s*(?:(?:no|ok(?:ay)?|actually|wait|oops|sorry)[,.]?\s+)*(?:scratch|forget|undo|cancel|ignore|revert|take back)\s+(?:that|this|it|the last (?:one|change|thing))(?: (?:one|change|last (?:one|change)))?(?:\s*[,.;:!-]+\s*(?:and |then |just )*|\s+(?:and then|and|then)\s+)(?=\S)/i;
/** “No, go back”, “I liked it before”, “leave it how it was” */
const BACK = /^\s*(?:(?:no|nah|actually|hmm+|wait|oops|ok(?:ay)?)[\s,.]+)*(?:go back|(?:i )?(?:liked|preferred) (?:it|that) (?:better |more )?before|it was better before|(?:leave|put|have|keep) (?:it|that) (?:back )?(?:how|the way|like) it was|that(?:’|')?s (?:wrong|not (?:right|it|what i (?:meant|wanted|asked for)))|not what i (?:meant|wanted|asked for))[\s.!]*$/i;
/** “Not so bright” on its own is a bit less bright. */
const LESS: Record<string, string> = { bright: 'a bit darker', light: 'a bit darker', dark: 'a bit brighter', loud: 'a bit quieter', quiet: 'louder', fast: 'a bit slower', slow: 'a bit faster', warm: 'a bit colder', cold: 'a bit warmer' };

/** “Cut 5 to 8, no wait, 6 to 9” and “mute the start, I mean the last 4 seconds” in one breath. */
function selfCorrected(text: string, at: number, known: ReadonlySet<string>): Plan | null {
  const turn = /^(.*?\S)[\s.,;…-]+(?:(?:oh |oops,? )?(?:actually,? no|no,? actually|no,? wait|wait,? no|(?:sorry|oops|no),? (?:i )?mean(?:t)?|i mean(?:t)?|or rather|make that|sorry))[,.…]*\s+(\S.*)$/i.exec(text);
  if (!turn) {
    // “Slower. No, faster”
    const [, first, second] = /^(.*?\S)[\s.,;…-]+no+[,.…]*\s+(\S.*)$/i.exec(text) ?? [];
    const [a, b] = first ? [readPlan(first, at, known), readPlan(second, at, known)] : [];
    return a?.steps.length === 1 && b?.steps.length === 1 && a.steps[0].does === b.steps[0].does && !['match', 'guard', 'ask'].includes(b.steps[0].does) ? b : null;
  }
  const was = readPlan(turn[1], at, known);
  const own = readScopes(plainWords(tidyTimes(turn[2].toLowerCase())).replace(/ instead$/, ''), at);
  const i = was.steps.length - 1;
  const step = was.steps[i];
  if (!step || !own.scopes.length || !TIMES_ONLY.test(own.rest)) return null;
  const moved = elsewhere(step, own.scopes, at);
  const next = step.does === 'match' || step.does === 'ask' ? readPlan(moved.clause, at, known) : { steps: [moved.step], clauses: [moved.clause] };
  return { steps: [...was.steps.slice(0, i), ...next.steps], clauses: [...was.clauses.slice(0, i), ...next.clauses] };
}

/* ---------- A whole request ---------- */

const YES = /^\s*(?:yes+|yeah|yep|yup|yess+|ye|sí|si|ja|oui|sim|sure|ok(?:ay)?|do it|do that|go ahead|go for it|please do|that one|correct|right)(?:[\s,]+(?:please|do it|do that|go ahead|thanks?|that(?:’|')?s (?:it|right)))*[\s.!]*$/i;
const NO = /^\s*(?:no+|nope|nah|no thanks?|cancel|neither|leave it|forget it|don(?:’|')?t|never ?mind(?: (?:that|it|then))?|nvm|nothing|none(?: of (?:them|those|these))?|no,? never ?mind|actually,? no|no,? actually|leave it (?:as it is|alone|be|like that)|no,? leave it|not now|don(?:’|')?t do (?:it|that|anything)|nein|non|não|nao|egal|nada)[\s.!]*$/i;
/** Asks about what was done, or what there is. */
const ABOUT_IT = /^\s*(?:(?:so|and|but|hey|wait|um)[,\s]+)*(?:why (?:did|do|was|were|have|has|are you|am i)\b|did(?:n['’]?t)? |have (?:you|i) |has (?:it|the) |was |were |when did |who |how (?:long|many) (?:is|are|was|did)\b|what (?:did|was|happened|is) |(?:can|could|do) you (?:see|hear|tell|know|understand|find|remember)\b|(?:is|are) (?:it|this|that|there|they|the \w+) (?!possible|ok|okay|fine|alright))/i;
const ORDER = [/^(?:first|1st|1|a)(?: one)?$/, /^(?:second|2nd|2|b)(?: one)?$/, /^(?:third|3rd|3|c)(?: one)?$/, /^(?:fourth|4th|4|d)(?: one)?$/];

const ASKS = /\?|^Say (?:which|what|when|the)\b/;
/** What people put round an answer: “um, maybe 2 or so”. */
const ROUND = [/^(?:(?:no|nah|actually|sorry|wait|oh|um+|uh+|er+|hmm+|well|about|around|roughly|maybe|perhaps|just|only|say|like|so|or|and|by|for|let(?:’|')?s say|i(?:’|')?d say|i think|i guess|i mean|the one)\b[\s,.]*)+(?=\S)/i, /(?:[\s,]+(?:pls|plz|please|i think|i guess|or so|or something|thanks?|thank you|maybe|then))+$/i];
const SIDES: [RegExp, string][] = [
  [/^(?:the |its )?(?:very )?(?:start|starting|beginning|begining|begin|front|intro|opening)$/, 'start'], [/^(?:the |its )?(?:very )?(?:end|ending|back|finish|outro)$/, 'end'],
  [/^(?:the )?(?:middle|center)$/, 'middle'], [/^(?:right |just )?(?:here|there|now|where i am|(?:the |my )?playhead|where the playhead is)$/, 'here'],
];
const lengthOf = (t: string): string | null => {
  if (/^(?:a )?(?:couple|pair)(?: of)?(?: sec(?:ond)?s)?$/.test(t)) return '2';
  for (const say of [t, `${t} seconds`, `${t} of seconds`]) { const n = /^(?:a )?(\d+(?:\.\d+)?) s$/.exec(tidyTimes(say).trim())?.[1]; if (n) return n; }
  return null;
};

/** “It”, while a question about a part waits, is that part. */
const POINTS = /\b(?:(?:in )?(?:on|to|at|for|from|of) )?(?:it|that|them|this|these|those)(?: (?:part|bit|one))?\b/g;
const CLUELESS = /^(?:idk|dunno|i (?:don'?t|do not) (?:know|care|mind)|(?:i'?m )?not sure|no (?:idea|clue)|whatever|anything|something|you (?:choose|pick|decide)|surprise me|what|huh)$/;

/** The whole request an answer makes, once it is put where the question left a gap. */
function filled(w: Waits, typed: string, at: number, run: (text: string) => Heard): string | null {
  const t = ROUND.reduce((s, r) => s.replace(r, ''), typed.toLowerCase().replace(/[’`]/g, "'").trim().replace(/[\s.!?…]+$/, ''));
  // “Cut 3 seconds” and “3 seconds off” say again what is being done.
  const short = [w.n, w.part].some((x) => x && /\bcut\b/.test(x)) ? t.replace(/^(?:cut|trim|take|remove|chop|lose|delete)\b(?: off| out| away)? ?/, '').replace(/ (?:off|out|away)$/, '') : t;
  const n = lengthOf(short);
  if (w.n && n && Number(n) > 0) return w.n.replace('§', n);
  if (w.rate) { const rate = /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : rateOf(plainWords(tidyTimes(t)))?.rate; if (rate && rate > 0) return w.rate.replace('§', `${rate}x`); }
  if (w.part) {
    const put = (part: string): string => w.part!.replace('§', part).replace(/\b(after|before) (?:(?:from|at|after|before|everything after|everything before) )+/, '$1 ');
    const side = SIDES.find(([r]) => r.test(short.replace(/^(?:at|from|off|in|on|to) /, '')))?.[1];
    const { long } = w;
    const from = (a: number): string => (long ? `from ${Number(a.toFixed(2))} s to ${Number((a + long).toFixed(2))} s` : `at ${Number(a.toFixed(2))} s`);
    if (side === 'here') return put(from(at));
    if (side) return put(long ? `the ${{ start: 'first', end: 'last', middle: 'middle' }[side as 'start']} ${long} seconds` : `the ${side}`);
    if (n) return put(from(Number(n)));
    const own = readScopes(plainWords(tidyTimes(short.replace(/^(?:from|starting (?:at|from)|since) (\d[\d:.]*)(?: s| secs?| seconds?)?(?: on(?:wards?)?)?$/, 'after $1').replace(/^(\w+) (?=(?:from|off|at) the )/, '$1 seconds '))), at);
    if (own.scopes.length && TIMES_ONLY.test(own.rest)) {
      const [one] = own.scopes;
      return put(own.except ? `everything except ${own.scopes.map(scopeText).join(' and ')}` : one.k === 'at' && own.scopes.length === 1 ? from(one.a) : own.scopes.map(scopeText).join(' and '));
    }
  }
  if (w.act && !/\d/.test(t)) {
    const does = t.replace(POINTS, ' ').replace(/\s+/g, ' ').trim();
    const verb = /^(?:keep|leave)(?: only| just)?$/.test(does) ? 'keep only' : /^(?:cut|trim|remove|delete|lose|drop|get rid of|take|chop|bin|gone|out|off|away)(?: (?:out|off|away))?$/.test(does) ? 'cut' : does;
    const said = run(w.act.replace('§', verb));
    if (said.done.length || said.unsure || said.ways) return w.act.replace('§', verb);
  }
  return null;
}

/** What came of saying something, whoever holds the video. */
export type Heard = Omit<Said, 'state' | 'meant'>;
export type Reply = { text: string; sure: boolean } | { again: Heard } | 'no' | null;
/**
 * Reads what is typed while a question waits. An answer becomes the whole request it stands for, a plain
 * no puts the question away, and null is something new. When it is none of those, it asks again.
 */
export function reply(said: Partial<Heard>, typed: string, at = 0, run?: (text: string) => Heard): Reply {
  const { ways = [], waits } = said;
  if (!ways.length && !said.unsure && !waits) return null;
  const text = (say: string): Reply => ({ text: say, sure: false });
  // “No, the last 3” and “mute 5 to 9 instead” answer too. What they turn away from is the question.
  const clean = typed.replace(LEAD, '').replace(/[\s,]+(?:instead|rather)\b[\s.!]*$/i, '').trim() || typed;
  const english = inEnglish(clean, () => false);
  const t = english && 'text' in english ? english.text : clean;
  if (NO.test(typed) || /^\s*stop[\s.!]*$/i.test(typed)) return 'no';
  if (YES.test(typed) && said.unsure) return { text: said.unsure, sure: true };
  if (YES.test(typed) && ways.length === 1) return text(ways[0].say);
  const bare = (s: string) => s.toLowerCase().replace(/[“”".!?]/g, '').replace(ROUND[1], '').replace(/^(?:um+,? |just )?(?:the|from the|at the) /, '').replace(/\s+/g, ' ').trim();
  const answer = bare(t);
  const w = waits ?? {};
  // A bare number after “How many seconds?” is seconds, not the second button.
  const n = w.n || w.rate ? run && filled({ n: w.n, rate: w.rate }, t, at, run) : null;
  if (n) return text(n);
  // “The last one” is the only answer with “last” in it.
  const like = (part: string) => { const got = ways.filter((x) => ` ${bare(x.label)} `.includes(` ${part} `)); return part && got.length === 1 ? got[0] : undefined; };
  const said1 = ways.filter((x) => x.label.toLowerCase().includes(`“${answer}”`));
  const side = answer.replace(/^(?:start|beginning|front)$/, 'first').replace(/^(?:end|ending)$/, 'last');
  const way = ways.find((x) => bare(x.label) === answer) ?? (said1.length === 1 ? said1[0] : undefined) ?? (/ one$/.test(answer) ? ways[ORDER.findIndex((o) => o.test(answer))] : undefined) ?? like(answer.replace(/ one$/, '')) ?? (w.part && side !== answer ? undefined : like(side)) ?? ways[ORDER.findIndex((o) => o.test(answer))] ?? (/^last(?: one)?$/.test(answer) ? ways[ways.length - 1] : undefined);
  if (way) return text(way.say);
  if (/^(?:both|all|all of them|both of them)$/.test(answer) && ways.length > 1 && !w.n && !w.act && !w.rate) return text([...new Set(ways.flatMap((x) => x.say.split(', ')))].join(', '));
  if (!run) return null;
  const again = (missed: string[], more: Partial<Heard> = {}): Reply => ({ again: { ...said, ...more, done: [], missed } });
  const retry = (): Reply => { const lead = 'Couldn’t tell from that. '; return again([lead + (said.missed ?? []).join(' ').replace(lead, '')]); };
  const slot = filled(w, t, at, run);
  if (slot) return text(slot);
  if (YES.test(typed) || CLUELESS.test(answer.replace(/[’`]/g, "'"))) return retry();
  // “Which title?” answered with the new words: still which one, now with what it should say.
  const says = /^(?:the )?(?:title|text|headline)(?: to| is| says?)? [“"]([^”"]+)[”"][.!]*$/i.exec(clean)?.[1];
  if (says && ways.length > 1 && ways.every((x) => /^(?:change|reword|rewrite|rename|fix|edit|update|correct) the title “[^”]+”$/.test(x.say))) return again([`Which one should say “${says}”?`], { ways: ways.map((x) => ({ label: x.label, say: `${x.say.replace(/^\w+/, 'change')} to “${says}”` })), waits: { part: `change the title § to “${says}”` } });
  const fresh = run(clean);
  const done = fresh.done.length > 0 || Boolean(fresh.act);
  if (w.words) {
    const raw = typed.trim().replace(/^(?:it should say|make it say|say|title|text|the words?)\s+/i, '').replace(/[.]+$/, '');
    // Its words, and when they show, can come in one answer.
    const put = w.words.includes('title §') ? titled(/["“]/.test(raw) ? `title ${raw}` : `title ${raw}`.replace(/^title (?=(?:at|in|on|a|the|to|is|up|down|for|from|\d)\b)/i, 'title: ')) : null;
    const into = (words: string): string => w.words!.replace('title §', words);
    if (put && typeof put !== 'string') return again([put.ask], { ways: put.ways?.map((x) => ({ ...x, say: into(x.say) })), waits: {} });
    const words = put ? into(/["“]/.test(put) ? put.replace(/^title:/, 'title') : `title “${raw}”`) : w.words.replace('§', `“${raw.replace(/[“”"]/g, '')}”`);
    if (!done || /["“]/.test(typed)) return text(words);
    return again([`Is “${typed.trim()}” the words, or something to do?`], { ways: [{ label: 'The words', say: words }, { label: 'Something to do', say: clean }], waits: {} });
  }
  // “Make it brighter”, with a part waiting: “it” was the part, and that changes the whole video.
  if (w.act && fresh.done.length && t.search(POINTS) >= 0 && !/\d|\b(?:vertical|square|wide|portrait|landscape)\b/i.test(t)) return again(['It can’t do that to one part, only to the whole video.'], { ways: [{ label: 'Do it to the whole video', say: clean }] });
  const why = fresh.missed[0] ?? '';
  // “The longer one” names a part, so what it means on its own is beside the point.
  const part = /^(?:the|an?|some|any|that|this|these|those|it|more|less|about|idk)\b/i.test(clean) && !/^It can(?:’|')t/.test(why);
  const known = Boolean(fresh.unsure || fresh.ways || fresh.waits || (why && !part && !LOST.test(why))) && !HELD.test(why);
  if (done || known || ANOTHER.test(clean)) return clean === typed.trim() ? null : text(clean);
  return retry();
}

/** “10 seconds or less” is one length, not two choices. */
const OR_LESS = /(?<=(?:\d ?s|\d(?:secs?|mins?)|\w (?:secs?|seconds?|mins?|minutes?))(?: long)?),? or (?:less|under|shorter|below)\b/gi;

export function request(typed: string, start: QuickEditorState, at: number, reader: Reader, sure: boolean): Said {
  const key = keyOf(start);
  // Every question waits for its answer, whoever asked it.
  const same = (missed: string[], more: Partial<Said> = {}): Said => ({ state: start, done: [], missed, ...(ASKS.test(missed.join(' ')) ? { waits: {} } : {}), ...more });
  if (YES.test(typed)) return { ...same([]), missed: ['There’s no question waiting. Say what to change, like “cut the first 2 seconds”.'] };
  if (NO.test(typed)) return same(['Nothing was changed. To take back the last change, say “undo”.']);

  let text = typed.replace(/^\s*(?:nvm|never ?mind|nah)[,.]?\s+(?=\S)/i, '');
  const told = inEnglish(text.replace(/[«„]\s*([^«»„“”"]*?)\s*[»“”"]/g, '“$1”'), reader.english);
  if (told && 'unknown' in told) return same([`It knows simple requests in ${told.name}, but not the word${told.unknown.length > 1 ? 's' : ''} ${told.unknown.map((w) => `“${w}”`).join(', ')}. Nothing was changed. Try “${told.try}”, or say it in English.`]);
  if (told) text = told.text;
  const named = titled(text, reader.known);
  if (typeof named === 'string') text = named.split(/(“[^”]*”|"[^"]*")/).map((part, i) => (i % 2 ? part : part.replace(OR_LESS, ''))).join('');

  const hold = (question: string | string[], ways: Way[] = [], more: Partial<Said> = {}): Said => same([question].flat(), { ...(ways.length ? { ways } : {}), waits: {}, ...more });
  if (typeof named !== 'string') return hold(named.ask, named.ways, { waits: named.waits ?? {} });
  if (BACK.test(text)) text = 'undo';
  const undone = SCRATCH.test(text) ? memory.get(key) : undefined;
  if (SCRATCH.test(text)) text = text.replace(SCRATCH, '');
  if (undone) {
    const said = request(text, undone.before, at, reader, sure);
    // Nothing is taken back until the rest of it is clear.
    if (!said.done.length || said.state === undone.before) return { ...said, state: start, done: [], missed: ['The last change is still there.', ...said.missed], ...(said.unsure ? { unsure: typed } : {}) };
    return { ...said, done: ['Took back the last change', ...said.done], meant: { text: said.meant?.text ?? text, instead: true } };
  }
  const soft = /^\s*not (?:so|too|that|as|quite so) (\w+)[\s.!]*$/i.exec(text)?.[1].toLowerCase();
  if (soft && LESS[soft]) {
    const last = memory.get(key);
    const about = /bright|light|dark/.test(soft) ? /exposure/ : /loud|quiet/.test(soft) ? /volume/ : /fast|slow/.test(soft) ? /speed/ : /look|temperature|saturation/;
    if (!last || !editFacts(last.before, start).some((f) => about.test('what' in f ? f.what : f.kind))) text = LESS[soft];
  }
  // “Why did you cut 5 to 9” is about what happened, and does nothing.
  if (ABOUT_IT.test(text)) return same(['It can’t answer questions about the edit. To take back the last change, say “undo”. Or say what to change, like “cut 5 to 9”.']);
  const next = follow(text, start, at, reader.known);
  if (next && 'ask' in next) return hold(next.ask, next.ways, { waits: next.waits ?? {} });
  if (next && 'state' in next) { const told2 = memory.get(key); if (told2 && next.base !== start) remember(next.state, { ...told2, before: next.base }); return { state: next.state, done: next.done, missed: [] }; }
  const plan = next?.plan ?? selfCorrected(text, at, reader.known) ?? readPlan(text, at, reader.known);
  const base = next?.base ?? start;
  const guards = plan.steps.filter((s) => s.does === 'guard');

  if (!plan.steps.length && /\p{L}/u.test(text)) return same([/\bthank|\bcheers\b/i.test(text) ? 'You’re welcome. To keep it, press “Save the video”.' : 'Say what to change, like “cut the first 2 seconds”.']);
  if (plan.steps.length && guards.length === plan.steps.length) {
    const cut = cutParts(start);
    const gone = cut.reduce((n, g) => n + g.end - g.start, 0);
    const g = guards[0];
    if (g.does === 'guard' && g.part && cut.length) { const back = carryOut({ ...g, does: 'back' } as Step, start, { was: start, used: [], loudest: reader.loudest, quiet: reader.quiet }); if (back.done.length) return { state: back.state, done: back.done, missed: [] }; }
    const length = guards.some((x) => x.does === 'guard' && x.kept.includes('length'));
    return same([length && cut.length ? `OK. Nothing more was cut. ${secs(gone)} is cut already. To get it back, say “bring back everything that was cut”.` : 'OK. Nothing was changed.']);
  }

  const tidy = plan.clauses.join(', ');
  const all = next || told || plan.leans || plan.steps.some((s) => s.does !== 'match');
  let got = run(plan, base, reader, sure, all ? tidy : text, at);
  // Read as typed first, then with its spelling put right.
  if (!all && got.problems.length && tidy !== text) { const again = run(plan, base, reader, sure, tidy, at); if (!again.problems.length && again.done.length) got = again; }
  const facts = editFacts(base, got.state);
  const act = got.act;
  if (got.ask) return hold(got.ask.ask, got.ask.ways, { waits: got.ask.waits ?? {} });
  /** The parts it would change, for the timeline. Times after something is taken back are for another video. */
  const spots = (after: QuickEditorState): Partial<Said> => {
    const total = totalOutputDuration(start);
    const marks = base === start ? editFacts(start, after).flatMap((f) => ('from' in f && f.kind !== 'back' && f.to - f.from > 0.04 && f.to - f.from < total - 0.1 ? [{ start: f.from, end: f.to }] : [])) : [];
    return marks.length ? { marks } : {};
  };
  // “Make it vertical, but keep it wide”
  if (got.done.length > 1 && !facts.length && plan.clauses.length > 1) return hold('Those cancel each other out, so nothing was changed. Which one?', plan.clauses.map((c) => ({ label: c.replace(/^./, (x) => x.toUpperCase()), say: c })));
  const against = got.done.length ? broken(guards, facts, { was: base, used: [], loudest: reader.loudest, quiet: reader.quiet }) : null;
  if (against) return hold(`${against} Nothing has changed yet.`, [{ label: 'Do it anyway', say: plan.clauses.filter((_, i) => plan.steps[i].does !== 'guard').join(', ') }]);
  const offer = (list: string[]): string => `Do you want this: ${list.map(willDo).join(' · ')}?`;
  const doubt = !sure && got.done.length > 0 && !got.doubt && (reader.question.test(typed) || !!got.unclear);
  const problems = [...new Set(got.problems)];
  if (!sure && got.done.length && (problems.length || doubt)) {
    const plainly = problems.filter((p) => !HELD.test(p));
    const maybe = problems.filter((p) => HELD.test(p)).flatMap((p) => /Do you want this: (.*)\?$/.exec(p)?.[1].split(' · ') ?? []);
    const asked = problems.filter((p) => HELD.test(p)).map((p) => p.replace(/ Do you want this: .*$/, ''));
    return hold([...plainly, ...asked, `Nothing has changed yet. ${offer([...got.done, ...maybe])}`], [], { unsure: typed, ...spots(got.doubt ? run(plan, base, reader, true, all ? tidy : text, at).state : got.state), ...(act && act !== 'save' ? { act } : {}) });
  }
  const strange = sure || !got.done.length ? null : odd(plan, facts, { was: base, used: [], loudest: reader.loudest, quiet: reader.quiet });
  if (strange) return hold(`${strange} Nothing has changed yet. ${offer(got.done)}`, [], { unsure: typed, ...spots(got.state) });
  if (!sure && got.doubt && !got.done.length) {
    // A yes runs it once more, and that run knows how long each change lasts.
    const would = run(plan, base, reader, true, all ? tidy : text, at);
    const one = problems.filter((p) => HELD.test(p)).length === 1 && would.done.length > 0;
    const said = problems.map((p) => (one && HELD.test(p) ? `${plan.clauses.length === 1 ? `I’m not sure what you meant by “${typed.trim().replace(/[.?!]+$/, '')}”.` : p.replace(/ Do you want this: .*$/, '')} ${offer(would.done)}` : p));
    return hold(said, [], { unsure: typed, ...spots(would.state), ...(act ? { act } : {}) });
  }
  if (!got.done.length) return same([...problems, ...got.notes], act ? { act } : {});
  if (facts.length) {
    // After a yes to half of it, only that half is what “actually only 1 second” goes on from.
    const can = plan.steps.map((s, i) => !problems.length || s.does !== 'match' || editFacts(base, reader.closest(plan.clauses[i], base, true).state).length > 0);
    remember(got.state, { before: base, plan: can.every((x) => x) ? plan : { ...plan, steps: plan.steps.filter((_, i) => can[i]), clauses: plan.clauses.filter((_, i) => can[i]) }, at });
  }
  const took = Boolean(next && 'took' in next && next.took);
  return { state: got.state, done: took ? ['Took back the last change', ...got.done] : got.done, missed: [...problems, ...got.notes], ...(next ? { meant: { text: tidy, instead: took } } : {}), ...(act ? { act } : {}) };
}
