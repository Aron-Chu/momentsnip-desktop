/**
 * Times and stretches of a video, in the ways people write them. `tidyTimes` puts every writing of a
 * time into one form, “12.5 s”, and `readScopes` says which part of the video a request is for.
 * Nothing here changes an edit.
 */

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SMALL = UNITS.slice(1).join('|');
const UNIT = String.raw`(?:seconds?|secs?|s)\b(?!')`;
const num = (word: string): number => { const i = UNITS.indexOf(word); return i >= 0 ? i : (TENS.indexOf(word) + 2) * 10; };

/** Every time in it as “12.5 s”, every number as digits, every share as “40%”. The text is lower case, with no quoted words in it. */
export function tidyTimes(text: string): string {
  return ` ${text} `
    .replace(new RegExp(`\\b(?:lst|lsat|alst) (?=\\d|(?:${SMALL})\\b)`, 'g'), 'last ').replace(new RegExp(`\\b(?:frst|fisrt|firts|fist) (?=\\d|(?:${SMALL})\\b)`, 'g'), 'first ')
    .replace(/\b(?:frm|fron|fomr|form) (?=\d)/g, 'from ').replace(/(\d(?: ?s(?:ecs?|econds?)?)?) (?:too|til|tll|untill|untl|unto) (?=\d)/g, '$1 to ')
    .replace(/[–—]/g, '-').replace(/\s@\s?(?=\d)/g, ' at ')
    .replace(new RegExp(`\\b(${TENS.join('|')})[ -]?(${UNITS.slice(1, 10).join('|')})\\b`, 'g'), (_, a, b) => String(num(a) + num(b)))
    .replace(new RegExp(`\\b(${[...TENS, ...UNITS.slice(11)].join('|')})\\b`, 'g'), (w) => String(num(w)))
    // Small numbers are words for other things too, like “this one” and “two of them”, so they need a time beside them.
    .replace(new RegExp(`\\b(${SMALL}|\\d+) and a half\\b`, 'g'), (_, n) => String((Number(n) || num(n)) + 0.5))
    .replace(new RegExp(`\\b(${SMALL})(?= (?:and a half|more|extra|full|whole)? ?(?:seconds?|secs?|minutes?|mins?|percent|times)\\b)`, 'g'), (w) => String(num(w)))
    .replace(new RegExp(`\\b(from|to|until|till|between|at|after|before|first|last|seconds?|and|-) (${SMALL})\\b(?! (?:of|more|title|zoom|with|that|which|is|at|in|on|piece|thing|\\w+s\\b(?<!s s)))`, 'g'), (all, w, n) => (n === 'one' && !/^(?:from|second)$/.test(w) ? all : /^(?:and|first|last)$/.test(w) && n === 'one' ? all : `${w} ${num(n)}`))
    .replace(/\b(?:a |one |1 )?second and a half\b/g, '1.5 s').replace(/\b(?:a )?half (?:of )?(?:a |one |1 )?second\b/g, '0.5 s').replace(/\b(?:a )?quarter (?:of )?(?:a |one )?second\b/g, '0.25 s')
    .replace(/\b(?:a )?half (?:of )?(?:a |one )?minute\b/g, '30 s')
    // “2,5 seconds”
    .replace(new RegExp(`(\\d),(\\d{1,2})(?= ?${UNIT})`, 'g'), '$1.$2')
    .replace(/(\d+(?:\.\d+)?) ?(?:ms|milliseconds?|millisecs?)\b/g, (_, n) => `${Number(n) / 1000} s`)
    // “9:16” and “1:1” are shapes.
    .replace(/(?<![\d:.])(?!9:16\b)(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])(?: ?(?:seconds?|secs?|s|mins?|minutes?)\b)?/g, (_, h, m, s) => `${Number((Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s)).toFixed(3))} s`)
    .replace(/\b(\d+(?:\.\d+)?|a|one) ?(?:minutes?|mins?|m)\b(?:(?: and)? ?(\d+(?:\.\d+)?)(?: ?(?:seconds?|secs?|s)\b)?)?/g, (all, m, s) => (m === 'a' && !/\ba min(?:ute)?\b/.test(all) ? all : `${(Number(m) || 1) * 60 + Number(s ?? 0)} s`))
    .replace(/\b(\d+)(?:st|nd|rd|th)(?: (?:seconds?|secs?))?(?= (?:to|until|till|-|and|through) )/g, '$1 s').replace(/\b(\d+)(?:st|nd|rd|th) (?:seconds?|secs?)\b/g, '$1 s')
    .replace(/(?<!\d\s?)\b(?:seconds?|secs?|minute) (?:number )?(\d+(?:\.\d+)?)(?: ?s\b)?/g, '$1 s')
    .replace(new RegExp(`(\\d) ?-? ?${UNIT}`, 'g'), '$1 s')
    .replace(/(\d+(?:\.\d+)?) ?(?:%|percent\b|per cent\b|pct\b)/g, '$1%')
    .replace(/(\d) s (?:mark|point|timestamp)\b/g, '$1 s').replace(/\b(?:a )?(?:few|some|couple(?: of)? more|several) (?:seconds?|secs?)\b/g, 'fewsecs')
    .replace(/(\d)\.\.+(\d)/g, '$1 - $2').replace(/(\d(?: s\b)?) ?- ?(?=\d)/g, '$1 to ')
    // “Make the title last 3 seconds” is how long, not which part.
    .replace(/\b(title|headline|text|heading|it|qq[a-z]) last (?=\d)/g, '$1 lasts ')
    .replace(/\s+/g, ' ').trim();
}

