/**
 * A second look at what a request is about to do. The matcher finds the closest thing Tiltup can do;
 * this asks whether that is really what was said: everything named is in the result, and everything in
 * the result was named. When it isn’t, the edit waits for a yes.
 */
import { SOUND_ROWS } from '../features/quickEditor/fx/sounds.js';
import { AT_END, AT_START, LOUD, plainWords, seconds } from './words.js';

/** What a word asks for, and what the answer says when that was done. */
const NAMED: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\b(?:cut(?! to\b)|trim|chop|lop|yank|shave|snip|slice|shorten|shorter)\b/, /^(?:cut|kept|starts|ends|made it .* shorter|mut|volume|removed)|x speed|sped/],
  [/\b(?:silences?|pauses|gaps?|dead ?(?:air|space)|awkward)\b/, /quiet|speed|filled|mut|kept|cut/],
  [/\b(?:zoom\w*|punch(?:es)?|close ?-?up)\b/, /zoom|picture|pull/],
  [/\b(?:slow(?:er|ed)?|speed\w*|sped|fast(?:er)?|\d+(?:\.\d+)?x|slow motion|time ?lapse)\b/, /speed|slow|sped|quiet|shorter/],
  [/\b(?:freeze|frozen|hold)\b/, /freeze/],
  [/\b(?:volume|louder|quieter)\b/, /volume|sound|turned it|loud|voice|mut/],
  [/\b(?:mute\w*|unmute)\b/, /mut|sound/],
  [/\bsquare\b/, /square/], [/\b(?:widescreen|landscape|horizontal)\b/, /wide/],
  [/\b(?:fill\w*|black bars|full ?screen)\b/, /fill|bars|picture/],
  [/\b(?:whole picture|blurr?(?:y|ed)? (?:the )?(?:background|sides?|bars?|bits?|borders?|edges?|empty)|empty (?:bits?|parts?|space))\b/, /picture|background|filled/],
  [/\b(?:music|song|soundtrack)\b/, /music|song|volume|sound|voice|turned|mut|beat/],
  [/\b(?:titles?|headline|heading|header)\b/, /title|put “/],
  [/\bcaptions\b/, /caption|words|changed|picture/],
  [/\b(?:bright\w*|lighten|lighter)\b/, /bright|light|dark|contrast/],
  [/\b(?:darker|darken|dim|dimmer)\b/, /dark|noir|edges/],
  [/\bwarm\w*\b/, /warm|gold|sun/], [/\b(?:cold\w*|cooler|icy|frosty)\b/, /cold|cool|blue|teal|ice|frost/],
  [/\b(?:saturat\w*|colors?|colorful)\b/, /colou?r|look|black and white|grayscale|vivid/],
  [/\bcontrast\b/, /contrast|look/], [/\bgrain\w*\b/, /grain|film|tape|look/], [/\bvignette\b/, /edges|vignette|look/],
  [/\bgrayscale\b/, /black and white/],
  [/\b(?:shak\w*|wobbl\w*|earthquake|quake)\b/, /quake|shak|jolt|wobbl|handheld|hit|boom|impact/],
  [/\b(?:flash\w*|strobe)\b/, /white out|flash|strobe/], [/\bglitch\w*\b/, /glitch|signal|tear|static|rgb/],
  [/\bfad(?:e|es|ing)\b/, /fade|took/], [/\btransitions?\b/, /every cut|transition/],
  [/\bconfetti\b/, /confetti/], [/\bbooms?\b/, /boom|hit|impact/], [/\bwhoosh\w*\b/, /whoosh|swoosh/],
  [/\becho\w*\b/, /echo/], [/\b(?:deep|deeper)\b/, /deep/],
];

/** What the answer says was done, and the words that could have asked for it. */
const DONE: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^(?:cut|starts|ends|made it .* shorter|kept (?:the (?:first|last)|\d))/, /\b(?:cut|trim|chop|lop|yank|shave|snip|slice|crop|clip|shorten|shorter|tight\w*|condense|compress|length|long|under|limit|max\w*|keep|only|just|leave|use|remove|delete|take|lose|drop|skip|ditch|axe|bin|rid|erase|kill|out|off|down to|half|starts?|begins?|ends?|stops?|first|last|save|quiet|silen\w*|pauses?|gaps?|dead|boring|awkward|dull|drags?|slow|snappier|faster|useless|unnecessary|filler)\b|^(?:make it |the )?(?:about |first |last |from |between )?[\d:.]+/],
  [/zoom/, /\b(?:zoom\w*|punch\w*|close\w*|bigger|tighter)\b/],
  [/\bspeed\b|slow motion|sped|slowed/, /\b(?:slow\w*|speed\w*|sped|fast\w*|quick\w*|half|double|twice|triple|\d+(?:\.\d+)?x|x\d|motion|normal|ramp)\b/],
  [/^muted/, /\b(?:mut\w*|silen\w*|sounds?|audio|volume|quiet|noise|voice|hear|loud)\b/],
  [/^(?:volume|turned it|turned the sound)/, /\b(?:volume|loud\w*|quiet\w*|sounds?|audio|hear|down|up|mute\w*|unmute)\b/],
  [/^filled/, /\b(?:fill\w*|crop\w*|bars?|full ?screen|gaps?|borders?|blur\w*|sides|zoom|bigger|edges?|space|game\w*|whole screen)\b/],
];

