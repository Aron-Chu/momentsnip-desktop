/**
 * Reading a request the way it was typed: what was filler, what was meant, when it should happen.
 * Nothing here changes an edit.
 */

/** Joined by “and”, but one thing. */
const TOGETHER: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bb\s?(?:&|n|and)\s?w\b/gi, 'grayscale'], [/\bbl\w{0,3}k\s*(?:and|&|n|\+)\s*w\w{0,2}h?i?te?\b/gi, 'grayscale'],
  [/\bfade(s)? in and (?:fade )?out\b/gi, 'fade both ways'], [/\bin and out\b/gi, 'both ways'],
  [/\bup and down\b/gi, 'up down'], [/\bteal and (ember|orange)\b/gi, 'teal ember'],
];

const VERBS = 'make|cut|trim|add|put|remove|zoom|turn|give|mute|speed|slow|save|move|crop|delete|take|get|show|hide|use|change|fade|shake|freeze|start|end|keep|flash|glitch|blur|caption|square|black';

/** Puts quotes round words meant for the screen, so nothing in them is read as part of the request. */
export function quoteWords(typed: string): string {
  // “It says duck but I said dude” is one correction.
  const text = typed.replace(/\b(?:tilte|titel|tittle|titl|tital)\b/gi, 'title').replace(/\b(?:it|captions?|subtitles?|subs|they|that) (?:says?|said|wrote|put)(?: the word)? ["“']?([^\s"”']+)["”']? (?:but|and|when) (?:i|he|she|they|we|it)(?: actually| really)? (?:said|says|meant|should (?:be|say)|is)(?: supposed to be)? ["“']?([^\s"”'.,]+)["”']?.*$/i, 'change the word $1 to $2')
    // “My grandson says it needs a title” asks for one.
    .replace(/^\s*(?:(?:my|the|our) [a-z]+(?: [a-z]+)?|i|he|she|they|we|everyone|someone) (?:says?|said|thinks?|feels?|reckons?)(?: like| that)? (?:it|this|the (?:video|clip)) (?:(?:really|just|still|also) )*(?:needs|should have|could use) (?=(?:an?|some) (?!cut|trim|crop|bit|little))/i, 'add ')
    // “It needs a title. Please call it My First Victory.”
    .replace(/\b(title|headline|header)\s*[.,;]\s+(?:(?:and|please|just|then|so) )*(?:call it|name it|(?:make it|it should|have it|let it) (?:say|read))\s+(?=\S)/i, '$1 saying ');
  if (/["“]/.test(text)) return text;
  const single = text.replace(/(^|\s)'((?:[^']|(?<=\p{L})'(?=\p{L})){2,}?)'(?=[\s,.!?]|$)/gu, '$1“$2”');
  if (single !== text) return single;
  // “Put a title up top: my cat hates Mondays”, “Please add a title. Fresh crop, summer 2026”
  // “Title from 0:02 to 0:05 at the top: Speed up or go home”. After a colon, anything is words for the screen.
  const spot = String.raw`(?: (?:at|on|from|to|until|till|in|for|the|top|bottom|middle|cent(?:er|re)|screen|start|end|beginning|up|it|second|seconds|secs?|s|first|last|and|between|saying|(?:that )?says|\d[\d:.]*s?))*`;
  const colon = new RegExp(String.raw`^(.*\b(?:title|headline|header|heading)\b${spot})\s*:\s+(?!(?:make|have) (?:it|the title) (?:say|read)\b)(\S.*?)[.!]*$`, 'i').exec(text)
    ?? /^(.*\b(?:title|headline|header)\b(?: (?:on it|on top|up top|at the top|on (?:the )?screen))?)\s*\.\s+(?!(?:and|then|also|please|i|it|make|add|cut|put|trim|keep|remove|zoom|turn|mute|speed|slow|change|use)\b)(\S.*?)[.!]*$/i.exec(text);
  // “Title: Clutch, 0 to 4 seconds” ends with when.
  const when = colon && /^(.*\S)\s*,\s*((?:from |for )?\d[\d:.]*(?:\s*(?:to|-|–|until)\s*\d[\d:.]*)?\s*(?:s|secs?|seconds)|(?:from )?\d+:\d\d\s*(?:to|-|–|until)\s*\d+:\d\d)$/i.exec(colon[2]);
  if (colon && when) return `${colon[1]} “${when[1]}” ${/^(?:from|for) /i.test(when[2]) ? '' : /to|-|–|until/i.test(when[2]) ? 'from ' : 'for '}${when[2]}`;
  if (colon && !new RegExp(`(?:[,;.…]|\\band|\\bthen|\\bwith)\\s+(?:then\\s+)?(?:${VERBS})s?\\b`, 'i').test(colon[2]) && !/\b(?:no|remove|delete|without|lose|hide|change the)\b[^,]*$/i.test(colon[1])) return `${colon[1]} “${colon[2]}”`;
  // “My captions say my name wrong” is about the captions, not words for them.
  if (/\b(?:captions?|subtitles?|subs|it|they)\b.*\b(?:wrong|misspel\w*|incorrect\w*|typos?)\b/i.test(text)) return text;
  const stop = `(?=\\s*(?:[,;\\n]|\\s(?:and then|and|then)\\s+(?:${VERBS}|captions?|subtitles?|subs|music|black)\\b|\\s(?:at|on|in|near) the (?:very )?(?:top|middle|cent(?:er|re)|bottom|start|beginning|end)\\b|\\sin (?:big |bright )?(?:red|yellow|green|blue|pink|purple|orange|white|gold)\\b|\\s\\+\\s|\\sat \\d|\\s(?:on|across) (?:the )?screen(?=\\s*(?:from|at|for|between|until|[,;.!]|$))|\\s(?:from|between) \\d[\\d:.]*(?: ?(?:s|secs?|seconds))? (?:to|and|until) \\d|\\s(?:but )?only (?:for|at|in|on)\\b|\\sbut\\s+(?:only|not|no|dont|don['’]t)\\b|[.!?]+\\s+(?:put|make|move|and)\\b|[.!?]?$))`;
  // “Put WAIT FOR IT at the top”: capitals in a sentence that isn’t all capitals are words for the screen.
  const loud = /\b(put|add|write|say|show|saying|says|text|words|title|headline)\s+([A-Z0-9][A-Z0-9'’!?]*(?:\s+[A-Z0-9][A-Z0-9'’!?]*)*)(?=\s+(?:at|on|in|over|across)\s+(?:the\s+)?(?:very\s+)?(?:top|screen|bottom|middle|it|start|end)\b)/.exec(text);
  if (loud && /[A-Z]{2}/.test(loud[2]) && /[a-z]/.test(text)) return `${text.slice(0, loud.index)}${loud[1]} “${loud[2]}”${text.slice(loud.index + loud[0].length)}`;
  const nouns = '(?:title|headline|heading|header|text|words?|captions?|subtitles?|sign|label|banner|line)';
  const wrap = (lead: string) => new RegExp(`(${lead})\\s*(\\S(?:.*?\\S)??)${stop}`, 'i');
  for (const lead of [
    `\\b${nouns}\\b[^,;\\n]{0,24}?\\b(?:that (?:says|reads)|which says|says?|saying|reads|reading|called|(?:should|must|has to|needs to) (?:say|read|be(?!\\s+(?:a |the |more |much |way |in |on |at )*(?:bigger|smaller|larger|higher|lower|shorter|longer|top|bottom|middle|gone|removed|bold|white|black|red|green|blue|pink|purple|yellow|orange|gold|different|centered|visible)\\b)))\\b:?`,
    `\\b(?:say|says|saying)\\b:?(?!\\s+(?:the |that |my )?(?:words|captions?|subtitles?|text|it|you|i)\\b)(?=.*\\b(?:on (?:the )?screen|at the (?:top|bottom))\\b)`,
    `\\b${nouns}\\s*:`,
    `\\b(?:replace|swap) (?:the |my )?(?:title|headline) (?:with|for)\\b(?! (?:a|another|the) (?:new |other )?(?:title|headline|one)\\b)`,
    `\\b(?:call|name|title) (?:it|this)\\b:?`,
    `^\\s*(?:title|headline)\\b(?!\\s+(?:from|for|between|after|before|until)\\s+\\d)(?!\\s+(?:at|on|in|to|is|bigger|smaller|larger|up|down|please|over|back|off|too|but|though|a|the|size|color|colour|style|font|higher|lower|away|gone|again|and|should|must|has|needs)\\b)`,
    `^\\s*(?:please\\s+)?(?:write|type)\\b(?!\\s+(?:me\\s+)?(?:the|a|my)\\s+(?:post|caption|description|title))(?:\\s+(?:the )?(?:words?|text))?`,
    `^\\s*(?:please\\s+)?(?:add|put|set|change|rename)\\s+(?:the |a |my )?(?:(?:first|second|third|last|other) (?=title|text))?(?:title|headline|heading|text|words)\\s+(?:to\\s+)?(?!(?:from|for|between|after|before|until)\\s+\\d)(?!(?:at|on|in|to|bigger|smaller|larger|up|down|please|over|back|off|a|the|so (?:it|its|that|this|i|we|you|they)|size|color|colour|style|font|captions?|higher|lower|but|though)\\b)`,
  ]) {
    const found = wrap(lead).exec(text);
    // “Captions from what I’m saying” is about the talking, and a full stop isn’t a title.
    if (found && (!/[\p{L}\p{N}]/u.test(found[2]) || /^(?:on|at) (?:the )?(?:screen|top|bottom)$/i.test(found[2].trim()) || /\b(?:i|we|he|she|they|you|people|every(?:one|body)|is being|(?:i|we|he|she|they|you|who|what)['’]?(?:m|re|s))\s+(?:am |are |is |was |were |just )?(?:say|says|saying|said)$/i.test(found[1].trim()))) continue;
    // “Write Zoom Call Fails on it” says where it goes.
    if (found && /^\s*(?:please\s+)?(?:write|type|add|put)\b/i.test(found[1])) found[2] = found[2].replace(/(?<=\S)\s+(?:on|over|across) (?:it|this|the (?:video|clip|screen|picture))$/i, '');
    // “Title big at the top” says how it looks, not what it says.
    if (found && /^(?:(?:very|really|in|and|big|bigger|small|smaller|huge|bold|bright|red|green|blue|yellow|pink|orange|purple|white|black|longer|shorter|font|color|colour|size|style)\s*)+$/.test(found[2].trim())) continue;
    if (found) return `${text.slice(0, found.index)}${found[1].trimEnd()} “${found[2].trim()}”${text.slice(found.index + found[0].length)}`;
  }
  return text;
}

/** Splits a request into its parts, leaving anything in quotes whole. */
export function clauses(text: string): string[] {
  const kept: string[] = [];
  let open = text.replace(/"[^"]*"|“[^”]*”/g, (quote) => `\u0001${kept.push(quote) - 1}\u0001`);
  for (const [from, to] of TOGETHER) open = open.replace(from, to);
  // Two requests with nothing between them, or with a “with”.
  open = open.replace(/\s+(?:with|w\/)\s+(?=(?:some |an? |no |the |big |small |yellow |red |green |white |blue )*(?:captions?|subtitles?|subs|headline|title|text|glitch\w*|shakes?|flash\w*|music|confetti|fades?|zooms?|boom)\b)/gi, ', ')
    .replace(/(?<=\w)(?<!\b(?:an?|the|add|with|some|and|put|do|also)(?: (?:slow|quick|short|long|nice|soft|smooth))?)\s+(?=fade (?:in|out)\b)/gi, ', ')
    .replace(/\bbefore (?:and|or) after\b/gi, 'before after').replace(/\bn\b(?=\s)/gi, 'and')
    .replace(/(\bface ?-?cam\b[^,;]*?\b(?:top|bottom|corner))\s+(?=(?:with )?(?:captions?|subtitles?|subs)\b)/gi, '$1, ')
    .replace(/(\S+)\s+(?=(?:add (?:an?|some|the|my)|just (?:make|add|put|cut|give|keep|turn|show|do|zoom|shorten|trim|speed|slow|mute|fade|shake|fill))\b)/gi, (all, before: string) => (/^(?:you|u|to|please|pls|plz|dont|don['’]t|just|can|could|would|not|never|and|also|then|i|we|lets|let['’]s|will|hey|ok|so|or|,|instead)$|[,;.]$/i.test(before) ? all : `${before}, `));
  // “More contrast less bright”
  open = open.replace(/\b((?:more|less) [a-z]+|brighter|darker|louder|quieter)\s+(?=(?:more|less) [a-z])/gi, '$1, ');
  // “Between 3 and 5” is one range.
  open = open.replace(new RegExp(`(\\bbetween\\s+)(${COUNT})((?:\\s*(?:secs?|seconds?))?\\s+and\\s+)(${COUNT})\\b`, 'gi'), (_, a, from, b, to) => `${a}${NUMBERS[from.toLowerCase()]}${b}${NUMBERS[to.toLowerCase()]}`);
  open = open.replace(/\b(?:(?:a|one|1) )?(?:sec|second) and a half\b/gi, '1.5 seconds').replace(/\b(\d+|one|two|three|four|five) and a half (?:secs?|seconds?)\b/gi, (_, n) => `${(NUMBERS[n.toLowerCase()] ?? Number(n)) + 0.5} seconds`)
    // “A tiny bit off the end, like half a second” is one cut.
    .replace(/(\b(?:bit|little|tad|touch|sliver) off (?:the )?(?:start|beginning|front|end|back)),? (?:like|about|maybe|say|around|roughly) /gi, '$1 ');
  open = open.replace(/(\bbetween\s+[\d:.]+(?:\s*(?:s|secs?|seconds?))?)\s+and\s+(?=\d)/gi, '$1 to ');
  return open.split(/\s*(?:[,;\n]|\.(?=\s|$)|\b(?:and then|then|and|also|plus|but)\b|\s[&+]\s)\s*/i)
    .map((part) => part.replace(/\u0001(\d+)\u0001/g, (_, i) => kept[Number(i)]).trim())
    .filter(Boolean);
}

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15,
  twenty: 20, thirty: 30, forty: 40, fortyfive: 45, sixty: 60, a: 1, 'a couple of': 2, 'a couple': 2, 'a few': 3, 'half a': 0.5,
};
const COUNT = Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join('|');

/** The request with its politeness, its quoted words and its different spellings gone. */
export function plainWords(part: string): string {
  let s = ` ${part.replace(/"[^"]*"|“[^”]*”/g, ' ').toLowerCase().replace(/[’`]/g, "'")} `;
  s = s.replace(/\b(?:gimme|kindly|be so kind as to|if (?:you can|possible|it'?s possible|that'?s ok)|for me)\b/g, ' ').replace(/\bdonot\b/g, 'dont')
    .replace(/\b(?:one )?half of (?:a|one)\b/g, 'half a').replace(/\b(the|my) (?:on ?-?screen )?writing\b/g, '$1 captions');
  s = s.replace(/\b(?:write|type|spell|put|show)(?: out| down| up)? what (?:i'?m|i am|i|we|we're|he|she|they|people|everyone)(?: \w+)? ?(?:say|says|saying|said)\b(?: on (?:the )?screen)?/g, 'add captions');
  s = s.replace(/\b(?:(?:a|one|1) )?(?:sec|second) and a half\b/g, '1.5 s').replace(/\b(\d+|one|two|three|four|five) and a half (?:secs?|seconds?)\b/g, (_, n) => `${(NUMBERS[n] ?? Number(n)) + 0.5} s`);
  s = s.replace(/\b(don'?t|do not|doesn'?t|dont|didn'?t|shouldn'?t)\b/g, 'dont')
    .replace(/\b(?:its|it's|it is)\b/g, 'it is').replace(/\bi'?m\b/g, 'im').replace(/\bi'?d\b/g, 'i would')
    .replace(/\b(?:hey|hi|ok|okay|yo|please|pls|plz|thanks|thank you|just|maybe|actually|really|kinda|kind of|sort of|like(?= it)|somehow|basically|btw|lol|bro|dude|tbh|ngl|kinda)\b/g, ' ')
    .replace(/\b(?:'?em|dem)\b/g, 'them').replace(/\s+/g, ' ')
    .replace(/(?<!\b(?:what|how|else|all|stuff|things)(?: else)? )\b(?:can|could|would|will) (?:you|u|we|i|this|it)\b|\b(?:i|we) (?:want|need|would like|would love|wish)(?: you)?(?: to)?\b|\b(?:id|i would) (?:like|love)(?: you)?(?: to)?\b|\blet'?s\b|\btry (?:to|and)\b|\bhelp me\b|\b(?:go ahead and)\b/g, ' ')
    .replace(/\b(?:i |we )?dont (?:want|like|need|love)(?: (?:it|this|you))? to\b/g, 'dont').replace(/\b(?:i |we )?dont (?:want|like|need|love)\b/g, 'no')
    .replace(/\b(?:where |when )?(?:nobody|no ?one|nothing|no body|im not|i dont|we dont|they dont)(?:'?s| is)? (?:talk|speak|say|happen|go)\w*(?: on| anything| much)?\b/g, 'quiet parts')
    .replace(/\b(colou?r)(s|ful|ed|less)?\b/g, 'color$2').replace(/\bgr[ae]y ?scale\b|\bmonochrome\b|\bblack ?white\b/g, 'grayscale').replace(/\bgrey\b/g, 'gray')
    .replace(/(?<!\b(?:at|from|until|till|before|after) )\b9 ?(?:[:x]|by) ?16\b/g, 'vertical').replace(/(?<!\b(?:at|from|until|till|before|after) )\b16 ?(?:[:x]|by) ?9\b/g, 'wide')
    .replace(/\bcentre\b/g, 'center').replace(/\bface ?-?cam(?:era)?\b|\bweb ?-?cam(?:era)?\b/g, 'camera').replace(/\bcam\b/g, 'camera')
    .replace(/\b(?:mic|microphone)\b/g, 'voice').replace(/\bthe sub\b|\bsubs\b|\bsubtitles?\b|\bclosed captions?\b/g, 'captions').replace(/\bcaption\b/g, 'captions')
    .replace(WORDS_LOOK, 'captions')
    .replace(/\bright (?=(?:when|before|after|at|as|where|there|here|now|away|on|in|around|about|until|from)\b)/g, '')
    .replace(/\bslo-?w?[ -]?mo(?:tion)?\b/g, 'slow motion').replace(/\bvid(?:eo)?\b/g, 'video').replace(/\ba lil\b|\blil\b/g, 'a bit').replace(/\btxt\b/g, 'text')
    .replace(new RegExp(`\\b(${COUNT})[ -](seconds?|secs?|minutes?|mins?)\\b`, 'g'), (_, n, unit) => `${NUMBERS[n]} ${unit}`)
    .replace(/\b(first|last|final|opening) seconds?\b/g, '$1 1 s').replace(/\b(?:opening|starting) (?=\d)/g, 'first ').replace(/\bfinal (?=\d)/g, 'last ')
    .replace(/(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b(?:\s*(\d+)\s*(?:seconds?|secs?|s)\b)?/g, (_, m, sec) => `${Number(m) * 60 + Number(sec ?? 0)} s`)
    .replace(/(\d+(?:\.\d+)?)\s*-?\s*(?:seconds?|secs?|s)\b/g, '$1 s')
    .replace(new RegExp(`\\b(between|from|to|until|till|before|after|past|at) (${COUNT})\\b(?! (?:bit|little|few|lot|cut))`, 'g'), (all, w, n) => (n === 'a' || / /.test(n) || n === 'one' ? all : `${w} ${NUMBERS[n]}`))
    .replace(/\b(from|to|at|until|till|after|before) second (\d+(?:\.\d+)?)\b(?! s\b)/g, '$1 $2 s')
    .replace(/(\d) s in to\b/g, '$1 s to').replace(/\bto the (?=\d)/g, 'to ').replace(/(\d) s mark\b/g, '$1 s').replace(/\bbetween ([\d:.]+(?: s)?) and (?=\d)/g, 'between $1 to ');
  // “Zoooom”, “.75”
  return s.replace(/([a-z])\1{2,}/g, '$1$1').replace(/(^|\s)\.(?=\d)/g, '$10.').replace(/[!?]+/g, ' ').replace(/\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Letters apart: one wrong, missing, extra or swapped counts as one. Stops counting past two. */
export function apart(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let two: number[] = [];
  let one = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(one[j] + 1, row[j - 1] + 1, one[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], two[j - 2] + 1);
    }
    two = one;
    one = row;
  }
  return one[b.length];
}

/** Ordinary words one letter from a name in the library. “Head” isn’t “heat”. */
const PLAIN: ReadonlySet<string> = new Set('head hand hair hero hear heard hope hour help held bean bear beat boat body bone book born both bowl call calm card care case cash chair chat cheap child city class cool cook cost could crew cross crowd dance date dead deal dear death desk dirt door doubt dream dress drink drive dude duck each earth east easy eats eating enemy eyes fact fair fall farm feet fell fight five food foot form four free fresh fruit fuel girl give glad goal gold golf grass guess hall hang hate hill hold hole holy home horse hotel hurt idea inch iron item jump keys kids kind king knee lake land lane lead lean left lets lies lift like list live lock lost luck lunch magic mail meal mean meat meet mess mind mine miss mood moon mouse mouth move movie name near neck need news nice nose note odds once open pack page paid pain pair park pass past path pick pipe plan plane plate plot plus pool poor race rate real rest rice rich ride ring rise road rock role roof root rose rule safe sale salt same sand seat seed seem self sell send ship shoe shop show sick sign silly size skin sleep snap some soon sort soul soup spot star stay step sure tail tall task taxi team tell term test than that thin thing tired toes tone tool tour town tree trip true tube turn type unit upon user view vote wait wake wall warm wash wave weak wear week west what wild wind wine wing wise wish wood word work yard year young zero bark barks'.split(' '));

export const isPlain = (word: string): boolean => PLAIN.has(word);

/** Each word it doesn’t know becomes the closest one it does, when there is a close one. */
export function spelled(words: string, known: ReadonlySet<string>): string {
  return words.split(' ').map((word) => {
    if (word.length < 4 || known.has(word) || PLAIN.has(word) || /\d/.test(word)) return word;
    let best = word;
    let least = word.length >= 8 ? 2.5 : 1.5;
    for (const k of known) {
      if (k.length < 3) continue;
      const d = apart(word, k) + (k[0] === word[0] ? 0 : 1);
      if (d < least) { least = d; best = k; }
    }
    return best;
  }).join(' ');
}

const CLOCK = String.raw`(\d+:[0-5]?\d(?:\.\d+)?|\d+(?:\.\d+)?)(?: s)?`;
export const seconds = (raw: string): number => raw.split(':').reduce((all, n) => all * 60 + Number(n), 0);

/** “2 to 7”, “from 0:03 until 5 s”. */
export function range(words: string): [number, number] | null {
  const m = new RegExp(`\\b${CLOCK}\\s*(?:-|–|to|until|till|through|thru)\\s*${CLOCK}(?![\\d:%])`).exec(words);
  return m ? [seconds(m[1]), seconds(m[2])] : null;
}

/** Every range in it: “10 to 15 + 30 to 33”. */
export const ranges = (words: string): [number, number][] => words.split('+').map(range).filter((r) => r !== null);

/** “At 3 seconds”, “around 0:05”. */
export function atTime(words: string): number | null {
  const m = new RegExp(`(?:\\b(?:at|around|on|from|after|by)|@)(?: about)?(?: the)? ${CLOCK}(?! ?%|:)(?: mark)?`).exec(words);
  return m ? seconds(m[1]) : null;
}

/** “Make the words bigger”: the words on screen are its captions. “Put the words GO at the top” brings its own. */
export const WORDS_LOOK = /\b(?:the |my |those |these )?words\b(?=(?: (?:is|are|be|look|get|go|to|in|at|on|the|a|bit|little|lot|much|way|even|more|too))* (?:bigger|larger|smaller|huge|tiny|big|small|higher|lower|yellow|red|green|blue|pink|purple|orange|white|top|bottom|middle)(?: (?:please|now|too|of the screen))* ?$)|(?<=^ ?(?:(?:make|use|with|have|want|give|me|a|bit|lot|much|way|slightly|even) )*(?:bigger|larger|smaller) )words(?= ?$)/g;
/** “Crop it to the left”: the part of the picture that stays. “Crop to the middle 5 seconds” is about time. */
export const KEEP_SIDE = /\b(?:crop\w*|fill\w*)(?: (?:it|this|that|in|down|the|my|whole|clip|video|picture|frame|screen|and))* (?:to|on|onto|towards?|around|with|keep\w*) (?:just |only )?(?:the |its )?(?:very |far )?(left|right|top|bottom|(?:middle|center|centre)(?! (?:\d|§|part|bit|section|of|second)))\b/;
export const LOUD = /\b(loud(?:est|er)?|scream\w*|yell\w*|shout\w*|laugh\w*|peak|climax|highlight|hype|best|big(?:gest)?|main|key|funn\w+|punch ?line|clutch|crazy|insane) ?(?:part|bit|moment|point|section|scene|line|kill|play|noise|sound)?\b|\b(?:good|sick|cool) (?:part|bit|moment)\b/;
export const AT_END = /\b(?:at|near|by|on|to|for|in) (?:the )?(?:very )?(?:end|finish)\b|\bthe (?:very )?end\b|\b(?:ending|outro)\b|\b(?:last|final) (?:frame|bit|part|moment|kill|shot|second|1 s|line|play|scene|one|goal|round|fight|hit)\b/;
export const AT_START = /\b(?:at|in|from|for|to|on) (?:the )?(?:very )?(?:start|beginning|front|intro|opening)\b|\bthe (?:very )?(?:start|beginning|intro|opening)\b|\b(?:first|opening) (?:frame|bit|part|moment|kill|shot|1 s|line|scene)\b/;
export const ALL = /\b(?:whole|entire|throughout|all the way|all through|everything|all of it|the full|constantly|always|permanent\w*)\b/;

/** Said to be polite, or to say why. There’s nothing in it to do. */
export const ASIDE = /^(?:yo|hello(?: there)?|hi(?: there)?|hey(?: there)?|dear .*|good (?:morning|evening|afternoon)|(?:many )?thanks?(?: you)?(?: (?:so|very) much| in advance| a lot)?|very much|cheers|if (?:that is|thats|it is|this is|you can|its)?(?: at all)? ?possible|if you can|only|no no|no|yes|yeah|sorry|well|so|hmm+|um+|that is all|thats (?:it|all)|for (?:me|now|my channel)|(?:the )?rest|as well|too|now|first|again|no it (?:silent|muted?)|keep (?:mine|me|the rest)|but keep (?:mine|me)|them)?$/;