/** Part of a video. Clock times are on the video somebody was looking at when they asked. */
export type Scope =
  | { k: 'range'; a: number; b: number } | { k: 'at'; a: number } | { k: 'from'; a: number } | { k: 'until'; b: number }
  | { k: 'first' | 'last' | 'middle'; n: number } | { k: 'share'; a: number; b: number; name: string }
  | { /** Everything before the last `n`. */ k: 'butLast'; n: number }
  | { /** One of the quiet gaps, counted from the start. -1 is the last. */ k: 'gap'; i: number }
  | { /** “The part after it”, “the 2 s before that”, “the bit in between”: found from the part named just before. */ k: 'after' | 'before' | 'between'; n?: number }
  | { k: 'start' | 'end' | 'all' | 'rest' | 'loud' | 'afterLoud' | 'beforeLoud' };
export type Scopes = {
  scopes: Scope[]; /** Everything but these. */ except: boolean; /** “The first 5 but not the first 1”: a part of a part is left out. */ within?: true; /** “For 3 s”, with nothing to say from where. */ lasting: number | null;
  /** The words with each part taken out, and a § where it was. */ rest: string;
};

const N = String.raw`(\d+(?:\.\d+)?)`;
const T = `${N}(?: s\\b)?(?![\\d.%x:])(?! ?(?:fps|hz|frames?|p|percent|times|degrees)\\b)`;
const S = `${N} s\\b`;
const WHO = String.raw`(?:of |from |in )?(?:the |this |my |it)?(?: ?(?:clip|video|whole clip|whole video|edit|thing))?`;
const HERE = String.raw`(?:right )?(?:here|now|where (?:im|i am)(?: now| at)?|(?:the |this |my )?(?:current )?(?:point|spot|playhead|position))`;
const UPTO = '(?:to|until|till|through|thru|up to|and)';
const SHARES: Record<string, number> = { half: 1 / 2, third: 1 / 3, quarter: 1 / 4, fifth: 1 / 5 };
const NTH: Record<string, number> = { first: 0, opening: 0, front: 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, middle: 1, '1st': 0, '4th': 3 };