const LESS = /\b(?:less|lower|reduce|decrease|drop|down|turn down|tone down|weaker|not (?:so|as|too)|too (?!dark|dim|quiet|dull|gray|flat|low|small|little|pale|faded|cold)\w+)\b/;
const MORE = /\b(?:more|raise|increase|boost|up|stronger|too (?:dark|dim|quiet|low|small))\b/;
const UP = /brighter|vivid|stronger|more contrast|closer|made .* bigger|clean pop/;
const DOWN = /darker|softer|less contrast|smaller|turned it down/;
/** “Make it good” leaves it to Tiltup, so any of the things that make it good will do. */
const TRUST = /\b(?:make|get|edit|fix|improve|do|enhance|polish|optimi[sz]e|spice|surprise|needs?|more|give|want|too|so)\b.*\b(?:better|best|good|great|nice\w*|viral|ready|exciting|hype\w*|pop|fun\w*|cool\w*|epic|pro\w*|boring|energy|engaging|magic|dynamic|perfect|insane|crazy|awesome|sick|fire|catchy|intense|dramatic|amazing|attention|something|thing|it|this)\b|^(?:boring|surprise me|auto\w*|whatever|it is boring)/;

const numbers = (words: string): number[] => [...words.matchAll(/(?<![\w.:])(\d+(?::[0-5]\d)?(?:\.\d+)?)(?!\.?\d)(?![\w.:]*(?:%|x\b|:\d))(?! ?(?:%|x\b|percent|p\b|fps|frames?|each))/g)].map((m) => seconds(m[1]));

/** Whether what was done is what the words asked for. `at` is where the playhead is, `timed` whether another part of the request gave a time. */
export function agrees(part: string, done: readonly string[], at: number, timed: boolean): boolean {
  const words = plainWords(part);
  // “We play in black and white stripes” and “looks like a cartoon” tell it something. They don’t ask for that.
  if (/^(?:we|i|he|she|they) (?:play\w*|shot|filmed|recorded|made|wore|wear|took|bought|sell|sold|live\w*|won|did|had|sing|sang|danc\w*|work\w*|(?:was|were) (?!hoping|thinking|wondering))/.test(words)) return false;
  if (/^(?:(?:it|this|that) )?(?:is )?(?:looks|sounds|feels) like (?:an? |the |my |some )/.test(words)) return false;
  // “I don’t want it silent”
  const refused = /\b(?:no|not|dont)(?: make| have)? (?:it|this|that) (?:to be |all |completely |totally )?(\w+)/.exec(words)?.[1];
  if (refused && done.some((d) => (/^(?:silent|muted?)$/.test(refused) && /^Muted/.test(d)) || NAMED.some(([asked, got]) => asked.test(refused) && got.test(d.toLowerCase())))) return false;
  const typed = part.toLowerCase().replace(/"[^"]*"|“[^”]*”/g, ' ');
  const plain = done.map((d) => d.replace(/“[^”]*”/g, '“”').toLowerCase());
  const all = plain.join(' · ');
  const removes = plain.every((d) => /^(?:removed|turned the captions off|turned the sound|put back|took|original|back to|changed|\d+ frames)/.test(d));
  const trusted = TRUST.test(words) && plain.length > 1;
  const said = numbers(words.replace(/\b(?:first|last) 1 s\b/, ' '));
  const did = [...all.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  // “The last 3 seconds” of a 12 second video is 9 s to 12 s.
  const near = (n: number) => did.some((m) => Math.abs(m - n) < 0.06 || did.some((k) => Math.abs(m - k - n) < 0.06));
  if (!said.every(near) && !/^(?:volume|made it (?:square|wide|tall)|changed)/.test(all)) return false;
  // “I want 4 to 12 gone” and “4 to 12 is too loud” don’t ask to keep it.
  if (plain.some((d) => /^kept [\d.]+ s to /.test(d)) && /\b(?:gone|out|away|is|are|too|was|sounds?|looks?|feels?)\b/.test(words)) return false;
  if (removes || trusted) return true;
  if (!NAMED.every(([asked, got]) => !asked.test(words.replace(LOUD, ' ')) || got.test(all))) return false;
  if (!DONE.every(([got, asked]) => !plain.some((d) => got.test(d)) || asked.test(words) || asked.test(typed))) return false;
  if (LESS.test(words) && UP.test(all) || MORE.test(words) && !LESS.test(words) && DOWN.test(all)) return false;
  const here = `at ${Number(at.toFixed(1))} s`;
  const pointed = /\b(?:here|now|this (?:bit|part|moment|spot))\b/.test(words);
  const moment = / at [\d.]+ s$| on the loudest moment$| at the (?:start|end)$/;
  if (pointed && plain.some((d) => / on the loudest moment$/.test(d))) return false;
  if (!pointed && timed && !said.length && plain.some((d) => d.endsWith(here))) return false;
  if (/\b(?:whole|entire|throughout|all the way|the full|constantly|always)\b/.test(words) && plain.some((d) => moment.test(d))) return false;
  if (LOUD.test(words) && plain.some((d) => d.endsWith(here))) return false;
  if ((AT_END.test(words) || AT_START.test(words)) && plain.some((d) => / on the loudest moment$/.test(d) || (!said.length && d.endsWith(here)))) return false;
  // A sound’s name can be any words at all, like “Wrong answer”, so it takes all of them or a word for a sound.
  const sound = SOUND_ROWS.find((row) => plain.some((d) => d.startsWith(`${row[1].toLowerCase()} `)));
  return !sound || /\b(?:sounds?|sfx|effects?|noise|add|put|play|with|hit|booms?|applause|clap\w*|whoosh\w*|ding|beep|horn|scratch|riser)\b/.test(words) || sound[1].toLowerCase().split(' ').every((w) => words.includes(w));
}