type Rule = readonly [RegExp, (m: RegExpExecArray, at: number) => Scope | Scope[] | null];
const IT = '(?:it|that|this|them|those|these)(?: (?:part|bit|one|section|stretch))?';
const STRETCH = '(?:part|bit|section|stretch|stuff|piece|footage)';
const RULES: readonly Rule[] = [
  // “The 5 seconds after that”, “the part after it”, “what comes before”, “everything after”, “the bit in between”
  [new RegExp(`\\b(?:the )?${S} (?:that (?:comes|is) )?(?:just |straight |directly )?(after|before|following) ${IT}(?! \\d)`), (m) => ({ k: m[2] === 'before' ? 'before' : 'after', n: +m[1] })],
  [new RegExp(`\\b(?:the |what is |what'?s |what |any |anything |everything |all )?(?:${STRETCH} |rest )?(?:in |(?:that |which )?(?:is |comes )?in )?between (?:them|those|these|both|the two(?: parts| bits)?)\\b|\\b(?:the |what is |what'?s |what )?(?:${STRETCH} )?(?:that is |thats )?in ?between\\b(?! \\d)`), () => ({ k: 'between' })],
  [new RegExp(`\\b(?:everything|anything|all|whatever|what|the ${STRETCH}|the rest|the video|the clip)(?: (?:of it|thats?|which|is|comes?|goes|happens|was|came|just|straight|directly))* (after|before|following)(?: (?:it|that|this|them|those|these|afterwards)(?: (?:part|bit|one))?)?(?= §| ?$| (?:and|on|too|should|is|must|can|needs?|has|gone|out|off|away)\\b)`), (m) => ({ k: m[1] === 'before' ? 'before' : 'after' })],
  // “A whoosh right before it”
  [new RegExp(`(?<=\\b(?:zoom|flash|shake|glitch|boom|whoosh|ding|bell|clap|freeze|explosion|sound|noise|pop|punch|title|headline|“[^”]*”|qq[a-z])(?: (?:in|out|effect|sound|frame))? )(?:just |right |straight |directly )?(after|before) ${IT}(?= §| ?$| (?:and|then|too)\\b)`), (m) => ({ k: m[1] === 'before' ? 'before' : 'after' })],
  // “3 seconds either side of 17”
  [new RegExp(`\\b(?:the )?${S} (?:on |to )?(?:either|each|both) sides? of (?:the )?${T}`), (m) => ({ k: 'range', a: Math.max(0, +m[2] - +m[1]), b: +m[2] + +m[1] })],
  [new RegExp(`\\b(?:the )?${S} before and after (?:the )?${T}`), (m) => ({ k: 'range', a: Math.max(0, +m[2] - +m[1]), b: +m[2] + +m[1] })],
  // “2 seconds around 7” is 2 seconds in all.
  [new RegExp(`\\b(?:the )?${S} around (?:the )?${T}`), (m) => ({ k: 'range', a: Math.max(0, +m[2] - +m[1] / 2), b: +m[2] + +m[1] / 2 })],
  [/\b(?:just |only )?(?:the )?(first|1st|second|2nd|third|3rd|fourth|4th|last|final) (?:(?:quiet|silent|dead) (?:part|bit|gap|spot)|dead air|pause|silence|gap)\b/, (m) => ({ k: 'gap', i: /last|final/.test(m[1]) ? -1 : NTH[m[1]] ?? 0 })],
  // “After the first 10 seconds”, “everything before the last 3”
  [new RegExp(`\\b(?:everything |all |anything )?(?:that (?:comes|is) )?(?:after|past|following|beyond) (?:the )?(?:first|opening|initial) ${T}`), (m) => ({ k: 'from', a: +m[1] })],
  [new RegExp(`\\b(?:everything |all |anything )?(?:that (?:comes|is) )?(?:before|until|till|up to) (?:the )?(?:last|final|closing) ${T}`), (m) => ({ k: 'butLast', n: +m[1] })],
  // “From here to 12”
  [new RegExp(`\\b(?:from )?${HERE} ${UPTO} ${T}`), (m, at) => ({ k: 'range', a: at, b: +m[1] })],
  [new RegExp(`\\bfrom ${T} ${UPTO} ${HERE}\\b`), (m, at) => ({ k: 'range', a: +m[1], b: at })],
  [new RegExp(`\\b(?:from )?${HERE} ${UPTO} (?:the )?(?:very )?end\\b|\\b(?:everything |all |anything )?(?:from|after|past|following) ${HERE}(?: on(?:wards?)?)?\\b(?! ?\\d)`), (_, at) => ({ k: 'from', a: at })],
  [new RegExp(`\\b(?:everything |all |anything )?(?:before|until|till|up to|up until) ${HERE}\\b`), (_, at) => ({ k: 'until', b: at })],
  [new RegExp(`\\b(?:the )?next ${S}`), (m, at) => ({ k: 'range', a: at, b: at + +m[1] })],
  [new RegExp(`\\b(?:the )?(?:previous|preceding) ${S}`), (m, at) => ({ k: 'range', a: Math.max(0, at - +m[1]), b: at })],
  // “From 7.5 for 3 s”, “3 s starting at 10”, “the 3 s after 15”
  [new RegExp(`\\b(?:from|at|on|in|around|starting (?:at|from|on)|starts? (?:at|from)|beginning (?:at|from)) (?:about |around )?(?:the )?${T}(?: for| during| lasting| that lasts| and lasts?(?: for)?| with a length of) (?:about |around )?${S}`), (m) => ({ k: 'range', a: +m[1], b: +m[1] + +m[2] })],
  [new RegExp(`\\b(?:the )?${S} (?:starting |beginning )?(?:at|from|after|following|past) (?:the )?${T}(?! ?(?:to|until|till)\\b)`), (m) => ({ k: 'range', a: +m[2], b: +m[2] + +m[1] })],
  [new RegExp(`\\b(?:the )?${S} before (?:the )?${T}`), (m) => ({ k: 'range', a: Math.max(0, +m[2] - +m[1]), b: +m[2] })],
  // “5 to 9”, “between 5 and 9”
  [new RegExp(`\\b(?:(?:everything|all|anything|whatever)(?: that is| thats)? )?(?:(?:starting |going |running |lasting )?(?:from|between|in|on|at|during|for) )?(?:the )?${T} ?${UPTO} (?:the )?${T}`), (m) => ({ k: 'range', a: +m[1], b: +m[2] })],
  [new RegExp(`\\b(?:from )?(?:the )?(?:very )?(?:start|beginning) ${UPTO} (?:the )?${T}`), (m) => ({ k: 'until', b: +m[1] })],
  [new RegExp(`\\b(?:everything |all |anything )?(?:from )?(?:the )?${T} (?:${UPTO} (?:the )?(?:very )?(?:end|finish)\\b|on(?:wards?)?\\b(?! (?:the|it|my|screen)))`), (m) => ({ k: 'from', a: +m[1] })],
  [new RegExp(`\\b(?:(?:during|over|within|throughout) )?(?:the )?(?:(first|opening|initial|starting)|(last|final|closing|ending)) (?:the )?${N}( s\\b|%)?(?![\\d.x:])(?! (?:longer|shorter|more|less)\\b)`), (m) => (m[4] === '%' ? { k: 'share', a: m[1] ? 0 : 1 - +m[3] / 100, b: m[1] ? +m[3] / 100 : 1, name: `the ${m[1] ? 'first' : 'last'} ${m[3]}%` } : { k: m[1] ? 'first' : 'last', n: +m[3] })],
  [new RegExp(`\\b${N}(?: s\\b)? (?:off|from|of|out of|at) (?:of )?(?:the )?(?:very )?(?:(start|beginning|front|intro|opening)|(end|back|ending|outro|finish))\\b`), (m) => ({ k: m[2] ? 'first' : 'last', n: +m[1] })],
  [new RegExp(`\\b(?:the )?(?:very )?(?:(start|beginning|front|intro|opening)|(end|ending|outro|back)) by ${S}`), (m) => ({ k: m[1] ? 'first' : 'last', n: +m[3] })],
  // “Cut the beginning 3 seconds”
  [new RegExp(`(?<!(?:at|to) )\\b(?:the )?(?:(start|beginning|front|intro|opening)|(end|ending|outro)) ${S}(?! (?:later|earlier|sooner|before|after|from|in)\\b)`), (m) => ({ k: m[1] ? 'first' : 'last', n: +m[3] })],
  [new RegExp(`\\b(?:the )?(?:middle|center) ${N}( s\\b|%)?(?![\\d.x:])`), (m) => (m[2] === '%' ? { k: 'share', a: 0.5 - +m[1] / 200, b: 0.5 + +m[1] / 200, name: `the middle ${m[1]}%` } : { k: 'middle', n: +m[1] })],
  [new RegExp(`\\b${S} (?:from|out of|in|off) the middle\\b`), (m) => ({ k: 'middle', n: +m[1] })],
  [new RegExp(`\\b(?:the )?(first|second|2nd|third|3rd|fourth|last|final|middle|front|back|opening) (half|third|quarter|fifth)\\b(?: ${WHO})?`), (m) => {
    const w = SHARES[m[2]];
    const i = /last|final|back/.test(m[1]) ? Math.round(1 / w) - 1 : NTH[m[1]];
    return m[1] === 'middle' && m[2] === 'half' ? { k: 'share', a: 0.25, b: 0.75, name: 'the middle half' } : (i + 1) * w > 1.001 ? null : { k: 'share', a: i * w, b: (i + 1) * w, name: `the ${/final|back/.test(m[1]) ? 'last' : /front|opening/.test(m[1]) ? 'first' : m[1]} ${m[2]}` };
  }],
  [new RegExp(`\\b(?:the )?middle (?:part |bit )?of the (?:clip|video)\\b`), () => ({ k: 'share', a: 1 / 3, b: 2 / 3, name: 'the middle third' })],
  [new RegExp(`\\b(?:everything |all |anything |(?:the )?(?:part|bit|rest|stuff) )?(?:that (?:comes|is|happens) )?(?:after|past|following) (?:the )?${T}`), (m) => ({ k: 'from', a: +m[1] })],
  [new RegExp(`\\b(?:everything |all |anything |(?:the )?(?:part|bit|rest|stuff) )?(?:that (?:comes|is|happens) )?(?:before|until|till|up to|up until) (?:the )?${T}`), (m) => ({ k: 'until', b: +m[1] })],
  [/\b(?:everything |all |anything )?(after|before) (?:the )?(?:loudest|loud|funny|best|main|big)(?: (?:part|bit|moment|noise|sound|scream))?\b/, (m) => ({ k: m[1] === 'after' ? 'afterLoud' : 'beforeLoud' })],
  [new RegExp(`\\b(?:when|once|as soon as|by the time) (?:(?:it|the (?:clip|video|playhead|timer|time|clock)) )?(?:is |gets? |hits? |reaches |says |shows? |comes )*(?:to |at |up )*(?:the )?${T}`), (m) => ({ k: 'at', a: +m[1] })],
  [new RegExp(`\\b(?:at|on|around|near|by) (?:about |around )?(?:the )?${T}(?: in(?:to it)?\\b)?`), (m) => ({ k: 'at', a: +m[1] })],
  [new RegExp(`\\b${S} (?:in(?:to it)?|into (?:the |it)?(?:clip|video)?)(?= |$)(?! (?:the|a|my)\\b)`), (m) => ({ k: 'at', a: +m[1] })],
  [new RegExp(`^ ?(?:in|from) ${S} ?$|\\bin ${S}(?= §| ?$)`), (m) => ({ k: 'at', a: +(m[1] ?? m[2]) })],
  [new RegExp(`\\b(?:at|on|during) (?:the )?${HERE}\\b|\\b(?:right )?here\\b`), (_, at) => ({ k: 'at', a: at })],
  [/\b(?:on |at |during |in )?(?:the )?(?:part|bit|moment|point|scene) (?:where|when) (?:i|he|she|they|we|someone|somebody|everyone|it) (?:am |is |are |was |were |starts? |gets? )*(?:scream|yell|shout|laugh|loud)\w*\b/, () => ({ k: 'loud' })],
  [/\b(?:right |just )?(?:when|where|as|while) (?:i|he|she|they|we|someone|somebody|everyone|it) (?:am |is |are |was |were )?(?:scream|yell|shout|laugh|gets? loud)\w*\b/, () => ({ k: 'loud' })],
  [/\b(?:until|till|up to) (?:the |i |he |she |they )(?:loudest|scream|yell|shout|laugh)\w*(?: (?:part|bit|moment))?\b/, () => ({ k: 'beforeLoud' })],
  [/\b(?:on |at |during |in )?(?:the|my|his|her|that|their) (?:scream(?:ing)?|yell(?:ing)?|shout(?:ing)?|laugh(?:ter|ing)?|loud (?:bang|bit|noises?))\b(?! (?:part|bit|moment|louder|quieter))/, () => ({ k: 'loud' })],
  [/\b(?:on |at |during |in |for )?(?:the )?(?:loudest|loud|peak|funniest|biggest) (?:part|bit|moment|point|noise|sound)\b/, () => ({ k: 'loud' })],
  [/\b(?:at|in|near|on|for|from|off) (?:the )?(?:very )?(?:start|beginning|intro|opening)\b(?! ?\d)|\bthe (?:very )?(?:start|beginning|intro|opening)\b(?! ?\d)/, () => ({ k: 'start' })],
  [/\b(?:at|in|near|on|for|to|from|off) (?:the )?(?:very )?(?:end|ending|outro|finish)\b|\bthe (?:very )?(?:end|ending|outro)\b/, () => ({ k: 'end' })],
  [/\b(?:the |my |this )?(?:rest|remainder)(?: of (?:the |my |this )?(?:clip|video|it))?\b|\beverything else\b|\b(?:whats|what is|whatever is) left\b|\bwhat remains\b|\bthe other (?:parts?|bits?)\b/, () => ({ k: 'rest' })],
  [/\b(?:on |for |over |in |across |through |during )?(?:the |this |my )?(?:whole|entire|full) (?:clip|video|thing|time|way(?: through)?|length|edit)\b|\b(?:everything|everywhere|all of it|throughout|all the way through|all over|the full length|all the time|the lot)\b/, () => ({ k: 'all' })],
];

/** Joined onto “everything” or “all”, these leave a part out. */
const EXCEPT = /\b(?:(?:the )?(?:whole (?:clip|video|thing)|clip|video)|everything|everywhere|all(?: of (?:it|the (?:clip|video)))?|anything|throughout|it)? ?(?:,? ?(?:except|excluding|apart from|aside from|other than|besides|save for|outside(?: of)?|with the exception of|leaving out)(?: for| from)?)\b/;

/** Takes the parts of the video out of a request’s words. `at` is where the playhead is. */
export function readScopes(words: string, at: number): Scopes {
  let rest = ` ${words.replace(/\b(everything|everywhere|all(?: of it)?|anything|nothing) but(?: for)?\b/g, (_, w) => (w === 'nothing' ? 'only' : `${w} except`))} `;
  const scopes: Scope[] = [];
  let except = false;
  const out = EXCEPT.exec(rest);
  const within = !!out && RULES.some(([re, read]) => { const m = re.exec(` ${rest.slice(0, out.index)} `); const s = m && read(m, at); return !!s && ![s].flat().some((x) => x.k === 'all' || x.k === 'rest'); });
  if (out) { except = true; rest = `${rest.slice(0, out.index)} ${rest.slice(out.index + out[0].length)}`; }
  for (let i = 0; i < 6; i += 1) {
    let found = false;
    for (const [re, read] of RULES) {
      const m = re.exec(rest);
      const scope = m && read(m, at);
      if (!m || !scope) continue;
      scopes.push(...[scope].flat());
      rest = `${rest.slice(0, m.index)} § ${rest.slice(m.index + m[0].length)}`.replace(/§ ?(?:,|and|\+|&)? ?(?=§)/g, '');
      found = true;
      break;
    }
    if (!found) break;
  }
  let lasting: number | null = null;
  const long = new RegExp(`\\b(?:for|during|lasting|(?:that |it )?lasts?(?: for)?|over|and lasts?) (?:about |around |only |just )?(?:the )?${S}(?! (?:shorter|longer|later|earlier))(?: long)?`).exec(rest);
  // “Everything down except the first 5” names everything only to leave some out.
  if (except) scopes.splice(0, scopes.length, ...scopes.filter((s) => s.k !== 'all' || scopes.length === 1));
  if (long) { lasting = +long[1]; rest = `${rest.slice(0, long.index)} ${rest.slice(long.index + long[0].length)}`; }
  // “All of it in black and white from 10” is from 10.
  if (scopes.length > 1 && !except && scopes.some((s) => s.k === 'all')) {
    const left = scopes.filter((s) => s.k !== 'all');
    scopes.splice(0, scopes.length, ...left.map((s): Scope => (s.k === 'at' && left.length === 1 && /\bfrom \d/.test(words) ? { k: 'from', a: s.a } : s)));
  }
  // “The first 4 seconds” of a title at the start is one stretch, and so is “at 5 … for 3 s”.
  const [one] = scopes;
  if (lasting !== null && scopes.length === 1 && !except) {
    if (one.k === 'at') { scopes[0] = { k: 'range', a: one.a, b: one.a + lasting }; lasting = null; }
    else if (one.k === 'start') { scopes[0] = { k: 'first', n: lasting }; lasting = null; }
    else if (one.k === 'end') { scopes[0] = { k: 'last', n: lasting }; lasting = null; }
  }
  return { scopes, except, ...(within ? { within: true as const } : {}), lasting, rest: rest.replace(/\s+/g, ' ').trim() };
}

export const secs = (n: number): string => `${Number(n.toFixed(1))} s`;
/** A stretch the way it was asked for, which reads the same back in. */
export function scopeText(s: Scope): string {
  switch (s.k) {
    case 'range': return `from ${secs(s.a)} to ${secs(s.b)}`;
    case 'at': return `at ${secs(s.a)}`;
    case 'from': return `from ${secs(s.a)} to the end`;
    case 'until': return `before ${secs(s.b)}`;
    case 'first': case 'last': case 'middle': return `the ${s.k} ${secs(s.n)}`;
    case 'butLast': return `before the last ${secs(s.n)}`;
    case 'share': return s.name;
    case 'gap': return `the ${s.i < 0 ? 'last' : ['first', 'second', 'third', 'fourth'][s.i]} pause`;
    case 'loud': return 'on the loudest moment';
    case 'afterLoud': return 'after the loudest moment';
    case 'beforeLoud': return 'before the loudest moment';
    case 'after': case 'before': return s.n ? `the ${secs(s.n)} ${s.k} it` : `everything ${s.k} it`;
    case 'between': return 'the part in between';
    case 'start': return 'at the start';
    case 'end': return 'at the end';
    case 'all': return 'the whole video';
    case 'rest': return 'the rest';
  }
}
