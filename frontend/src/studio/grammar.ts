/**
 * A small grammar for requests: an action, what it is for, how much, and which part of the video.
 * It only reads a request when every word in it is accounted for. Anything else is left to the matcher
 * in `say.ts`, which checks and asks. Nothing here changes an edit.
 */
import { CAPTION_FONTS } from '../features/quickEditor/captionFonts.js';
import { readScopes, scopeText, secs, tidyTimes, type Scope } from './times.js';
import { apart, isPlain, KEEP_SIDE, LOUD, plainWords, quoteWords } from './words.js';

/** Which part a step is for. No scopes means none was said. */
export type Over = { scopes: Scope[]; except: boolean; lasting: number | null };
/** An answer to a question: what the button says, and the whole request it stands for. */
export type Way = { label: string; say: string };
/** What a question waits for: the whole request, with a § where the answer goes. With none of these, only a button or a new request will do. */
export type Waits = {
  /** How many seconds. */ n?: string; /** How fast. */ rate?: string; /** Which part, or which moment. */ part?: string; /** Words for the screen. */ words?: string; /** What to do with a part. */ act?: string;
  /** A part named only by its side, or by where it starts, is this long. */ long?: number;
};
export type Ask = { ask: string; ways?: Way[]; waits?: Waits };
export type Kept = 'length' | 'sound' | 'captions' | 'title' | 'color' | 'zoom' | 'frame' | 'speed' | 'effects' | 'all';
export type Place = 'top' | 'middle' | 'bottom' | 'end';
/** Which of several: by its words, by its place in line, by when it plays, all of them, or not said. */
export type Which = { words?: string; nth?: number; at?: number; every?: true; some?: true; /** All but that one. */ others?: true };
export type Step = { said: string; over: Over; /** Something in it that can’t be done, told before anything is. */ cant?: string; /** “Start at 4 s” moves an end, and is told that way. */ shift?: 'start' | 'end' } & (
  | { does: 'cut' | 'keep' | 'mute' | 'unmute' | 'back' | 'mono' }
  | { does: 'speed'; /** The speed itself, or, with `now`, times what it is. */ rate: number; now: boolean; much?: true }
  | { does: 'zoom'; size: number }
  | { does: 'title'; which?: Which; words: string; place: Place | null; swap: boolean }
  | { does: 'retitle'; which: Which; words: string } | { does: 'moveTitle'; which: Which; by?: number; to?: number }
  | { /** Puts one that is there somewhere else on the picture, or on for another stretch. */ does: 'placeTitle'; which: Which; place: Place } | { does: 'showTitle'; which: Which }
  | { does: 'holdTitle'; which: Which; by?: number; to?: number } | { does: 'untitle' | 'unzoom'; which: Which }
  | { does: 'guard'; kept: Kept[]; /** “Don’t cut the start” names a part that may be gone already. */ part?: true } | ({ does: 'ask' } & Ask) | { does: 'cannot'; why: string }
  | { does: 'match' });
export type Plan = { /** It says the part it takes out is the good one. */ praised?: true; /** A part leans on another, so it only reads right with the words that were left out. */ leans?: true; /** Each clause, tidied, with its quoted words back in. */ clauses: string[]; steps: Step[] };

const EDITING = new Set(`make made cut cutting cuts trim trimming remove removing delete deleting take taking get rid drop lose losing throw away ditch erase chop skip snip shave scrap discard eliminate shorten shorter longer
 keep keeping only just use leave leaving save show mute muted muting unmute silence silent sound audio volume noise voice music speed speeds speeding faster fast slow slower slowly slowing down quick quicker half double twice triple normal regular motion times second seconds minute minutes first last middle quarter third percent start starts starting begin begins beginning end ends ending until till between before after from everything anything nothing except without part parts piece section rest whole video clip
 title titles headline text words write says word caption captions subtitles screen bottom center zoom zooms zooming zoomed punch closer freeze frame hold black white grayscale color colors colour bright brighter brighten dark darker darken contrast warm warmer cold colder look filter square vertical wide fill crop picture pauses pause gaps quiet quieter loud louder loudest moment change instead again back same other move later earlier please want need would could should there here where when which this that these those they them then than with into onto over under more less much little little
 one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety touch touching anywhere everywhere opening intro outro next previous playhead put add adds bring pull turn turned give fade fades flash shake glitch boom whoosh confetti transition transitions effect effects during starting lasting lasts for`.split(/\s+/));
const RIGHT = new Set('thank thanks quit form tile trip cute cuter must most ends many mine mate matter hold holds told gold cold bold post word work world start stars star clap clips title still sold solo'.split(' '));

/** Puts right a word that is only spelled wrong. Short words are changed only when it’s the same letters, or one doubled. */
export function respelled(word: string, known: ReadonlySet<string>): string {
  if (word.length < 3 || EDITING.has(word) || known.has(word) || RIGHT.has(word) || isPlain(word) || /[\d']/.test(word)) return word;
  const single = (w: string) => w.replace(/(.)\1+/g, '$1');
  let best = word;
  let least = word.length >= 8 ? 2.5 : 1.5;
  for (const k of EDITING) {
    if (k.length < 3) continue;
    const d = apart(word, k) + (k[0] === word[0] ? 0 : 1);
    const sure = single(word) === single(k) || [...word].sort().join('') === [...k].sort().join('') || (word.length > 3 && k.length === word.length + 1 && k.length > 4) || word.length > 4;
    if (d < least && sure) { least = d; best = k; }
  }
  return best;
}

/** “There” and “that part” stand for the part named just before. “Is it there” and “leave it there” don’t. */
export const THERE = /(?<!\b(?:is|are|was|be|it|them|that|out|up|down|over|keep|leave|still|already|not|after|before|following|between) )(?:\b(?:in|over|at|on|for|from|to) )?\b(?:there|(?:that|this) (?:part|bit|section|piece|stretch|spot|moment)|the same (?:part|bit|section|spot|place|moment|time))\b(?!(?:’|')?s\b| (?:is|are|was)\b)/i;
/** The part, in the words the rest of this reads. A moment stays a moment. */
export const placeText = (scopes: readonly Scope[]): string | null => (scopes.length && scopes.every((s) => ['at', 'range', 'first', 'last', 'middle', 'share', 'from', 'until'].includes(s.k)) ? scopes.map(scopeText).join(' and ') : null);

const QUOTED = /"([^"]*)"|“([^”]*)”/g;
const tag = (i: number): string => `qq${String.fromCharCode(97 + i)}`;
const TAGS = /\bqq([a-z])\b/g;

const DIGIT = String.raw`\d+(?:\.\d+)?`;
/** Says a few things the way the rest of this reads them, when the words mean something else than they look. */
const SHAPE = '(square|vertical|portrait|tall|upright|wide|widescreen|landscape|horizontal|9:16|16:9|1:1)(?: (?:video|clip|shape|format|frame|one))?';
/** Ways to say that the part before it has to go. */
const GONE = "(?:(?:(?:should|must|can|could|has to|have to|needs? to|to|is|are|gets?|be|all|just|please) )*(?:gone|go(?: away)?|out|off|away|removed|deleted|trashed|binned|unneeded|unwanted|unnecessary)|(?:(?:is|are) )?(?:not|isn'?t|aren'?t|no longer|never) (?:really |even )?(?:needed|necessary|wanted|required)|(?:i |we )?(?:don'?t|do not) (?:want|need|like)(?: it| them| that| those)?|(?:please )?(?:cut|remove|delete|trim|drop|lose|get rid of)(?: (?:it|them|that|those))?(?: out| off)?)(?: (?:please|pls|plz|thanks|now|too|completely|entirely|for good))*";
/** What a part starts with when it is said before the verb. */
const PART0 = '(?:(?:the|my|everything|anything|all|from|between|after|before|past|whole|(?:part|bit|section|stretch|piece)s?|stuff) )*(?:\\d[\\d.]*|first|last|middle|opening|start|beginning|intro|end|ending|outro|pauses?|gaps?|silences?|quiet (?:parts?|bits?)|dead air)\\b';
const THINGS = '(?:sound|audio|music|song|voice|titles?|headline|text|captions?|subtitles?|zooms?|volume|colou?rs?|effects?|stickers?|mut\\w+|speed|slow\\w*|fast\\w*|filter|look|flash|shake)';
/** “…, that’s the good part” is why, and nothing to do. Beside a cut it could mean the opposite, so that one is asked about. */
const PRAISE = /(\d(?: ?(?:s|secs?|seconds?|m|mins?|minutes?))?|\b(?:start|beginning|end|middle|half|moment|part|bit))[,;.]? (?:(?:'?cause|cuz|coz|because|since) )?(?:that'?s|it'?s|(?:that|it|this) is|(?:they|those|these)(?:'?re| are)) (?:where |when )?(?:(?:the|my|so|really|very|just|all) )*(?:good|best|fun|funny|funniest|important|main|cool|coolest|nice|great|favou?rite|interesting)(?: (?:part|bit|stuff|one|moment|section|piece|scene|thing)s?)?(?= ?(?:$|[,;.!?]|and |then |but ))/g;
const TAKES_OUT = /\b(?:cut|trim|remove|delete|drop|lose|skip|chop|take|get rid|without|not?|dont|don't|never)\b/;
const unpraised = (text: string): string => text.replace(PRAISE, '$1');
function meant(text: string): string {
  return text
    // “From square to wide”, “wide, not square” and “vertical instead of landscape” all end up as one shape.
    .replace(new RegExp(`(?:\\b(?:make|turn|change|convert|switch|go|crop|take|flip|reframe|reshape|get|want|need) )?(?:\\b(?:it|this|that|the (?:video|clip|frame|shape|picture)) )?(?:\\b(?:from|de|von) )?(?:an? |the )?\\b${SHAPE} ?(?:in ?to|to|2|a|à|zu|->|→|=>|>) (?:an? |the )?${SHAPE}(?! \\w*(?:side|half|part))`, 'g'), 'make it $2')
    .replace(new RegExp(`\\b${SHAPE} (?:instead of|rather than|and not|not) (?:an? |the )?${SHAPE}`, 'g'), '$1').replace(new RegExp(`\\bnot ${SHAPE},? (?:but |make it |i want |rather )?(?:an? )?${SHAPE}`, 'g'), 'make it $2')
    // “Last 3 seconds gone”, “the pauses can go”, “out with the first 5”: a word for going, on either side of the part, takes it out.
    .replace(new RegExp(`(^|[,;.] ?|\\b(?:and|then|but) )(?!(?:(?!\\b(?:and|then|but)\\b)[^,;.])*\\b${THINGS}\\b)(${PART0}[^,;.]*?) ${GONE}(?= ?(?:$|[,;.?!]|and |then |but ))`, 'g'), '$1cut $2')
    .replace(new RegExp(`(^|[,;.] ?|\\b(?:and|then|but) )(?:can|could|should|may) (${PART0}[^,;.]*?) (?:go(?: away)?|be (?:gone|removed|cut|deleted|out|off))(?= ?(?:$|[,;.?!]|and |then |but ))`, 'g'), '$1cut $2')
    // “Start later” gives no length, so it is asked like “trim the start”.
    .replace(/^(?:(?:make|have|let) (?:it|this|the (?:video|clip)) )?(?:start|begin)(?: it)?(?: a (?:bit|little))? later$/, 'cut the start').replace(/^(?:(?:make|have|let) (?:it|this|the (?:video|clip)) )?(?:end|finish|stop)(?: it)?(?: a (?:bit|little))? (?:earlier|sooner)$/, 'cut the end')
    .replace(/(^|[,;.] ?|\b(?:and|then|but) )(?:gone|out|away|off|bye|goodbye|begone|no more)(?: with| to)?:? (?=(?:the )?(?:first|last|middle|start|end|\d))/g, '$1cut ')
    // “The part right after it” begins where it ends.
    .replace(/\b(?:right|just|directly|immediately|straight) (after|before) (it|that|this|them|those)\b/g, '$1 $2')
    .replace(/\bcolour/g, 'color').replace(/\bas (loud|quiet|dark|bright|warm|cold|fast|slow|short) as (?:possible|it (?:goes|gets)|you can)\b/g, 'much $1er').replace(/\bgray (it|this|that|the (?:clip|video|picture)) (?:out|up)\b|\bgray out\b/g, 'make $1 grayscale').replace(/\b(?:let|make|have) (the (?:music|song|sound|audio)) fade\b/g, 'fade $1').replace(/^(?:take|make|grab|get|give me|cut|i want|use) (?:an?|the) (\d+(?:\.\d+)?) s (?:clip|video|part|piece|section|bit) (?=(?:starting |beginning )?(?:at|from) )/g, 'keep $1 s ').replace(/^grab (?=\d)/g, 'keep ').replace(/^(?:reset|restore|undo|put back|fix) (?:the |my )?(?:speed|playback speed)(?: (?:back )?to normal)?$/g, 'normal speed').replace(/^(?:(?:put|turn|set|change|get|bring) (?:the |my )?(?:colors?|look|picture) back(?: to (?:normal|how (?:it|they) (?:was|were)|the original))?|(?:reset|restore|undo) (?:the |my )?(?:colors?|look)|(?:plain|natural|original) colors?)$/g, 'remove the look').replace(/\b(cut|trim|take|remove|chop|shave|lose|drop) (?:off )?(?:(\d+(?:\.\d+)?) more|another (\d+(?:\.\d+)?)) s\b/g, (_, v, a, b) => `${v} ${a ?? b} s`).replace(/^(?:bump|nudge) (?:up )?the volume(?: up)?/g, 'turn the volume up').replace(/^quiet (?=(?:the |from |\d|§))/g, 'quieter ').replace(/^(?:end|finish) (?:on|in|with) (?:a )?black(?: screen)?$/g, 'fade to black at the end').replace(/^(?:start|open|begin) with (?:a |an )?(flash|shake|glitch|zoom|boom|whoosh)$/g, '$1 at the start').replace(/\b(?:1|one) more (second|s)\b(?= (?:off|from|out|at))/g, '1 $1').replace(/\b(\d+(?:\.\d+)?) s of (?=(?:snow|rain|confetti|fire|shake|glitch|slow motion)\b)/g, '$1 s ').replace(/\b(?:an? |the |some )?(\d+(?:\.\d+)?) s (?:long )?(slow |quick |smooth |big |small )?(fade in|fade out|fade|zoom in|zoom|freeze|shake|flash|glitch|snow|rain|confetti|fire|countdown|title(?= (?:qq|“|"|saying|that)))(?! for)\b/g, (_, n, how, what) => `${how ?? ''}${what} for ${n} s`).replace(/^bin (it|that)$/g, 'cut $1').replace(/^make (?:a|this a|it a|me a) (?:short|reel)(?: (?:out )?(?:of|from) (?:this|it|that))?$/g, 'make it vertical').replace(/\bdouble time\b/g, 'double speed').replace(/\b(snip|cut|trim|lose|drop) the tail\b/g, '$1 the end')
    .replace(/\b(?:turn |bring |put |set )?(?:the )?(?:volume|sound|audio) (?:all the way )?(?:down )?(?:to|at) (?:zero|0%?)(?![\d.])/g, 'mute it')
    .replace(/\b(?:i |we )?(?:want|need|would like) ([^,;.]*?\d[^,;.]*?|the (?:pauses|silence|gaps)) (?:gone|out|removed|deleted|cut)\b/g, 'cut $1')
    .replace(/\b(bring back|restore|put back) (?:what|everything|the (?:bits?|parts?)) (?:that )?(?:i|we|you|was|were)(?: \w+)? cut\b/g, 'bring back everything that was cut')
    // “Title off after 5 seconds”
    .replace(/^(?:make |have |take |turn )?(?:the |my )?(title|headline) (?:off|gone|away|disappears?|goes away|vanish(?:es)?|hides?) (?:after|at) (\d+(?:\.\d+)?) s$/g, 'show the $1 for the first $2 s')
    // “Undo the mute” turns the sound on. Without this, “mute” was the word it knew.
    .replace(/\b(?:undo|revert|reverse|cancel|take back|get rid of|remove) (?:the |my |that |this |all the |last )*(?:mut(?:e|es|ing)|silencing)\b/g, 'unmute it')
    .replace(/\btake (?:the|that|my|this) (cut|trim|mute) back\b/g, 'undo the $1')
    .replace(/\b(?:undo|revert|reverse|cancel|take back) (?:the |my |that |this |last )*(?:cut|trim)\b(?! (?!and\b|but\b|then\b)\w)/g, 'bring back the cut').replace(/\b(?:undo|revert|reverse|cancel|take back) (?:the |my |those |these |all |all the )*(?:cuts|trims|cutting|trimming)\b/g, 'bring back everything that was cut')
    .replace(/^(?:(?:go|turn|change|put|make|take|set|bring) (?:it |this |that )?)?(?:back (?:to|in|into) )(?:full |the |normal )*colors?$|^(?:bring|put) (?:the )?colors? back$/g, 'remove the look')
    // “The loudest 8 seconds”, “10 seconds around the scream”
    .replace(/^(?:cut|trim|keep|only|use|just|make)(?: (?:it|this|the (?:video|clip)|down|to|only|just|a (?:clip|highlight)|of))* (?:(?:the )?(?:loudest|best|funniest|craziest) (\d+(?:\.\d+)?) s|(\d+(?:\.\d+)?) s around the (?:scream\w*|loud\w*|laugh\w*|yell\w*|peak|best|funny)(?: (?:part|bit|moment))?)$/, (_, a, b) => `make it ${a ?? b} s long`).replace(/\bexactly (?=\d)/g, '')
    // “Say “hi” in the captions instead of “hey””
    .replace(/^(?:say|write|put|use|show) (qq[a-z]) in the (?:captions|subtitles) (?:instead of|not) (qq[a-z])$/, 'change $2 to $1 in the captions')
    .replace(/^(?:make (?:it|a clip)|i want|give me|get me|show(?: me)?|take|find(?: me)?|get)(?: (?:just|only))? (?:(?:the )?(?:loudest|best|funniest|craziest) (\d+(?:\.\d+)?) s|(?:just |only )?(\d+(?:\.\d+)?) s (?:from|of|around|at) the (?:scream\w*|loud\w*|best|funn\w*|peak)(?: (?:part|bit|moment))?)$/, (_, a, b) => `make it ${a ?? b} s long`)
    // “End it on the scream”
    .replace(/^(?:end|stop|finish) (?:(?:it|this|the (?:video|clip)) )?(?:on|at|with|right after|just after) (?=the (?:scream|loud|best|funn|peak))/g, 'end it after ')
    // “Don’t cut the start, just the last 6 seconds”
    .replace(/^(dont (cut|trim|mute|remove) [^,;]*?),? (?:just|only) (?=(?:the )?(?:first|last|start|end)\b|\d|from )/, '$1, $2 ')
    // “Everything after 22 can go”, “I’d like it to finish at 24”
    .replace(/(^|[,;.] ?|\b(?:and|then|but) )([^,;.]*?\d[^,;.]*?|the (?:pauses|silence|gaps)) (?:can|should|could|must|has to|have to|needs to|need to) go(?: away)?(?= ?(?:$|[,;.]))/g, '$1cut $2')
    .replace(/\b(?:i would like|id like|i'd like|i want|i need) ((?:the |this |my )?(?:clip|video|it)) to (?=(?:finish|end|start|begin|stop)\b)/g, 'make $1 ')
    .replace(/\b(set |put |turn )?(?:the )?volume (?:at |to )?(\d{2,3})(?! ?(?:%|s\b|\d))\b/g, 'volume to $2%')
    .replace(/\bcolors? (?:only|just) (?=from |between |at |for |in |before |after |\d)/g, 'make grayscale except ')
    // “Nothing before 5” asks for that part to go, and “a bigger speed” for it to be faster.
    .replace(/\bnothing (?=(?:before|after|past|from|between|until) )/g, 'cut everything ').replace(/\b(bigger|more|higher|greater|increased) speed\b/g, 'faster').replace(/\b(smaller|less|lower|reduced) speed\b/g, 'slower')
    // “The last 5 should be quieter” is “make the last 5 quieter”.
    .replace(/(^|[,;.] ?|\b(?:and|then|but) )((?:the |my |from |at |only |just )*(?:it|video|clip|picture|sound|audio|music|voice|captions|part|bit|section|piece|\w+ half|(?:first|last|middle) |from |\d)[^,;.]*?) (?:should|must|has to|needs to|could|ought to) be ((?:a |bit |little |much |lot |slightly |way )*(?:quieter|louder|softer|slower|faster|darker|brighter|warmer|colder|cooler|sharper|bigger|smaller|higher|lower|black (?:and|&) white|grayscale|slow motion))\b/g, '$1make $2 $3')
    // The sound is muted, but music and titles are taken off.
    .replace(/\bcut (?:out )?(?=(?:the |my |all the |any )*(?:music|song|captions?|subtitles|titles?|headline|zooms?|effects?|stickers?)\b(?! at| from| to))/g, 'remove ')
    .replace(/\b(?:no|without(?: any)?) colors?\b(?! (?:change|effect|filter|look))/g, 'grayscale').replace(/\b(?:remove|drain|take(?: out)?|lose|drop) (?:all )?(?:the )?colors?(?: out)?(?= (?:from|between|at|for|in|of) )/g, 'make grayscale')
    .replace(/\bcrop (?:it |this |that |the (?:video|clip|picture) )?(?:in|down)?(?:to )?(?:an? )?(?=(?:square|vertical|wide|landscape|portrait|1:1|9:16|16:9)\b)/g, 'make it ');
}
/** Splits a request where one thing to do ends and the next begins. */
function split(text: string): string[] {
  return text
    .replace(/\bcute (?=(?:the |from |out |off |\d))/g, 'cut ')
    // “Everything after that” names a part. “…, after that mute it” is what comes next.
    .replace(/\b(everything|anything|all|what(?:'?s| is| comes| happens| goes)?|(?:part|bit|section|stretch|stuff|rest)(?: (?:that |which )?(?:comes|is|just|right|straight))*|the \d+(?:\.\d+)? s(?: just| right| straight)?) after that\b/g, '$1 after it')
    // “Mute the first and last 3 seconds”
    .replace(/\b(?:the )?(first|last) (?:and|&) (?:the )?(first|last) (\d+(?:\.\d+)?(?: s)?)/g, 'the $1 $3 and the $2 $3')
    .replace(/,? but only (a (?:little|bit|tad|touch)|slightly)\b/g, ' $1')
    // “Between 5 and 9” is one stretch.
    .replace(new RegExp(`\\bbetween (${DIGIT}(?: s)?) (?:and|&) (?=\\d)`, 'g'), 'between $1 to ').replace(new RegExp(`\\bfrom (${DIGIT}(?: s)?) and (?=\\d)`, 'g'), 'from $1 to ')
    .replace(/\b(everything|everywhere|all(?: of it)?|anything|nothing) (?:but|except)(?: for)?\b/g, (_, w) => (w === 'nothing' ? 'only' : `${w} except`))
    .replace(/,? (?=(?:without|instead of|rather than) (?:\w+ing|any|it)\b)/g, ' , ')
    .replace(/\bmore (dark|bright|warm|cold|loud|quiet|fast|quick|slow|short|long|big|small|soft|smooth|sharp|clear)\b/g, (_, w: string) => (w === 'big' ? 'bigger' : `${w}er`))
    .replace(/\bboth the start and the end\b/g, 'both ends').replace(/\bblack (?:and|&|n) white\b/g, 'grayscale').replace(/\bb ?(?:&|n|and) ?w\b/g, 'grayscale').replace(/\bin and out\b/g, 'both ways').replace(/\bthe start and the end\b/g, 'both ends')
    .replace(/,? (?:and )?not (?=(?:the |at |in |from |on )*(?:start|end|beginning|first|last|middle|rest|\d))/g, ' , not ')
    .replace(/,? but (?:only|just) (?:for |from |at |in |on |during |between )?/g, (m) => ` , only ${/(for|from|at|in|on|during|between) $/.exec(m)?.[1] ?? 'for'} `)
    .split(/\s*(?:[,;\n]|[.?!]+(?=\s|$)|\b(?:and then|after that|then|and|also|plus|but)\b|\s[&+]\s)\s*/).map((s) => s.replace(/^\s*(?:and|then|also)\s+/, '').trim()).filter((s) => /[a-z\d]/.test(s));
}

/* ---------- Words that carry nothing ---------- */

const EMPTY = new Set('§ a an the this that my me it its of to for from in on at by be is are as with so too want need like please us video clip part parts bit bits section piece portion stretch s thing whole i you we can'.split(' '));
/** Whether every word is one of these, or one that carries nothing. */
const only = (words: string, known: RegExp): boolean => words.split(/[^\p{L}\p{N}%.§']+/u).every((w) => !w || EMPTY.has(w) || known.test(w));
const any = (words: string): RegExp => new RegExp(`^(?:${words})$`);

const CUT = 'quit|cut|trim|trimmed|remove|removed|delete|deleted|take|taken|get|rid|drop|lose|throw|toss|chop|skip|snip|shave|ditch|erase|scrap|discard|eliminate|bin|yank|lop|axe|exclude|crop|nuke|zap';
const cuts = new RegExp(`\\b(?:${CUT.replace('|get|rid', '|get rid')})\\b`);
const CUT_WORDS = any(`${CUT}|should|must|has|needs|can|away|out|off|make|do|go|want|gone|be`);
const KEEP_WORDS = any('take|keep|kept|only|use|leave|save|show|let|have|want|make|down|just|be|play|stay|in|cut|trim');
const MUTE_WORDS = any('should|must|has|needs|there|mute|muted|silence|silent|quiet|silenced|no|without|off|out|remove|take|cut|quit|kill|turn|delete|lose|get|rid|drop|sound|sounds|audio|volume|noise|make|be|have|want|put|completely|totally|fully|all');
const UNMUTE_WORDS = any('unmute|unmuted|bring|turn|put|get|restore|back|on|sound|audio|again|want|have');
const SPEED_WORDS = any('third|quarter|right|should|must|has|needs|speed|speeds|sped|speeding|fast|faster|quick|quicker|quickly|slow|slower|slowly|slowed|slowing|motion|half|double|doubled|twice|triple|normal|regular|original|rate|up|down|make|play|plays|playing|run|runs|go|goes|times|x|more|put|be|get|turn|set|bit|little|lot|slightly|much|way|very|super|tad|%|velocity|\\d+(?:\\.\\d+)?(?:x|%)?|want|move|have');
const ZOOM_WORDS = any('zoom|zooms|zoomed|zooming|add|put|do|make|punch|closer|in|into|close|up|please|bit|little|lot|slightly|have|want|get|go');
const MONO_WORDS = any('only|just|grayscale|make|turn|put|be|have|want|go|set|color|colors|no|without|into|picture');
const TITLE_WORDS = any('title|titled|headline|heading|header|text|words|word|label|banner|sign|write|type|says|say|saying|reads|reading|read|call|called|named|add|put|show|make|set|display|insert|place|have|want|big|bold|large|screen|over|onto|up|top|bottom|middle|center|lower|upper|end|card|give|appear|appears|should|must|change|replace|update|edit|rename|new|there|saying|message|written|instead|and|stay|staying|visible|shown|just|only|top');
const COLORS = 'red|green|blue|yellow|pink|purple|orange|white|black|gold|golden|cyan|teal|lime|violet|gray|brown';

const PAUSING = /\b(?:pauses?|silences|silen(?:ce|t) (?:parts?|bits?|gaps?)|gaps?|dead (?:air|space)|quiet (?:parts?|bits?))\b/;
const much = (w: string): number => (/\b(?:a (?:bit|little|touch|tad)|slightly|bit)\b/.test(w) ? 0.6 : /\b(?:a lot|much|way|super|very|far)\b/.test(w) ? 1.8 : 1);

/* ---------- Too little to go on ---------- */

const press = (label: string, say = label.replace(/^./, (c) => c.toLowerCase())): Way => ({ label, say });
const WRONG = String.raw`(?:so |really |very |a bit |kind of |all |just |still |not )*(?:wrong|bad|weird|off|awful|terrible|horrible|right|good|great)`;
const NICE = 'good|better|nice|nicer|cool|cooler|great|amazing|awesome|pretty|prettier|professional|pro|pop|different';
/** Which look, for anything that only says it should be a better one. */
const WHICH_LOOK: Ask = { ask: 'Which way should the look go? Pick one, or say it, like “black and white”.', ways: [press('Brighter', 'make it brighter'), press('More vivid', 'more vivid colors'), press('Warmer', 'make it warmer'), press('Colder', 'make it colder')], waits: {} };
/** One word, or a wish with no way to do it, and what it’s asked back. Doing something would be a guess. */
const VAGUE: readonly [string, Ask][] = [
  ['(?:(?:a (?:bit|little|lot)|much|way) )*(?:short|shorter|shorten|tight|tighter|tighten|too long|less long)', { ask: 'How should it get shorter?', ways: [press('Cut the pauses'), press('Cut the last 3 seconds'), press('Make it half as long')], waits: { n: 'shorter § s', part: 'cut §' } }],
  ['(?:trim|chop|snip|shave|cut)(?: (?:it|this|that|the (?:video|clip)))?(?: (?:there|down|off|up))?', { ask: 'Cut where? Say the seconds, like “cut 5 to 9” or “cut the last 3 seconds”.', ways: [press('The first 3 seconds', 'cut the first 3 seconds'), press('The last 3 seconds', 'cut the last 3 seconds'), press('The pauses', 'cut the pauses')], waits: { n: 'cut § seconds', part: 'cut §' } }],
  ['(?:(?:add|do|make) )?(?:an? |the )?fades?(?: (?:it|this|effect))?', { ask: 'Fade in, fade out, or both?', ways: [press('In at the start', 'fade in'), press('Out at the end', 'fade out'), press('Both', 'fade in and out')], waits: {} }],
  ['(?:(?:change|crop|fix|set|resize|reframe) )?(?:the |it |this |my )*(?:crop|shape|size|format|aspect|ratio|aspect ratio|frame|resize|reframe)(?: (?:it|this))?|crop(?: (?:it|this))?', { ask: 'Which shape?', ways: [press('Tall', 'make it vertical'), press('Square', 'make it square'), press('Wide', 'make it wide'), press('Fill the screen')], waits: {} }],
  [`(?:(?:add|give it|give me|change|put on|put|try|use|pick|want|need) )?(?:an? |the |some |another |different |new |my |cool |nice |better |good |nicer |cooler )*(?:look|filter|colors?|color grad(?:e|ing)|grading|lighting|light|picture|vibe|aesthetic)s?(?: on(?: it)?| (?:${NICE}))?|(?:make|have) (?:it|this|the (?:video|clip|picture)) (?:look )?(?:a (?:bit|little|lot) |more |much |way |really )*(?:cool|cooler|pop|(?<=look )(?:${NICE}))|(?:fix|improve|sort(?: out)?|enhance|correct|adjust|edit) (?:up )?(?:the |my )?(?:colors?|color grad(?:e|ing)|lighting|light|look|picture)|(?:the |my )?(?:colors?|lighting|picture|look) (?:look|is|are|seems?|feels?) ${WRONG}`, WHICH_LOOK],
  ['(?:(?:add|put|give it|give me|want|try|use) )?(?:an? |some |the |cool |nice |more |any )*(?:effects?|fx|animations?)(?: (?:on|to|in) it)?', { ask: 'Which effect? Say one and when, like “flash at 5”, “snow” or “old film”.', ways: [press('Flash on the loudest moment'), press('Shake on the loudest moment'), press('Snow', 'add snow'), press('Old film', 'add old film')], waits: {} }],
  [`(?:the |my )?(?:sound|audio|volume)(?: (?:is|sounds?|seems?) ${WRONG})?|(?:it|this|the (?:video|clip)) sounds? ${WRONG}|(?:improve|better|bad|weird|change|adjust|enhance|clean up) (?:the |my )?(?:sound|audio|volume)|(?:whats|what is|something|theres something)(?: is)? (?:wrong|off|weird) with (?:the |my )?(?:sound|audio|volume)|make (?:it|the sound|the audio) sound (?:${NICE})`, { ask: 'What should change about the sound?', ways: [press('Louder', 'make it louder'), press('Quieter', 'make it quieter'), press('Even it out', 'even out the volume'), press('Mute it', 'mute the sound')], waits: {} }],
  [`make (?:it|this|the (?:video|clip)) (?:a (?:bit|little|lot) |much |way |more )*(?:good|nice|great|amazing|awesome)|(?:make (?:it|this|the (?:video|clip)) )?(?:a (?:bit|little|lot) |much |way |more )*(?:better|nicer|different|something else)|(?:improve|fix|change|edit|enhance|polish|adjust|tweak|sort|clean)(?: (?:it|this|that|the (?:video|clip|edit)|my (?:video|clip|edit)))?(?: up| out)?|do something(?: (?:cool|nice|good|fun|else|with it|to it))?|more|(?:whats|what is|something|somethings|theres something)(?: is| looks| feels)? (?:wrong|off|weird|missing)(?: with (?:it|this|the (?:video|clip|edit)))?|(?:it|this|the (?:video|clip|edit)|my (?:video|clip|edit)) (?:is|looks?|feels?|seems?) (?:so |really |a bit |kind of |all |just |still )*(?:wrong|bad|weird|off|not right|awful|terrible|ugly)`, { ask: 'What should change? Pick one, or say it, like “make it warmer”.', ways: [press('Cut the pauses'), press('Make it brighter'), press('Make it louder')], waits: {} }],
];
const MOMENT = /^(?:(?:add|do|make|put) )?(?:an? |the |some )?(?:(zoom)s?(?: (?:in|it|this|that|effect))*|(?<!\w )(flash|shake|glitch|freeze|boom|whoosh|ding|confetti|explosion)(?: (?:it|this|that|frame|effect|sound))*)$/;
function tooVague(w: string, at: number): Ask | null {
  const [, zoom, other] = MOMENT.exec(w) ?? [];
  const name = zoom ?? other;
  if (name) {
    const near = at > 0.05 ? press(`At ${secs(at)}, where the playhead is`, `${name} at ${Number(at.toFixed(2))} s`) : press('At the start', `${name} at the start`);
    return { ask: zoom ? 'Where should it zoom in? Say when, like “at 12”.' : `Where should the ${name} go? Say when, like “at 12”.`, ways: [press('On the loudest moment', `${name} on the loudest moment`), near], waits: { part: `${name} §` } };
  }
  const n = /^shorter (\d+(?:\.\d+)?) s$/.exec(w)?.[1];
  if (n) return { ask: `${secs(+n)} long, or ${secs(+n)} shorter?`, ways: [press(`${secs(+n)} long`, `make it ${n} seconds long`), press(`${secs(+n)} shorter`, `make it ${n} seconds shorter`)], waits: {} };
  return VAGUE.find(([words]) => any(words).test(w))?.[1] ?? null;
}

/* ---------- One clause ---------- */

/** What somebody wants left as it is. */
export function kept(words: string): Kept[] {
  const all: ReadonlyArray<readonly [RegExp, Kept]> = [
    [/\b(?:sounds?|audio|volume|voice|music|noise|mute|muting|muted|talking)\b/, 'sound'], [/\b(?:length|duration|long|short|shorten\w*|shorter|cut|cutting|trim|trimming|timing|remov\w+ (?:any\w*|it)|delet\w+ any\w*|los\w+ any\w*|footage)\b/, 'length'],
    [/\b(?:captions)\b/, 'captions'], [/\b(?:titles?|headline|text|words)\b/, 'title'], [/\b(?:colors?|look|brightness|filters?|tones?|grayscale|contrast)\b/, 'color'], [/\bzoom\w*\b/, 'zoom'],
    [/\b(?:frame|framing|shape|size|crop\w*|picture|image|format)\b/, 'frame'], [/\b(?:speed\w*|slow\w*|fast\w*|pace)\b/, 'speed'], [/\beffects?\b/, 'effects'],
  ];
  return all.filter(([re]) => re.test(words)).map(([, k]) => k);
}
const AS_IS = /\b(?:alone|as (?:it|they|that) (?:is|are|was|were)|as is|the same|the way (?:it|they) (?:is|are)|unchanged|untouched|intact|like (?:it|they) (?:is|are)|in place|where (?:it|they) (?:is|are)|sounding|normal)\b/;

function guard(w: string, over: Over, had: boolean): Omit<Extract<Step, { does: 'guard' }>, 'said' | 'over'> | null {
  const no = /^(?:dont|never|without|not|no need to|avoid)\b/.test(w);
  const holds = /^(?:(?:but|only) )?(?:keep|leave)\b/.test(w);
  if (no && /^(?:dont|never|without|avoid)(?: ever)? (?:touch|chang|mess|alter|affect|modif|edit|los|ruin|damag|mak)\w*\b/.test(w)) {
    const of = kept(w.replace(/^(?:dont|never|without|avoid) \w+/, ''));
    if (of.length || over.scopes.length || /\b(?:anything|everything|it|the rest)\b/.test(w)) return { does: 'guard', kept: of.length ? of : over.scopes.length ? [] : ['all'] };
  }
  if (no && /^(?:dont|never|without|avoid)(?: ever)? (?:cut|trim|remov|delet|shorten|tak|los)\w*(?: out| away| off)?(?: (?:anything|any|any of it|it|of it|the video|the clip|any part|parts|anything out|any footage|footage|me|out|from it|from the clip))*$/.test(w)) return { does: 'guard', kept: ['length'] };
  if (no && /^(?:dont|never|without|avoid)(?: ever)? (?:mut|silenc)\w*(?: (?:it|anything|the sound|the audio|the video|the clip|any of it|the rest|that))*$/.test(w)) return { does: 'guard', kept: ['sound'] };
  if (no && /^(?:dont|never|without|avoid)(?: ever)? (?:speed|slow|zoom|crop)\w*(?: (?:it|in|up|down|anything|the video|the clip|at all))*$/.test(w)) return { does: 'guard', kept: kept(w) };
  if (no && /^(?:dont|never|without|avoid) (?:add|put|us|writ)\w*(?: (?:any|a|more|some|extra))* (?:captions|text|titles?|zooms?|effects?|words|music|sound effects?|filters?)$/.test(w)) return { does: 'guard', kept: /text|words/.test(w) ? ['title', 'captions'] : kept(w) };
  if (no && over.scopes.length && !over.except && /^(?:dont|never|without)(?: ever)? (?:cut|trim|remov|delet|los|tak)\w*(?: out| off)? §$/.test(w)) return { does: 'guard', kept: ['length'], part: true };
  // “Leave the title alone”, “keep the colors as they are”, and “keep the captions” beside something else to do.
  // “Make it shorter but keep everything”
  if (had && /^(?:keep|leave) (?:it all|§|everything|all)(?: in| there)?$/.test(w) && over.scopes.every((s) => s.k === 'all') && !over.except) return { does: 'guard', kept: ['length'] };
  // “Brighter, but not warmer”
  if (/^not (?:too |so |that |very |as |any |more |overly )*(?:warm|cold|cool|dark|bright|vivid|colorful|contrasty|moody|gray|dull|pale|loud|quiet|fast|slow|long|short|big|small|zoomed|shaky|blurry)(?:er|mer|der|ger)?(?: in)?$/.test(w)) return { does: 'guard', kept: [] };
  if (/^not (?:the |my |any |its )?(?:sound|audio|music|captions|title|colors?|zooms?|speed|frame)$/.test(w)) return { does: 'guard', kept: kept(w) };
  if (holds && !over.scopes.length && !PAUSING.test(w)) {
    const of = kept(w);
    if (of.length && (AS_IS.test(w) || (had && only(w, any('keep|leave|captions|titles?|headline|text|sound|audio|music|voice|colors?|zooms?|cuts?|trims?|length|speed|effects?|same|on|there|still|picture|frame|shape|any|all|look|filter'))))) return { does: 'guard', kept: of };
  }
  if ((holds && AS_IS.test(w) || /^not\b/.test(w)) && over.scopes.length && only(w.replace(AS_IS, ' '), any('keep|leave|not|just|only|cut|touch|sound|speed|mute'))) return { does: 'guard', kept: kept(w) };
  return null;
}

const PART_OF: Record<string, number> = { half: 0.5, third: 1 / 3, quarter: 0.25 };
/** How fast: “2x”, “half speed”, “25% faster”, “slow it down by 50%”, “twice as slow”. */
export function rateOf(w: string): { rate: number; now: boolean; much?: true } | null {
  const slow = /\bslow\w*\b/.test(w);
  const fast = /\b(?:fast\w*|quick\w*|speed(?:ing)?(?: §| it| this| that| up)* ?up|sped|speed up)\b/.test(w);
  const pct = /(\d+(?:\.\d+)?)%/.exec(w);
  const by = /\b(\d+(?:\.\d+)?) ?(?:x|times)\b|\bx ?(\d+(?:\.\d+)?)\b/.exec(w);
  if (/\b(?:normal|regular|original) (?:speed|rate)\b|\bspeed (?:back )?(?:to )?(?:normal|regular)\b/.test(w)) return { rate: 1, now: false };
  // “Speed it up 1.75”
  const plainly = /\b(?:speed|slow|sped|faster|slower|up|down)(?: (?:it|this|that|up|down|by|to|at))* (\d\.\d+|\d)$/.exec(w);
  if (plainly && (/\./.test(plainly[1]) || (/\b(?:up|down|by|slower|faster) \d$/.test(w)))) { const n = Number(plainly[1]); if (n > 0) return { rate: slow && n > 1 ? 1 / n : n, now: false }; }
  if (by) { const n = Number(by[1] ?? by[2]); return { rate: slow && n > 1 ? 1 / n : n, now: false }; }
  if (pct) { const n = Number(pct[1]) / 100; return /\b(?:to|at)\b/.test(w) || (!slow && !fast) ? { rate: n, now: false } : { rate: slow ? 1 - n : 1 + n, now: true }; }
  if (/\btriple\b/.test(w)) return { rate: 3, now: false };
  // “A third faster” is from what it is. “A quarter speed” is the speed.
  const share = /\b(half|third|quarter)\b(?: (?:as|again|of|the))* ?(faster|slower)?/.exec(w);
  if (share && (share[2] || share[1] !== 'half')) { const n = PART_OF[share[1]]; return share[2] ? { rate: Number((share[2] === 'slower' ? 1 - n : 1 + n).toFixed(2)), now: true } : { rate: Number(n.toFixed(2)), now: false }; }
  if (/\bhalf\b/.test(w) || (slow && /\b(?:twice|double)\b/.test(w))) return { rate: 0.5, now: false };
  if (/\b(?:twice|double\w*)\b/.test(w)) return { rate: 2, now: false };
  if (slow && fast) return null;
  if (/\bslow(?:ed)? motion\b/.test(w)) return { rate: 0.5, now: false };
  if (slow) return { rate: Number((1 - 0.25 * Math.min(2, much(w))).toFixed(2)), now: true, much: true };
  return fast ? { rate: Number((1 + 0.25 * much(w)).toFixed(2)), now: true, much: true } : null;
}

const NTH: ReadonlyArray<readonly [RegExp, number]> = [[/\b(?:first|1st) (?:one|title|text|headline|zoom)\b/, 0], [/\b(?:second|2nd) (?:one|title|text|headline|zoom)\b/, 1], [/\b(?:third|3rd) (?:one|title|text|zoom)\b/, 2], [/\blast (?:one|title|text|headline|zoom)\b/, -1]];
function whichOf(w: string, over: Over, quote?: string): Which {
  const nth = NTH.find(([re]) => re.test(w))?.[1];
  const s = over.scopes[0];
  return {
    ...(quote ? { words: quote } : {}), ...(nth !== undefined ? { nth } : {}),
    ...(s?.k === 'at' ? { at: s.a } : s?.k === 'range' ? { at: (s.a + s.b) / 2 } : s?.k === 'start' ? { nth: 0 } : s?.k === 'end' ? { nth: -1 } : {}),
    ...(/\b(?:all|both|every|each|any|titles|zooms|texts)\b/.test(w) && !/\bone of\b/.test(w) ? { every: true as const } : {}), ...(/\bone of\b/.test(w) ? { some: true as const } : {}),
  };
}

/** Words after “zoom in on the …” that mean a moment, an amount or the whole picture. Anything else names a thing to find. */
const NOT_A_THING = /^(?:it|this|that|these|those|there|here|now|§|\d.*|loud\w*|noisiest|big\w*|best|good|funn\w+|cool|key|main|important|exciting|high\w*|action|moments?|parts?|bits?|points?|spots?|times?|clips?|video|sections?|second|seconds|minutes?|beats?|drops?|music|sound|laughs?|screams?|shouts?|hits?|kills?|impacts?|punch\w*|start|beginning|intro|opening|end|ending|outro|finish|first|last|third|next|middle|center|halfway|half|playhead|cursor|whole|full|entire|every\w*|each|all|both|max\w*|more|most|less|least|a|little|bit|lot|tiny|same|other|one|ones|two|three|slow\w*|fast\w*|quick\w*|smooth\w*|gradual\w*|captions?|titles?|text|words?|headline|zooms?|cuts?|pauses?|quiet\w*|silen\w+|and|then|but|please)$/;
const LITTLE = /^(?:my|his|her|their|our|your|the|a|an|very|really|just|only|some|any|where|when)$/;
function namesAThing(w: string): boolean {
  for (const m of w.matchAll(/\b(?:on|onto|into|to|at) ((?:\S+ ?){1,6})/g)) {
    const rest = m[1].trim().split(' ');
    let i = 0;
    while (i < rest.length && (LITTLE.test(rest[i]) || /^(?:this|that)$/.test(rest[i]) && rest[i + 1])) i++;
    // “Zoom on her” and “on my” name somebody even with nothing after.
    const thing = rest[i] ?? (/^(?:her|his|my|their|our)$/.test(rest[0]) ? rest[0] : '');
    if (thing && !NOT_A_THING.test(thing)) return true;
  }
  return false;
}

const hushes = (w: string): boolean => /\bmut(?:e|ed)\b|\bsilenced?\b/.test(w) && !cuts.test(w) && only(w, MUTE_WORDS);
const MOVING = 'It can’t move parts around by typing. Drag them into order on the timeline: split first with S, then drag.';
const TURN = /\b(earlier|later|sooner)\b/;
/** Reads one clause. `had` says that something else to do came before it. */
function read(clause: string, quotes: readonly string[], at: number, had: boolean): Step {
  const typed = plainWords(clause);
  // “Speed it up from 20”, “black and white from 10”: from there to the end.
  const on = /\bfrom (\d+(?:\.\d+)?)(?: s)?$/.exec(typed);
  const plain = on && !/\b(?:start|begin|end|stop|take|zoom|fade|titles?|headline|text)\w*\b/.test(typed) && !/\bqq[a-z]\b/.test(typed) && /\b(?:speed\w*|sped|slow\w*|fast\w*|quick\w*|mut\w+|silen\w+|sound|audio|grayscale|motion|keep|\d+(?:\.\d+)?x)\b/.test(typed) ? typed.replace(on[0], `from ${on[1]} s to the end`) : typed;
  if (on && /^(?:cut|trim|delete|remove)(?: (?:it|this|the (?:video|clip)))? from \S+(?: s)?$/.test(typed)) return { said: clause, over: { scopes: [], except: false, lasting: null }, does: 'ask', ask: 'Which part should go?', ways: [{ label: `Everything after ${secs(+on[1])}`, say: `cut everything after ${on[1]} s` }, { label: `Everything before ${secs(+on[1])}`, say: `cut everything before ${on[1]} s` }], waits: { n: `cut from ${on[1]} s for § s`, part: 'cut §' } };
  const { scopes, except, within, lasting, rest: w } = readScopes(plain, at);
  const over: Over = { scopes, except, lasting };
  const step = <T extends object>(more: T) => ({ said: clause, over, ...more }) as unknown as Step;
  const ask = (text: string, ways?: Way[], waits?: Waits): Step => step({ does: 'ask', ask: text, ...(ways?.length ? { ways } : {}), ...(waits ? { waits } : {}) });
  const timed = scopes.length > 0;
  /** “Slow the ending down” doesn’t say how much of it. */
  const vague = !except && lasting === null ? scopes.find((s) => s.k === 'start' || s.k === 'end') : undefined;
  const loose = vague && scopes.length === 1 ? vague.k : null;
  const howMuch = (does = w): Step => {
    const side = vague?.k === 'end' ? 'last' : 'first';
    const put = (part: string) => does.replace(TAGS, ' ').replace('§', scopes.map((s) => (s === vague ? part : scopeText(s))).join(' and '));
    return ask(`How much of the ${vague?.k}?`, [2, 4, 6].map((n) => ({ label: `The ${side} ${n} seconds`, say: put(`the ${side} ${n} seconds`) })), { n: put(`the ${side} § seconds`), part: put('§') });
  };
  const tags = [...w.matchAll(TAGS)].map((m) => quotes[m[1].charCodeAt(0) - 97]);
  const bare = w.replace(TAGS, ' ').replace(/\s+/g, ' ').trim();
  const unclear = had || timed || except || lasting !== null || tags.length ? null : tooVague(w, at);
  if (unclear) return step({ does: 'ask', ...unclear });

  // A condition, or something to do over and over, changes the meaning of everything beside it.
  if (/\b(?:unless|whenever|in case)\b|\bif (?!(?:you|u) (?:can|could|please|want|like|dont mind)\b|possible\b|it is possible\b|thats ok\b)/.test(plain) && !/^(?:will|would|can|could|does|do|is|what)\b/.test(plain)) return ask('It can’t decide that by itself. Say what to do, and to which seconds, like “cut 5 to 9”.');
  if (/\bevery (?:other|second|third|few|\d+)\b|\b(?:each|every) time\b|\bone after another\b|\brandom\w*\b/.test(plain) && !tags.length) return ask('It can’t repeat a change by itself. Say each place, like “at 4, 8 and 12”.');
  if (timed && /\b(?:twice|two times|again and again)$/.test(w) && (/\bmotion\b/.test(w) || !/\b(?:as|speed|play|fast\w*|slow\w*)\b/.test(w))) return ask('It does a change once. Say each place, like “at 4 and 12”.');
  if (within) return ask('It can’t leave out part of a part in one go. Say the seconds that are left, like “from 1 to 5”.');
  const safe = guard(w, over, had);
  // “I don’t want it silent” says how not to do something else.
  if (/^(?:no|not|dont (?:make|have|turn|get|put)) (?:it|this|that|the (?:video|clip|sound|picture)) (?:to be |to go |all |too |so |completely |totally )*(?!off\b|on\b|in\b|at\b)\S+$/.test(w) && !timed && !tags.length) return step({ does: 'guard', kept: [] });
  if (safe) return step(safe.kept[0] === 'length' && scopes.every((s) => s.k === 'all') ? { ...safe, over: { scopes: [], except: false, lasting: null } } : safe);
  if (scopes.length > 1 && !except && /\b(?:half|third|quarter|middle|start|end|beginning|rest) (?:of|in|from) (?:the )?(?:first|last|middle) \d/.test(plain)) return ask('It can’t work out a part of a part. Say the seconds, like “from 0 to 5”.');
  if (/^(?:do (?:it|that|this) )?again$/.test(w)) return ask('Do what again? Say it with where, like “mute 20 to 22”.');
  const no = /\b(?:dont|never|not|stop)\b/.test(w);
  const about = /\b(?:titles?|headline|heading|header|text|texts)\b/.test(w);

  /* Words on the screen */
  if (tags.length && !/\bcaptions\b/.test(w) && !no) {
    const [words, to] = tags;
    if (!to && about && /\b(?:reword|rewrite|change|fix|edit|update|correct)\b/.test(bare) && !/\b(?:to|into|say|read)\b/.test(bare) && only(bare, any('reword|rewrite|change|fix|edit|update|correct|titles?|headline|text|words?|wording|says|called'))) return step({ does: 'retitle', which: { words }, words: '' });
    if (to && /\b(?:change|replace|rename|swap|edit)\b/.test(w) && only(bare, any('change|replace|rename|swap|edit|title|titles|headline|text|word|words|into|with'))) return step({ does: 'retitle', which: { words }, words: to });
    if (tags.length > 1) return step({ does: 'match' });
    if (/\b(?:remove|delete|lose|hide|drop|clear|erase|without|get rid|take)\b/.test(w)) return only(bare, any(`${CUT}|away|out|off|hide|clear|titles?|headline|text|word|words|says|saying|called|which|one`)) ? step({ does: 'untitle', which: whichOf(w, over, words) }) : step({ does: 'match' });
    // “Make the “GG” title longer” is about one that is there.
    const has = /\b(?:title|headline|text)\b/.test(bare) && /^(?:make|let|keep|have|move|shift|show|start)\b/.test(bare);
    if (has && /\b(?:longer|shorter)\b/.test(bare)) { const by = lasting ?? 1; return step({ does: 'holdTitle', which: whichOf(w, over, words), by: /\bshorter\b/.test(bare) ? -by : by }); }
    // “Move the title “GO” to 12”, which its own help says to type.
    const goes = has && /^(?:move|shift|start|bring|put)\b/.test(bare) && only(bare, any('move|shift|start|bring|put|titles?|headline|text|to|at|\\d+(?:\\.\\d+)?')) ? scopes.length === 1 && scopes[0].k === 'at' ? scopes[0].a : scopes.length === 1 && scopes[0].k === 'start' ? 0 : timed ? null : Number(/\bto (\d+(?:\.\d+)?)(?: s)?$/.exec(bare)?.[1] ?? NaN) : null;
    if (goes !== null && !Number.isNaN(goes) && /^(?:move|shift|bring)\b/.test(bare)) return step({ does: 'moveTitle', which: whichOf(w, { ...over, scopes: [] }, words), to: goes });
    const up = has && /^(?:move|shift|bring)\b/.test(bare) && !timed ? /^(?:move|shift|bring)(?: (?:the|title|headline|text))+ (?:to|at|in|on)(?: the)? (top|bottom|middle|center)(?: of (?:the )?(?:screen|picture|video))?$/.exec(bare)?.[1] : undefined;
    if (up) return step({ does: 'placeTitle', which: whichOf(w, over, words), place: up === 'center' ? 'middle' : up });
    const paint = new RegExp(`\\b(?:in |with )?(?:big |bright |dark |light )*(${COLORS})(?: (?:letters|text|font|color))?\\b`).exec(bare);
    const size = /\b(?:small|tiny|smaller|huge|giant|massive|bigger|larger|\d+ (?:pt|px|points?))\b/.exec(bare);
    const style = /\b(?:with )?(?:an? )?(?:[a-z]+ )?(?:outline|shadow|border|glow|background|box|font)\b|\b(?:bold|italics?|underlined?|(?:in )?(?:all )?(?:caps|capitals))\b/.exec(bare);
    const moves = /\b(?:(?:that|which) )?(?:bounc(?:es?|ing)|shak(?:es?|ing)|pop(?:s|ping)|slid(?:es?|ing)|fad(?:es?|ing)|spin(?:s|ning)|glow(?:s|ing)|wiggl(?:es?|ing)|flash(?:es|ing)|moves|moving)(?: in| out| up| on| around)?\b/.exec(bare);
    const left = bare.replace(/^((?:change|replace|rename|edit|update) (?:the )?)(?:first|second|third|last)(?= (?:title|headline|text)\b)/, '$1').replace(style?.[0] ?? '§', ' ').replace(moves?.[0] ?? '§', ' ').replace(paint?.[0] ?? '§', ' ').replace(size?.[0] ?? '§', ' ').replace(/\b(?:text|letters|font|size)\b/g, ' ').replace(/\b(?:(?:top|bottom|upper|lower) )?(?:(?:left|right)(?: hand)?(?: side)? corner|corner|(?:left|right)(?: hand)?(?: side)?)\b/g, ' ');
    if (!only(left, TITLE_WORDS)) return step({ does: 'match' });
    const swap = /\b(?:change|replace|update|edit|rename|new)\b/.test(bare) || /\b(?:title|headline|text)\b.*\b(?:should|must) (?:say|read|be)\b|\bmake (?:the |my )?(?:title|headline|text) (?:say|read)\b/.test(bare);
    if (swap && /\b(?:change|replace|rename|swap)\b/.test(bare) && !about && !/\bit\b|\bthat\b/.test(bare)) return step({ does: 'match' });
    const place: Place | null = /\bend card\b/.test(bare) ? 'end' : /\b(?:bottom|lower)\b/.test(bare) ? 'bottom' : /\b(?:middle|center)\b/.test(bare) ? 'middle' : /\b(?:top|up top|upper)\b/.test(bare) ? 'top' : null;
    const cant = /\b(?:corner|left|right)\b/.test(bare) ? 'It can’t put a title in a corner or to one side. It can go at the top, in the middle or at the bottom.' : paint || size || style ? `It can’t change the ${[paint && 'color', size && 'size', style && 'style'].filter(Boolean).join(' or ')} of a title yet.` : moves ? 'It can’t make a title move yet.' : undefined;
    if (cant && !swap && /^(?:make|turn|change|set|color) (?:the |my )?(?:qq[a-z] )?(?:title|headline|text)\b/.test(w)) return ask(cant);
    if (except || scopes.length > 1) return ask('A title can be on for one stretch at a time. Say which, like “from 2 to 5”.');
    return step({ does: 'title', words, place, swap, ...(swap ? { which: whichOf(w, over) } : {}), ...(cant ? { cant } : {}) });
  }
  if (about && !/\bcaptions\b/.test(w) && !tags.length) {
    const amount = /\b(\d+(?:\.\d+)?) s\b/.exec(w);
    if (/\b(?:remove|delete|lose|hide|drop|clear|erase|no|without|get rid|take|dont|gone|off|away)\b/.test(w) && !except && only(w, any(`${CUT}|away|out|off|gone|hide|clear|no|without|dont|show|want|any|all|both|every|titles?|headline|heading|header|texts?|first|second|third|last|one|on|screen|same`))) return step({ does: 'untitle', which: whichOf(w, over) });
    const turn = TURN.exec(w)?.[1];
    if ((/\b(?:last|lasts|stay|stays|show|shown|longer|shorter|keep|hold|visible|on|up)\b/.test(w) || lasting !== null) && !turn && !/\b(?:remove|bigger|smaller|move)\b/.test(w)) {
      const words = any('titles?|headline|text|last|lasts|stay|stays|show|shown|longer|shorter|keep|hold|visible|on|up|make|for|more|less|bit|little|\\d+(?:\\.\\d+)?|first|second|third|last|one|both|all|every|extend|shorten|should|only');
      const all = lasting ?? (amount ? Number(amount[1]) : null);
      if (only(w, words) && !timed && /\b(?:longer|shorter|more|less)\b/.test(w)) return all === null ? step({ does: 'holdTitle', which: whichOf(w, over), by: /\b(?:shorter|less)\b/.test(w) ? -1 : 1 }) : step({ does: 'holdTitle', which: whichOf(w, over), by: /\b(?:shorter|less)\b/.test(w) ? -all : all });
      if (only(w, words) && all !== null && !timed) return step({ does: 'holdTitle', which: whichOf(w, over), to: all });
    }
    if (/\b(?:move|shift|start|starts|show|put|make|delay|appear|appears|come|bring|push)\b/.test(w) && only(w, any('titles?|headline|text|move|shift|start|starts|show|put|make|delay|appear|appears|come|bring|push|later|earlier|sooner|bit|little|\\d+(?:\\.\\d+)?|up|back|first|second|third|last|one|both|all|every'))) {
      if (turn || /\bdelay\b/.test(w)) { const n = lasting ?? (amount ? Number(amount[1]) : 1); return step({ does: 'moveTitle', which: whichOf(w, { ...over, scopes: [] }), by: turn === 'earlier' || turn === 'sooner' ? -n : n }); }
      if (scopes[0]?.k === 'at' || scopes[0]?.k === 'start') return step({ does: 'moveTitle', which: whichOf(w, { ...over, scopes: [] }), to: scopes[0].k === 'at' ? scopes[0].a : 0 });
      const to = /\bto (\d+(?:\.\d+)?)(?: s)?\b/.exec(w);
      if (to) return step({ does: 'moveTitle', which: whichOf(w, over), to: Number(to[1]) });
    }
    if (/\b(?:bigger|smaller|larger|huge|tiny|small|size|color|colored|bold|italic|font)\b/.test(w) || new RegExp(`\\b(?:${COLORS})\\b`).test(w)) return ask(`It can’t change the ${/size|bigger|smaller|larger|huge|tiny|small/.test(w) ? 'size' : /\bfont|bold|italic/.test(w) ? 'letters' : 'color'} of a title yet. It can change the words, the place and when it shows.`);
    // “Change the text”, “the title is wrong”
    if (!no && /\b(?:change|reword|rewrite|rename|fix|edit|update|correct|redo|wrong|incorrect|typo|misspelled|different)\b/.test(w) && only(w, any('change|reword|rewrite|rename|fix|edit|update|correct|redo|wrong|incorrect|typo|misspelled|different|titles?|headline|heading|header|texts?|words?|wording|spelling|first|second|third|last|one|there|says|say|has|have|what'))) return step({ does: 'retitle', which: whichOf(w, over), words: '' });
    if (/\b(?:swap|switch)\b/.test(w)) return ask('It can’t swap titles by itself. Say each one, like: move the title “GO” to 12.');
    // “Move the title to the bottom”, “only show the title for the first 3 seconds”
    const place = /\b(bottom|lower|middle|center|top|upper)\b/.exec(w)?.[1];
    if (place && !timed && /\b(?:move|put|place|shift|have|show|make|set|want|keep|leave|at|to)\b/.test(w) && only(w, any('titles?|headline|text|keep|leave|move|put|place|shift|have|show|make|set|want|sit|go|be|bottom|lower|middle|center|top|upper|down|up|over|first|second|third|last|one|both|all|every|screen|instead'))) return step({ does: 'placeTitle', which: whichOf(w, over), place: /bottom|lower/.test(place) ? 'bottom' : /top|upper/.test(place) ? 'top' : 'middle' });
    if (scopes.length === 1 && !except && ['range', 'first', 'last', 'from', 'until', 'share'].includes(scopes[0].k) && only(w, any('titles?|headline|text|show|shown|keep|have|make|visible|only|just|on|up|move|put|display|should|appear|be|stay|leave|first|second|third|last|one'))) return step({ does: 'showTitle', which: whichOf(w, { ...over, scopes: [] }) });
    if (!no && only(w, TITLE_WORDS) && !/\b(?:on|off|up|down)$/.test(w)) return ask('What should it say? Put the words in quotes, like: title “Wait for it”.', [], { words: `title § ${[...scopes.map(scopeText), ...(lasting !== null ? [`for ${lasting} s`] : []), ...(place ? [`at the ${place}`] : [])].join(' ')}`.trim() });
    return step({ does: 'match' });
  }

  /* Moving parts about, and parts of the picture */
  if (!no && /^(?:swap|switch|reorder|rearrange|shuffle)\b/.test(w) && (timed || /\b(?:parts?|bits?|clips?|sections?|halves|order|first|last|start|end|§)\b/.test(w))) return ask(MOVING);
  if (!no && /^(?:move|put|bring|shift)\b/.test(w) && scopes.length > 1 && scopes.some((s) => ['range', 'first', 'last', 'share', 'middle'].includes(s.k)) && only(w, any('move|put|bring|shift|before|after|front|back|over|then'))) return ask(MOVING);
  if (!no && /^(?:split|slice)\b/.test(w) && timed && only(w, any('split|slice|two|half|make'))) return ask('It can’t split by typing. Put the playhead there and press S, or the Split button. To take a part out, say “cut 5 to 9”.');
  if (!no && !KEEP_SIDE.test(w) && !/\bcaptions?\b/.test(w) && cuts.test(w) && /\b(?:left|right|top|bottom) (?:and (?:left|right|top|bottom) )?(?:side|sides|edge|edges|half|part|corner|third)\b|\bsides\b/.test(w)) return ask('It can’t crop one side of the picture. It can fill the screen, and then you drag the picture to pick what shows.', [{ label: 'Fill the screen', say: 'fill the screen' }]);
  if (!no && timed && /\bblur\w*\b/.test(w) && only(w, any('blur|blurred|blurry|make|out|everything|picture|screen'))) return ask(`It can’t blur a part of the video. The nearest is a start out of focus that clears${scopes[0].k === 'range' || scopes[0].k === 'at' ? `: say “come into focus at ${scopes[0].a}”` : ', called “come into focus”'}.`);
  // With a time it knows when, not where, so the change still waits for a yes to the middle.
  if (!no && /\bzoom\w*\b/.test(w) && namesAThing(w)) {
    const when = scopes.filter((s) => s.k === 'range' || s.k === 'at' || s.k === 'loud');
    const slow = /\bslow\w*|\bsmooth\w*|\bgradual\w*/.test(w) ? 'slowly ' : '';
    if (when.length) { const said = when.map(scopeText).join(' and '); return ask('It can’t find that in the picture by itself, so nothing has changed. It can zoom into the middle instead.', [{ label: `Zoom into the middle ${said}`, say: `${slow}zoom in ${said}` }]); }
    return ask('It can’t find that in the picture by itself. It can zoom into the middle: say when, like “zoom at 12”.', [{ label: `Zoom at ${secs(at)}, where the playhead is`, say: `${slow}zoom at ${at} s` }]);
  }

  if (!no && !except && !/\bexcept\b/.test(typed) && /\b(?:mut(?:e|ed)|silenced?|remove|take|turn|cut)\b/.test(w) && only(w, any('mute|muted|silence|silenced|remove|take|turn|cut|out|off|down|my|voice|mic|microphone|talking|speech|vocals')) && /\b(?:voice|mic|microphone|talking|speech|vocals)\b/.test(w)) return ask('Your voice and the rest of the clip are one sound, so one can’t go without the other. It can mute the clip’s own sound. Music you added keeps playing.', [{ label: 'Mute the clip’s sound', say: `mute ${timed ? scopes.map(scopeText).join(' and ') : 'the sound'}` }]);
  /* One pause of several */
  if (!no && !tags.length && timed && scopes.every((s) => s.k === 'gap') && !except) {
    if (cuts.test(w) && only(w, CUT_WORDS)) return step({ does: 'cut' });
    if (hushes(w)) return step({ does: 'mute' });
  }
  // “Mute the scream” is asked back with the seconds it would take.
  if (!no && !tags.length && !except && scopes.length === 1 && scopes[0].k === 'loud') {
    if (cuts.test(w) && only(w, CUT_WORDS)) return step({ does: 'cut' });
    if (hushes(w)) return step({ does: 'mute' });
  }
  // Moving about is done on the seek bar. Only “skip to 9” could be an edit.
  const go = /^(?:rewind|go|jump|skip|scroll|seek|scrub|fast forward|play)(?: (?:it|back|ahead|forward|on|over|again))* (?:to|from|at) (?:(?:the )?(start|beginning|end)|(\d+(?:\.\d+)?)(?: s)?)$/.exec(plain);
  if (go) return go[2] && !/^(?:rewind|scroll|seek|scrub)/.test(plain) ? ask(`Should the video start at ${secs(Number(go[2]))}? To look at that moment, drag the bar under the picture.`, [{ label: `Start at ${secs(Number(go[2]))}`, say: `start at ${go[2]} seconds` }]) : ask('Typing changes the video. To look at a moment, drag the bar under the picture.');
  // “Another font” is the next one, and “i don’t like the font” leaves it open. Captions are the only words with a choice of fonts.
  if (!no && /\bfonts?\b/.test(w) && !timed && !about && !/\bcaptions?\b/.test(w) && !/\b(?:different|another|other|new|next|change|switch|swap)\b/.test(w) && !CAPTION_FONTS.some((f) => w.includes(f.name.toLowerCase()))) return ask('Which font for the captions?', CAPTION_FONTS.map((f) => press(f.name, `use the ${f.name.toLowerCase()} font for the captions`)));
  if (!no && /^(?:stabili[sz]e|steady|deshake|smooth out)\b/.test(w)) return ask('It can’t steady shaky footage.');
  // “Cut to 17” could be a time or a length.
  const to = /^(?:cut|trim|skip)(?: (?:it|this|the (?:video|clip)))? to (\d+(?:\.\d+)?)$/.exec(w)?.[1] ?? /^make (?:it|this|the (?:video|clip)) (\d+(?:\.\d+)?)$/.exec(w)?.[1];
  if (to) return ask(`Is ${to} how long it should be, or where it should start?`, [{ label: `Make it ${to} seconds long`, say: `make it ${to} seconds long` }, { label: `Start at ${to} seconds`, say: `start at ${to} seconds` }]);

  const more = /^(?:(?:make|have) (?:(?:it|this|that|the (?:video|clip)) )?)?(\d+(?:\.\d+)?) s longer$/.exec(plain)?.[1] ?? (/^(?:(?:make|have) (?:it|this|that|the (?:video|clip)) )?a second longer$/.test(plain) ? '1' : null);
  if (more) return ask('It can’t add footage. A longer video comes from bringing back what was cut, or playing it slower.', [{ label: 'Bring back what was cut', say: 'bring back everything that was cut' }]);
  // “10 to 15 seconds long” is a length, not a part.
  if (scopes.length === 1 && scopes[0].k === 'range' && /^(?:(?:make|keep|cut|trim|get|want|it|this|the|video|clip|to|be|down|i|should|anywhere|somewhere) )*§ (?:long|in length|in total|total)$/.test(w)) { const { a, b } = scopes[0]; return ask('How long, exactly?', [a, b].map((n) => ({ label: secs(n), say: `make it ${n} seconds long` }))); }
  if (!timed && cuts.test(w) && PAUSING.test(w) && /\b(?:longer|over|more|bigger|shorter|under|less) (?:than )?/.test(w) && (lasting !== null || /\d/.test(w))) return ask('It can’t pick pauses by how long they are. It can cut all of them, or one you name, like “cut the pause at 9”.', [{ label: 'Cut all the pauses', say: 'cut the pauses' }]);
  /* A part with no size */
  if (!loose && vague && !no && scopes.length > 1 && /\b(?:bit|little|piece|some)(?: (?:of|off|from|at))?(?: the)? §/.test(w)) return howMuch(w.replace(/(?:\b(?:a|tiny|little|small|bit|piece|some|of|off|from|at|the) )*§.*§/, '§'));
  if (loose && /^(?:i|we) (?:really )?(?:hate|dislike|cant stand)\b/.test(w)) return howMuch('cut §');
  if (loose && cuts.test(w) && /\bonly\b.*\b(?:left|stays?|remains?)$/.test(w)) return howMuch('keep only §');
  const middle = !timed && !no && !tags.length && !about && /\bthe middle\b(?! of the (?:screen|picture|frame))/.test(w) && !/\bcaptions?\b/.test(w) && (cuts.test(w) || /\b(?:keep|only|mute\w*|silent|grayscale|(?:slow|fast|quick|speed)\w*|sped|motion|\d+(?:\.\d+)?x|double|half)\b/.test(w));
  const core = (part: string) => w.replace(/\b(?:in |from |of )?the middle(?: part| bit| section)?\b/, part);
  if (middle) return ask('How much of the middle?', ['the middle 4 seconds', 'the middle 8 seconds', 'the middle third'].map((part) => ({ label: part.replace(/^t/, 'T'), say: core(part) })), { n: core('the middle § seconds'), part: core('§') });
  const goal = /\b(?:down |back )?to (\d+(?:\.\d+)?)(?: s)?$/.exec(w);
  if (goal && loose && cuts.test(w) && /\b(?:intro|outro|opening|ending)\b/.test(plain)) return ask(`It can’t tell how long the ${loose === 'start' ? 'intro' : 'ending'} is now. How much should go?`, [2, 4, 6].map((n) => ({ label: `Cut the ${loose === 'start' ? 'first' : 'last'} ${n} seconds`, say: `cut the ${loose === 'start' ? 'first' : 'last'} ${n} seconds` })), { n: `cut the ${loose === 'start' ? 'first' : 'last'} § seconds`, part: 'cut §' });
  if (/^(?:get|getting|cut|jump|skip) (?:straight |right )?(?:in)?to the (?:point|action|good (?:part|bit|stuff))\b/.test(w)) return ask('How much of the start should go?', [...[2, 4, 6].map((n) => ({ label: `The first ${n} seconds`, say: `cut the first ${n} seconds` })), { label: 'Cut the pauses', say: 'cut the pauses' }], { n: 'cut the first § seconds', part: 'cut §' });
  const tenth = /^(?:cut|trim|remove|take|lose|shorten)(?: (?:it|the (?:video|clip)|this|off|out|by))* (\d+)%(?: (?:off|out|of (?:it|the (?:video|clip))))*$/.exec(w);
  if (tenth && Number(tenth[1]) < 100) return ask(`Take ${tenth[1]}% off where?`, [{ label: 'The start', say: `cut the first ${tenth[1]}%` }, { label: 'The end', say: `cut the last ${tenth[1]}%` }]);

  /* Pointing at something it can’t see */
  const which = (part: RegExp): Step => ask('Which part? Say the seconds, like “from 5 to 9”, or put the playhead on it and say “the next 3 seconds”.', [], { part: w.replace(part, '§') });
  const some = /\b(?:in |on |at )?(?:(?:a|an|some|one|another|the other|certain|any) (?:small |short |little |random |boring |other )?(?:part|section|piece|portion|moment|scene|bit(?= of))s?(?: of (?:it|the (?:video|clip)))?|some of (?:it|the (?:video|clip))|parts of (?:it|the (?:video|clip)))\b|^(?:mute|cut|remove|delete|silence|trim)(?: out)?(?: just)? (?:a (?:little )?bit|something|some|somewhere|a little)$/;
  if (!timed && !no && !about && some.test(w) && (/^(?:mute|cut|remove|delete|silence|trim)\b/.test(w) || /\b(?:zoom|speed|slow|fast|grayscale|play|blur|freeze|keep)\w*\b/.test(w))) return which(/^(?:mute|cut|remove|delete|silence|trim)(?: out)?(?: just)? (?:a (?:little )?bit|something|some|somewhere|a little)$/.test(w) ? /(?<=^\w+ ).*$/ : some);
  if (!timed && !no && /\b(?:this|that) (?:part|bit|section|piece|moment|scene|spot)\b/.test(w)) return which(/\b(?:in |on |at )?(?:this|that) (?:part|bit|section|piece|moment|scene|spot)\b/);
  if (!timed && !no && cuts.test(w) && /\b(?:boring|dull|bad|useless|unimportant|unnecessary|slow|worst|awkward|wrong|extra) (?:parts?|bits?|sections?|pieces?|stuff|moments?)\b/.test(w)) return ask('It can’t tell which part that is. Say the seconds, like “cut 5 to 9”, or cut the pauses.', [{ label: 'Cut the pauses', say: 'cut the pauses' }], { part: 'cut §' });
  const dull = /\b(?:the |that |this )?(?:boring|dull|bad|useless|slow|worst|awkward|wrong) (?:part|bit|section|piece|moment)\b/;
  if (!timed && !no && dull.test(w) && /\b(?:speed|fast\w*|slow(?:er|ly)|mute|zoom|grayscale|motion)\b/.test(w)) return ask('It can’t tell which part that is. Say the seconds, like “from 5 to 9”.', /\b(?:speed|fast)/.test(w) ? [{ label: 'The quiet parts', say: w.replace(dull, 'the quiet parts') }] : [], { part: w.replace(dull, '§') });
  // “Keep the good part”: only the person knows which one that is.
  if (!timed && !had && /^(?:(?:just|only) )*(?:keep|leave|use|save|show)(?: only| just)? (?:the |all the )?(?:good|best|main|fun|cool|interesting|important|key|right) (?:parts?|bits?|moments?|stuff|sections?)$/.test(w)) return ask('It can’t tell which part that is. Say the seconds, like “keep 5 to 9”.', [{ label: 'Around the loudest moment', say: 'keep only the loudest part' }], { part: 'keep only §' });
  // “The part where he falls” is something only a person can see.
  const seen = /\b(?:in |on |at |during )?the (?:part|bit|section|moment|scene|piece) (?:where|when|with|in which|that (?:has|shows)) (?!.*\bquiet parts?\b).+$/;
  if (!timed && !no && !about && seen.test(w) && !LOUD.test(w) && !PAUSING.test(w) && (cuts.test(w) || hushes(w.replace(seen, ' ')) || /\b(?:zoom|speed|slow|fast|grayscale|freeze|keep|motion)\w*\b/.test(w))) return ask('It can’t see or hear what happens in the clip, only what is loud or quiet. Which part? Say the seconds, like “from 5 to 9”.', [], { part: w.replace(seen, '§') });
  if (/\b(?:this|that|the) (?:part|bit|section|piece|moment|scene)\b/.test(w) && !timed && !/\bloud|quiet|silent|\bfirst|\blast/.test(plain) && only(w, any(`${CUT}|away|out|off|mute|faster|slower|slow|speed|up|down|fast|zoom|keep|only|quiet|quieter|louder`))) return which(/\b(?:this|that|the) (?:part|bit|section|piece|moment|scene)\b/);
  if (/^(?:cut|chop|trim|split)(?: (?:it|this|that|the (?:video|clip)))?(?: down)? (?:in|by|into) (?:half|two|halves)$/.test(w)) return ask('Half of it can go in a few ways. Which part should stay?', [{ label: 'The first half', say: 'keep the first half' }, { label: 'The second half', say: 'keep the second half' }, { label: 'The middle half', say: 'keep the middle half' }]);
  if (/^(?:delete|remove|move|change|fix|edit|drop|lose|erase|get rid of|do|take)(?: (?:it|this|that|them|one|something|away|out|off))*$/.test(w) && !timed) return ask(/^move/.test(w) ? 'Move what, and where? For example “move the title 2 seconds later” or “move the picture left”.' : `${/^(?:change|fix|edit|do)/.test(w) ? 'Change what?' : 'Remove what?'} For example “the title”, “the zooms”, “the last 3 seconds” or “the pauses”.`);

  /* Speed. “Cut” and “keep” words take it elsewhere. */
  const speedy = /\b(?:speed\w*|sped|fast\w*|slow\w*|quick\w*|velocity|\d+(?:\.\d+)?x|x\d)\b/.test(w) || /\b\d+(?:\.\d+)? times (?:fast|slow)/.test(w);
  if (speedy && /\bso (?:that )?(?:it|the (?:video|clip))\b.*\d/.test(plain)) return ask('It can’t work out a speed from a length. Say the speed, like “1.5x”.');
  if (speedy && !no && !PAUSING.test(plain) && !/\b(?:too|feels?|looks?) (?:\w+ )?(?:slow|fast)\b|\bfast forward\b/.test(w) && only(w, SPEED_WORDS)) {
    const rate = rateOf(w);
    if (/\bto \d+(?:\.\d+)?$/.test(w) && !/\bto [0-4]\.\d+$/.test(w)) return ask('Is that number a speed or a time? Say it like “half speed”, “2x” or “from 5 to 10”.');
    if (rate?.much && /\d/.test(w)) return ask('Is that number a speed or a time? Say it like “half speed”, “2x” or “from 5 to 10”.');
    if (rate && vague) return howMuch();
    if (rate && !(/\bslow motion\b/.test(w) && !timed) && !scopes.some((s) => s.k === 'loud')) return step({ does: 'speed', ...rate });
    if (!rate && timed) return ask('How fast? Try “2x” or “half speed”.', [], { rate: `play it at § speed ${scopes.map(scopeText).join(' and ')}` });
  }

  /* Sound off and on */
  if (/^no (?:more )?mut(?:e|ing)$/.test(w)) return step({ does: 'unmute' });
  if (/\bunmut\w*\b|\b(?:sound|audio)\b.*\b(?:back|on)\b/.test(w) && !no && only(w, UNMUTE_WORDS)) return step({ does: 'unmute' });
  const hush = (/\bmut(?:e|ed)\b|\bsilenced?\b|\bsilent\b/.test(w) && !cuts.test(w)) || (/\b(?:sound|audio|volume)\b/.test(w) && /\b(?:no|without|off|out|remove|take|cut|quit|kill|delete|lose|get rid|drop)\b/.test(w));
  if (hush && !no && only(w, MUTE_WORDS) && vague) return howMuch();
  if (hush && !no && only(w, MUTE_WORDS) && scopes.length === 1 && scopes[0].k === 'at') {
    const a = scopes[0].a;
    return ask(`Mute from ${secs(a)} for how long?`, [{ label: '1 second', say: `mute from ${a} s to ${a + 1} s` }, { label: '3 seconds', say: `mute from ${a} s to ${a + 3} s` }, { label: 'To the end', say: `mute from ${a} s to the end` }], { n: `mute from ${a} s for § s`, part: 'mute §' });
  }
  if (hush && !no && only(w, MUTE_WORDS) && !scopes.some((s) => s.k === 'loud')) return step({ does: 'mute' });
  if (/\b(?:sound|audio)\b/.test(w) && /\b(?:keep|only|leave)\b/.test(w) && timed && only(w, any('keep|only|leave|sound|audio|on|have|want|just'))) return step({ does: 'mute', over: { ...over, except: !except } });

  /* Black and white over part of it. All of it is a look. */
  if (/\bgrayscale\b/.test(w) && timed && !no && !scopes.some((s) => s.k === 'loud') && !(scopes[0].k === 'all' && !except) && only(w, MONO_WORDS)) return vague ? howMuch() : step({ does: 'mono' });

  /* Zooms */
  if (/\bzooms?\b/.test(w)) {
    // “Remove all the zooms except the last”, “keep only the first zoom”
    const spared = /^(?:remove|delete|lose|drop|take (?:out|off|away)|get rid of|clear) (?:all |every |the |of |my )*zooms? (?:except|but)(?: for)? the (first|second|third|last)(?: one| zoom)?$/.exec(typed)?.[1] ?? /^(?:only |just )?(?:keep|leave) (?:only |just )?the (first|second|third|last) zoom$/.exec(typed)?.[1];
    if (spared && (/^(?:remove|delete|lose|drop|take|get|clear)/.test(typed) || /\b(?:only|just)\b/.test(typed))) return step({ does: 'unzoom', over: { scopes: [], except: false, lasting: null }, which: { nth: { first: 0, second: 1, third: 2, last: -1 }[spared]!, others: true } });
    if (!no && /\b(?:longer|shorter|last|lasts)\b/.test(w) && !/\b(?:remove|delete|lose|drop|get rid|clear|take)\b/.test(w) && /^(?:make|let|have|keep)\b/.test(w)) return ask('It can’t change how long a zoom lasts by typing. On the timeline, drag its edge. Or say a new one with its times, like “zoom from 5 to 8”.');
    // “Move the zoom from 5 to 7”
    if (!no && /^(?:move|shift|delay)\b/.test(w)) {
      const [a, b] = scopes.length === 1 && scopes[0].k === 'range' ? [scopes[0].a, scopes[0].b] : [null, null];
      return ask('It can’t move a zoom by typing. It can take one away and add another.', a !== null && b !== null ? [{ label: `Take away the one at ${secs(a)}, zoom at ${secs(b)}`, say: `remove the zoom at ${a} s and zoom at ${b} s` }] : undefined);
    }
    if (/\b(?:remove|delete|lose|drop|no|without|get rid|take|clear|undo|dont)\b/.test(w) && !except && only(w, any(`${CUT}|away|out|clear|undo|no|without|dont|want|any|all|both|every|zooms?|zooming|first|second|third|last|one`))) return step({ does: 'unzoom', which: /\b(?:first|second|third|last|one|§)\b|§/.test(w) ? whichOf(w, over) : { every: true } });
    if (!no && timed && !/\bout\b/.test(w) && only(w, ZOOM_WORDS) && scopes.every((s) => ['at', 'range', 'first', 'last', 'middle', 'share'].includes(s.k))) return step({ does: 'zoom', size: much(w) });
  }

  /* Which part to have */
  if (!no && !PAUSING.test(plain) && !/\bcaptions?\b/.test(w)) {
    if (/\bfewsecs\b/.test(w) && only(w.replace(/\bfewsecs\b/, ' '), CUT_WORDS)) return ask('How many seconds, and from where? For example “cut the first 3 seconds”.', [], { n: 'cut § seconds', part: 'cut §' });
    const n = Number(/\b(\d+(?:\.\d+)?) s\b/.exec(w)?.[1] ?? NaN);
    const edge = /\b(start|begin|end|stop|finish)(?:s|es|ing|ning)?\b/.exec(plain)?.[1];
    // “Make it start 3 seconds later”, “end 4 seconds earlier”
    const turn = TURN.exec(w)?.[1];
    if (turn && edge && n && only(w, any('start|starts|begin|begins|end|ends|stop|stops|finish|make|later|earlier|sooner|have|want|let|\\d+(?:\\.\\d+)?'))) {
      const front = /start|begin/.test(edge);
      const less = front === (turn === 'later');
      return step({ does: less ? 'cut' : 'back', over: { scopes: [{ k: front ? 'first' : 'last', n }], except: false, lasting: null } });
    }
    // “Start at 4 seconds”, “that starts in 4 seconds”, “end at 20”
    const from = /\b(start|begin|end|stop|finish)(?:s|es|ing|ning)?\b/.exec(w)?.[1];
    if (from && timed && !except && scopes.length <= 2 && scopes.every((s) => s.k === 'at' || s.k === 'range') && only(w, any('start|starts|starting|begin|begins|beginning|end|ends|ending|stop|stops|finish|finishes|make|have|want|let|play|playing|should|it'))) {
      const [a, b] = scopes;
      if (a.k === 'range') return step({ does: 'keep' });
      if (a.k === 'at' && b?.k === 'at') return step({ does: 'keep', over: { scopes: [{ k: 'range', a: a.a, b: b.a }], except: false, lasting: null } });
      if (a.k === 'at' && !b) return step({ does: 'keep', over: { scopes: [/start|begin/.test(from) ? { k: 'from', a: a.a } : { k: 'until', b: a.a }], except: false, lasting: null }, shift: /start|begin/.test(from) ? 'start' : 'end' });
    }
    if (n && !timed && /\b(?:shorter|less long)\b|\b(?:shorten|cut|trim)\b.*\bby\b|^(?:cut|trim|take|remove|lose|delete|drop)(?: off| out)? \d+(?:\.\d+)? s(?: (?:off|out|of it|from it|of the video|of the clip|off it|off the clip|off the video))*$/.test(w) && only(w, any(`${CUT}|make|shorter|less|long|shorten|by|out|off|\\d+(?:\\.\\d+)?`))) {
      return ask(`Take ${secs(n)} off where?`, [{ label: 'The start', say: `cut the first ${n} seconds` }, { label: 'The end', say: `cut the last ${n} seconds` }], { part: 'cut §', long: n });
    }
    if (/\b(?:back|restore|undelete|uncut)\b/.test(w) && (timed || /\bcut\b/.test(w)) && only(w, any('put|bring|get|add|give|restore|undelete|uncut|back|want|again|in|have|cut|was|i|you|what'))) return timed || /\bthe cut$/.test(w) ? step({ does: 'back' }) : step({ does: 'match' });
    // “The clip should run from 6 to 20”
    if (timed && !except && /^(?:(?:should|must|has to|needs? to|to|just|only|make) )*(?:run|runs|go|goes|play|plays|last) (?:only |just )?§$/.test(w.replace(/\b(?:the |this |my )?(?:video|clip|it)\b/g, ' ').replace(/\s+/g, ' ').trim()) && scopes.every((s) => s.k === 'range') && /\b(?:should|must|has|needs?|only|just)\b/.test(clause)) return step({ does: 'keep' });
    if (timed) {
      // “Take only 5 to 15” keeps it. “Take out only 5 to 15” doesn’t.
      const cut = cuts.test(w) && !/\b(?:take only|only take|just take)\b(?!.*\b(?:out|off|away)\b)/.test(w);
      const hold = /\b(?:keep|only|use|leave|save|show|let|kept)\b/.test(w);
      const at0 = scopes.length === 1 && scopes[0].k === 'at' ? scopes[0].a : null;
      if (cut && at0 !== null && only(w, CUT_WORDS)) return ask(`Cut what at ${secs(at0)}?`, [{ label: `Everything before ${secs(at0)}`, say: `cut everything before ${at0} s` }, { label: `Everything after ${secs(at0)}`, say: `cut everything after ${at0} s` }], { n: `cut from ${at0} s for § s`, part: 'cut §' });
      // “Trim the start”
      if (cut && loose && !hold && only(w, any(`${CUT}|a|bit|little|tiny|some|just|away|out|off`))) return step({ does: 'cut' });
      if (scopes.some((s) => /oud$/.test(s.k) || (/start|end/.test(s.k) && !hold))) return step({ does: 'match' });
      if (cut && /\bto §|\bdown §/.test(w) && only(w, any(`${CUT}|down|to|only|just`)) && !/\bfrom §/.test(w)) return step({ does: 'keep' });
      if (/^trim(?: it| this| the (?:clip|video))? §$/.test(w) && scopes[0].k === 'range' && !except) return ask(`Cut out ${secs(scopes[0].a)} to ${secs(scopes[0].b)}, or keep only that?`, [{ label: 'Cut it out', say: `cut out ${scopes[0].a} s to ${scopes[0].b} s` }, { label: 'Keep only that', say: `keep only ${scopes[0].a} s to ${scopes[0].b} s` }]);
      if (cut && only(w, any(`${CUT}|away|out|off|make|do|go|only|gone|be|completely|just`)) && !/\b(?:keep|leave)\b/.test(w)) return step({ does: except ? 'keep' : 'cut', over: { ...over, except: false } });
      if (hold && only(w, KEEP_WORDS)) return scopes.every((s) => s.k === 'start' || s.k === 'end') ? step({ does: 'back' }) : step({ does: except ? 'cut' : 'keep', over: { ...over, except: false } });
    }
  }
  return step({ does: 'match' });
}

/* ---------- A whole request ---------- */

const WHY = /^(?:(?:the |this |my |that )?(?:video|clip|start|beginning|intro|end|ending|outro|rest|(?:(?:first|last|middle|whole|other) )?(?:part|bit|section|thing|one|half|few s))(?: there)? |it |this |that )?(?:it )?(?:(?:is|are|feels?|runs?|looks?|sounds?|gets?|drags?) )?(?:just |a bit |kind of |so |really |very |way |much |far |pretty )*(?:too (?:much )?(?:long|slow|boring|dark|loud|quiet)|boring|dull|bad|useless|pointless|awkward|empty|annoying|dead)$/;
/** A thing with no word for what to do with it, and a look or a speed with no word for where. */
const THING = /^(?:(?:the|my|any|all|every|its|also) )*(?:titles?|headline|text|captions|music|song|zooms?|effects?|stickers?|sounds?|audio|colors?)(?: too| as well)?$/;
const LIKE_THIS = /^(?:also |a (?:bit|little) |much |way |really |very )*(?:slow|slower|fast|faster|quick|quicker|quiet|quieter|loud|louder|dark|darker|bright|brighter|warm|warmer|cold|colder|muted?|silent|grayscale|(?:in )?slow motion|half speed|double speed|\d+(?:\.\d+)?x)(?: too| as well)?$/;
/** What is left of “5 to 9 is too quiet” once its time is out. */
const WHY_PART = /^§ (?:(?:is|are|feels?|looks?|sounds?|drags?) )(?:just |a bit |kind of |so |really |very |way |much |far |pretty )*(?:too )?(?:long|slow|boring|dark|loud|quiet|dull|bad|useless|awkward|empty|annoying|fast)$|^§ (?:really |do |does |all )*(?:matters?|counts?)$/;
/** “Black and white from 0 to 8, color after that” says that the rest stays. */
const BACK_TO = /^(?:(?:go|goes|going|back|return|returns|to|in|the|full|with) )*(?:normal|regular|usual|color|as it (?:is|was)|untouched|unchanged)(?: (?:speed|sound|color|again|after|afterwards|that|for|the|rest|§|from|there|on))*$/;
/** “Mute the first 5 seconds, then bring the sound back” */
const SOUND_BACK = /^(?:(?:bring|turn|put|get|have) )?(?:the )?(?:sound|audio|it)(?: (?:comes?|goes|is|back|on|again))+$|^(?:bring|turn|put) back (?:on )?(?:the )?(?:sound|audio)$|^unmute(?: (?:it|again))*$/;
const UNSURE = /^(?:(?:but|though) )?(?:i |im |am |i am |we )*(?:not (?:really )?sure|dont (?:really )?know|no idea|have no idea|unsure|cant decide)\b/;
const NOTHING = /^(?:please|thanks?(?: you)?|thank you|(?:so|very) much|a lot|in advance|ok(?:ay)?|hey|hi|hello|cheers|yes|no|nope|nah|well|so|now|§)*$/;
/** The same request with quotes round the words for the screen. */
function wordsMarked(text: string): string {
  const marked = text.replace(/[«„]\s*([^«»„“”"]*?)\s*[»“”"]/g, '“$1”');
  // “Mute 10 to 12 and add title WOW at 20”: the words of a title further on are found from where it starts.
  const further = /(?:[,;.]|\b(?:and|then))\s+(?=(?:(?:then|also|please|and)\s+)*(?:(?:add|put|set|write)\s+)?(?:an?\s+|the\s+)?(?:title|headline)\s)/i.exec(marked);
  const from = further && !/["“]/.test(marked) ? further.index + further[0].length : 0;
  return from ? marked.slice(0, from) + quoteWords(marked.slice(from)) : quoteWords(marked);
}

const NUM = String.raw`(?:\d[\d:.]*|one|two|three|four|five|six|seven|eight|nine|ten)`;
const SEC = String.raw`\s*(?:s|secs?|seconds?)\b`;
const TO = String.raw`\s*(?:to|until|till|-|–)\s*`;
/** What can come after a title’s words and isn’t one of them: when, where and how it shows. */
const TAIL = new RegExp(String.raw`(?:,|\s(?:but|and))?\s+(?:${[
  `for (?:about |just |only |like )?(?:${NUM}${SEC}|(?:a )?(?:few|couple(?: of)?) sec(?:ond)?s|(?:a|half a|one) sec(?:ond)?)`,
  String.raw`(?:for |during |over |in |on )?(?:the|this) (?:whole|entire|full) (?:video|clip|thing|time)`,
  `(?:only |just )?(?:for|during|over|in|on) the (?:first|last|opening) ${NUM}(?:${SEC})?`,
  `(?:right |starting |starts )?(?:at|from|after|around) ${NUM}(?:${SEC})?(?:${TO}${NUM}(?:${SEC})?)?`,
  `(?:from |between )?${NUM}(?:${SEC})?(?:${TO}|\\s+and\\s+)${NUM}${SEC}`, `(?:until|till|before) ${NUM}${SEC}`,
  String.raw`(?:(?:right )?(?:at|near|in) the (?:very )?(?:start|beginning|end|top|bottom|middle|center)|at (?:start|end|top|bottom))(?: of (?:the |my )?(?:video|clip|screen|picture|it))?`,
  String.raw`(?:on|across) (?:the )?screen`, String.raw`(?:on|at|during) the (?:loudest|loud|best) (?:part|moment|bit)`, String.raw`when it(?: is|[’']s| gets) (?:the )?loud(?:est)?`,
  String.raw`in (?:really |very |big |bold |bright |dark |light |large |huge |small |tiny )*(?:${COLORS}|caps|capitals|bold|italics?|(?:big|bold|large|huge|small|tiny|red) (?:letters|text|font))(?: (?:letters|text|font))?`,
  String.raw`with (?:an? )?(?:[a-z]+ ){0,2}(?:outline|shadow|border|glow|background|box|font)`, String.raw`(?<=(?:but|and|,)\s+)(?:make it )?(?:a (?:bit|little) )?(?:bigger|smaller|huge|big|bold|larger|tiny)`,
  String.raw`(?:that|which) (?:bounces?|shakes?|pops?|slides?|fades?|spins?|glows?|moves?|wiggles?|flashes)(?: in| out| up| on)?`,
].join('|')})[.!]?$`, 'i');
const OBJECT = String.raw`(?:it|this|that|the|my|everything|all|out|off|from|at|up|down|in|to|between|\d[\d:.]*)\b`;
/** The next thing to do, after a title’s words. */
const NEXT = new RegExp(String.raw`(?:\s*[,;]|[.!?](?=\s)|\s(?:and then|and|then|but|plus|also)\b)\s*(?:and |then |also |please |just |now )*(?=(?:${[
  String.raw`(?:make|keep|leave|turn|put|cut|trim|remove|delete|lose|mute|unmute|silence|drop|zoom|speed|slow|freeze|crop|play|fade|flash|shake|brighten|darken|blur|save|export|undo|set|bring|move|show|hide) ${OBJECT}`,
  String.raw`(?:add|put|give (?:it|me)) (?:an?|some|the|captions|music|snow|confetti)\b`, String.raw`(?:an?|some) (?:[a-z]+ )?(?:boom|whoosh|ding|flash|zoom|shake|glitch|freeze|sound|fade|look|effect|title|music|captions|snow|confetti)\b`,
  String.raw`(?:captions|subtitles|music|black (?:and|&) white|grayscale|square|vertical|portrait|landscape|wide(?:screen)?|louder|quieter|brighter|darker|warmer|colder|faster|slower|shorter)\b`, String.raw`no (?:music|sound|captions)\b`,
  // “… and then flash + zoom when it happens”
  String.raw`(?:flash|zoom|shake|glitch|freeze|boom|whoosh)(?=\s*(?:\+|&|(?:at|when|on the)\b))`,
].join('|')}))`, 'i');
/** Could be the words, or how they show. Only the person can say. */
const EITHER: [RegExp, (m: RegExpExecArray) => [label: string, say: string]][] = [
  [new RegExp(`\\s+in (${NUM})${SEC}$`, 'i'), (m) => [`at ${m[1]} s`, `at ${m[1]} seconds`]], [new RegExp(`\\s+(${NUM})${SEC}$`, 'i'), (m) => [`for ${m[1]} s`, `for ${m[1]} seconds`]],
  [new RegExp(`\\s+((?:the )?(?:first|last)) (${NUM})${SEC}$`, 'i'), (m) => [`${m[1].toLowerCase().replace(/^(?=[fl])/, 'the ')} ${m[2]} s`, `for ${m[1].toLowerCase().replace(/^(?=[fl])/, 'the ')} ${m[2]} seconds`]],
  [new RegExp(`\\s+(${NUM})${TO}(${NUM})$`, 'i'), (m) => [`from ${m[1]} to ${m[2]}`, `from ${m[1]} to ${m[2]} seconds`]], [new RegExp(`\\s+(until|till|before) (${NUM})$`, 'i'), (m) => [`${m[1].toLowerCase()} ${m[2]} s`, `from 0 to ${m[2]} seconds`]],
  [/\s+(huge|bigger|smaller|larger|tiny)$/i, (m) => [m[1].toLowerCase(), m[1].toLowerCase()]],
];
/** “Put Big Win on screen”, “title Down but not out”: words for the screen, by where they go or how they are written. */
const SHOWN = /^(\s*(?:[Pp]lease\s+)?(?:[Pp]ut|[Ss]how|[Dd]isplay|[Ww]rite)\s+)(?!(?:the|an?|some|any|it|this|that|these|my|me|in|on|at|back|more|another|\d+)\b)(?=.*\b(?:on|onto|across|over)\s+(?:(?:the|my)\s+)?screen\b|\p{Lu}[\p{L}'’]*\s+\p{Lu})(\S.*)$/u;
const NAMED = /^(\s*(?:[Aa]dd |[Pp]ut )?(?:an? |the )?(?:title|headline)\s+)(?!(?:ON|OFF|UP|DOWN)\b)(\p{Lu}.*)$/u;
/** Quotes round the words of a title that was typed without them, and only round its words. */
export function titled(typed: string, known: ReadonlySet<string> = new Set()): string | Ask {
  if (/["“«„]/.test(typed)) return typed;
  let [, head, words, rest] = /^([^“]*)“([^”]*)”(.*)$/s.exec(wordsMarked(typed)) ?? [];
  const put = words === undefined ? SHOWN.exec(typed) : null;
  const plainly = words === undefined && !put ? NAMED.exec(typed) : null;
  if (put) [head, words, rest] = [`${put[1]}the title `, put[2], ''];
  if (plainly) [head, words, rest] = [plainly[1], plainly[2], ''];
  if (words === undefined || typed.includes(`'${words}'`) || /\b(?:captions?|subtitles?|subs|word)\b/i.test(head)) return typed;
  // “Made in the end zone”: what is left over is no time or place, so it belongs to the words.
  if (rest && !/[,;:.]/.test(rest) && !NEXT.test(rest) && !TAIL.test(rest) && /\p{L}/u.test(rest) && !only(readScopes(plainWords(tidyTimes(rest.toLowerCase())), 0).rest, TITLE_WORDS)) [words, rest] = [words + rest, ''];
  let [name, tail] = [words, ''];
  const next = NEXT.exec(` ${name}`);
  // “Bigger And Louder” is all one title.
  if (next && !(/^\s(?:and|but|then)/i.test(next[0]) && /^\p{Lu}/u.test(` ${name}`.slice(next.index + next[0].length)) && /\p{Ll}/u.test(typed))) {
    // “Add a title and make it square” has no words for it yet.
    if (!next.index) return { ask: 'What should it say? Put the words in quotes, like: title “Wait for it”.', waits: { words: `${head}§ ${name}${rest}` } };
    [name, tail] = [name.slice(0, next.index - 1), name.slice(next.index - 1)];
  }
  for (let m = TAIL.exec(name); m && m.index > 0; m = TAIL.exec(name)) { tail = ` ${m[0].replace(/^(?:,|\s(?:but|and)\b)/i, '').trim()}${tail}`; name = name.slice(0, m.index); }
  if (put && name.toLowerCase().split(/\s+/).every((w) => known.has(w) || EDITING.has(w))) return typed;
  // After a colon, anything is words for the screen.
  for (const [r, say] of /:\s*$/.test(head) || /^\s*:/.test(typed.slice(head.trimEnd().length)) ? [] : EITHER) {
    const m = r.exec(name);
    if (!m || !m.index) continue;
    const short = name.slice(0, m.index);
    const [label, how] = say(m);
    return { ask: `Is “${m[0].trim()}” part of the title, or how it shows?`, ways: [{ label: `“${name}”`, say: `${head}“${name}”${tail}${rest}` }, { label: `“${short}”, ${label}`, say: `${head}“${short}” ${how}${tail}${rest}` }] };
  }
  return `${head}“${name}”${tail}${rest}`;
}
/** Reads a request. `at` is where the playhead is, and `known` the names in the library. */
export function readPlan(text: string, at: number, known: ReadonlySet<string>): Plan {
  const quotes: string[] = [];
  const open = wordsMarked(text).replace(QUOTED, (_, a, b) => { quotes.push((a ?? b).trim()); return ` ${tag(quotes.length - 1)} `; });
  const spelt = open.toLowerCase().replace(/[’`]/g, "'").replace(/\b(?:teh|hte|da)\b/g, 'the').replace(/\b(?:adn|nad|anf)\b/g, 'and').replace(/\bform (?=\d)/g, 'from ').replace(/[\p{L}']+/gu, (w) => (/^qq[a-z]$/.test(w) ? w : respelled(w, known)));
  const bare = unpraised(spelt);
  const tidied = tidyTimes(bare);
  const plainly = meant(tidied);
  const whole = split(plainly).filter((c) => !NOTHING.test(plainWords(c)));
  const back = (s: string) => s.replace(TAGS, (_, c: string) => `“${quotes[c.charCodeAt(0) - 97]}”`);
  const clauses: string[] = [];
  const steps: Step[] = [];
  let why: Scope[] | null = null;
  const praised = bare !== spelt && TAKES_OUT.test(spelt);
  let leans = plainly !== tidied || /^(?:no|nope|nah)\b/.test(plainly);
  for (const part of whole) {
    const last = steps[steps.length - 1];
    // “Add a title but I’m not sure what” leaves something open. It isn’t something to do.
    if (whole.length > 1 && UNSURE.test(plainWords(part))) { leans = true; continue; }
    // “Don’t mute it, just lower it by half”: “it” is what was just named.
    const named = last?.does === 'guard' && last.kept.length === 1 && !last.over.scopes.length ? { sound: 'the volume', captions: 'the captions', title: 'the title' }[last.kept[0] as string] : undefined;
    const said = named ? part.replace(/\b(?:lower|raise|turn|make|move|bring|halve|double|boost|reduce) (?:it|them)\b/, (m) => m.replace(/(?:it|them)$/, named)) : part;
    if (said !== part) leans = true;
    // “Remove the title and the captions”, “make 5 to 9 slower and darker”: the second half leans on the first.
    const before = clauses.length ? plainWords(clauses[clauses.length - 1]) : '';
    const verb = /^(?:(?:please|now|ok|then) )*(remove|delete|drop|lose|clear|hide|get rid of|take off|dont touch|dont change|leave|keep)\b/.exec(before)?.[1];
    let typed = verb && last && THING.test(plainWords(said)) ? `${verb} ${said.replace(/\btoo$/, '')}`
      : last && LIKE_THIS.test(plainWords(said)) && !last.over.except && last.over.scopes.some((s) => s.k !== 'all' && s.k !== 'rest') && /^(?:make|turn|have|get|play|set|do|i want|want)\b/.test(before) ? `make it ${said} ${last.over.scopes.map(scopeText).join(' and ')}` : said;
    // “Remove the last title and make the first one longer”, “remove the zooms and add one at 10”
    const noun = /\b(title|zoom)s?\b/.exec(before)?.[1];
    if (noun && /\b(?:(?:first|second|third|last|other|another|new|add|put) one|both)\b/.test(typed)) { typed = typed.replace(/\bboth\b/, `both ${noun}s`).replace(/\b(?:another|a new) one\b/, `a ${noun}`).replace(/\b(add|put) one\b/, `$1 a ${noun}`).replace(/\b(first|second|third|last|other) one\b/, `$1 ${noun}`); leans = true; }
    // “Mute 5 to 9 and zoom in there”
    if (last && THERE.test(typed) && last.does !== 'cut' && last.does !== 'keep' && !last.over.except) { const spot = placeText(last.over.scopes); if (spot) typed = typed.replace(THERE, spot); }
    // “Cut 5 to 9 and mute that part” can’t be done, and names the part that is in the way.
    else if (last?.does === 'cut' && !last.over.except && /\b(?:that|this) (?:part|bit|section|piece)\b/.test(typed) && !readScopes(plainWords(typed), at).scopes.length) { const spot = placeText(last.over.scopes); if (spot) typed = typed.replace(THERE, spot); }
    // “Confetti at the end and a boom” puts both there.
    if (last && last.does !== 'cut' && last.does !== 'keep' && !last.over.except && last.over.scopes.length === 1 && ['at', 'start', 'end', 'first', 'last', 'loud'].includes(last.over.scopes[0].k) && /^(?:an?|some) (?!bit\b|little\b|lot\b|second\b)[a-z]+(?: [a-z]+)?$/.test(plainWords(typed))) { const [s] = last.over.scopes; typed = `add ${typed} ${s.k === 'first' ? 'at the start' : s.k === 'last' ? 'at the end' : scopeText(s)}`; }
    // “Mute the first 5 seconds and speed up the next 5” goes on from there, not from the playhead.
    if (last && last.over.scopes.some((s) => !['all', 'rest', 'start', 'end', 'loud'].includes(s.k))) typed = typed.replace(/\b(?:the )?next (\d+(?:\.\d+)?)(?: s)?\b/, 'the $1 s after it');
    if (typed !== said) leans = true;
    // “The first 3 seconds or the last 3 seconds” is a choice, and only the person can make it.
    const sides = / or (?!so\b|less\b|more\b|something\b|whatever\b|thereabouts\b|maybe\b)/.test(typed) ? typed.split(/ or /) : [];
    if (sides.length > 1) {
      const lead = /^(?:[a-z]+ )+?(?=(?:the )?(?:first|last|middle|from|between|at|\d))/.exec(sides[0])?.[0] ?? '';
      const each = sides.map((s, i) => (i && read(s, quotes, at, false).does === 'match' || i && !/^[a-z]+ /.test(s) ? `${lead}${s.replace(/^either /, '')}` : s.replace(/^either /, '')));
      const ways = each.map((s) => ({ label: back(s).replace(/(\d) s\b/g, '$1 seconds').replace(/^./, (c) => c.toUpperCase()), say: back(s) }));
      steps.push({ said: back(typed), over: { scopes: [], except: false, lasting: null }, does: 'ask', ask: 'Which one?', ways: each.every((s) => read(s, quotes, at, false).does !== 'match') ? ways : [] });
      clauses.push(back(typed));
      continue;
    }
    // “Black and white, except from 10 to 12”
    if (last && /^(?:but )?(?:except|excluding|apart from|aside from|other than|besides)\b/.test(typed)) {
      const joined = read(plainWords(`${last.said} everywhere ${typed}`), quotes, at, false);
      if (joined.over.scopes.length) { steps[steps.length - 1] = { ...joined, said: back(joined.said) }; clauses[clauses.length - 1] = back(joined.said); continue; }
    }
    // “Flash at 5 and 9”
    const clause = /^\d+(?:\.\d+)?(?: s)?$/.test(typed) && last?.over.scopes.some((s) => s.k === 'at') ? `at ${typed}` : typed;
    const words = plainWords(clause);
    const own = readScopes(words, at);
    // “The first 5 seconds are too slow, speed them up”: the time comes first, and is why.
    if (WHY_PART.test(own.rest) && said !== whole[whole.length - 1]) { why = own.scopes; continue; }
    if (why) {
      const spot = why.map(scopeText).join(' and ');
      why = null;
      if (!own.scopes.length) {
        const joined = `${clause.replace(/\b(?:it|them|that|this|those)\b/, ' ')} ${spot}`.replace(/\s+/g, ' ');
        const got = read(joined, quotes, at, false);
        steps.push({ ...got, said: back(got.said) });
        clauses.push(back(joined));
        continue;
      }
    }
    // “5 to 9 is too loud” says what is wrong with it, not what to do.
    if (!last && whole.length === 1 && own.scopes.length && WHY_PART.test(own.rest)) {
      const spot = own.scopes.map(scopeText).join(' and ');
      const edge = own.scopes[0].k === 'start' ? 'first' : own.scopes[0].k === 'end' ? 'last' : null;
      steps.push({ said: back(clause), over: own, does: 'ask', ask: 'What should happen to that part?', ways: edge ? [`cut the ${edge} 2 seconds`, `cut the ${edge} 4 seconds`, `speed up the ${edge} 4 seconds`].map((say) => ({ label: say.replace(/^./, (c) => c.toUpperCase()), say })) : [{ label: 'Cut it out', say: `cut ${spot}` }, { label: 'Mute it', say: `mute ${spot}` }, { label: 'Speed it up', say: `play it at 1.5x speed ${spot}` }], waits: { act: `§ ${spot}` } });
      clauses.push(back(clause));
      continue;
    }
    if (last && (last.over.scopes.length || last.over.lasting !== null) && ['speed', 'mute', 'mono', 'zoom'].includes(last.does) && (BACK_TO.test(words) || BACK_TO.test(own.rest) || (last.does === 'mute' && SOUND_BACK.test(words)))) continue;
    // “Just the middle 10 seconds” has no word for what to do, and says it.
    if (!last && whole.length === 1 && /\b(?:just|only|want|need|give me|show me)\b/.test(clause) && own.scopes.length && !own.except && own.scopes.every((s) => ['range', 'first', 'last', 'middle', 'share'].includes(s.k)) && only(own.rest.replace(/\b(?:just|only|give|show|me|have|want|need|please)\b/g, ' '), /^$/)) { steps.push({ said: back(clause), over: own, does: 'keep' }); clauses.push(back(clause)); continue; }
    // “5 to 9” on its own could mean anything done to it.
    if (!last && whole.length === 1 && own.scopes.length && !own.except && own.scopes.every((s) => !/^(?:all|rest)$|oud$/.test(s.k)) && only(own.rest, /^$/) && !/\b(?:just|only|want|wants|need|give|show|have)\b/.test(clause)) {
      const spot = own.scopes.map(scopeText).join(' and ');
      steps.push({ said: back(clause), over: own, does: 'ask', ask: 'Do what with that part?', ways: [{ label: 'Keep only that', say: `keep only ${spot}` }, { label: 'Cut it out', say: `cut ${spot}` }, { label: 'Mute it', say: `mute ${spot}` }], waits: { act: `§ ${spot}` } });
      clauses.push(back(clause));
      continue;
    }
    // “Add captions, but only for the first 10 seconds” says where, and cuts nothing.
    if (last?.does === 'match' && !last.over.scopes.length && !last.over.except && /^only (?:for|from|at|in|on|during|between)\b/.test(words) && own.scopes.length && only(own.rest.replace(/\b(?:only|for)\b/g, ' '), /^$/)) {
      const joined = `${last.said} ${own.scopes.map(scopeText).join(' and ')}`;
      steps[steps.length - 1] = { ...read(joined, quotes, at, false), said: back(joined) };
      clauses[clauses.length - 1] = back(joined);
      leans = true;
      continue;
    }
    // “Cut 5 to 9 but keep 7 to 8”
    const hole = last?.does === 'cut' && last.over.scopes.length === 1 && !last.over.except ? last.over.scopes[0] : null;
    const point = /^(?:keep|leave) (\d+(?:\.\d+)?)(?: s)?$/.exec(words);
    const spare: Scope | null = point ? { k: 'at', a: Number(point[1]) } : own.scopes.length === 1 && !own.except && /^(?:keep|leave|not|save|dont (?:cut|touch|remove))\b/.test(words) ? own.scopes[0] : null;
    if (last && hole?.k === 'range' && (spare?.k === 'range' || spare?.k === 'at') && spare.a > hole.a && spare.a < hole.b && (spare.k === 'at' || spare.b < hole.b)) {
      const cut = (a: number, b: number) => `cut ${secs(hole.a)} to ${secs(a)} and ${secs(b)} to ${secs(hole.b)}`;
      if (spare.k === 'range') { steps[steps.length - 1] = { ...last, over: { ...last.over, scopes: [{ k: 'range', a: hole.a, b: spare.a }, { k: 'range', a: spare.b, b: hole.b }] }, said: cut(spare.a, spare.b) }; clauses[clauses.length - 1] = cut(spare.a, spare.b); }
      else steps[steps.length - 1] = { said: last.said, over: { scopes: [], except: false, lasting: null }, does: 'ask', ask: `How much should stay around ${secs(spare.a)}?`, ways: [0.5, 1].filter((n) => spare.a - n > hole.a && spare.a + n < hole.b).map((n) => ({ label: `${secs(spare.a - n)} to ${secs(spare.a + n)}`, say: cut(spare.a - n, spare.a + n) })) };
      leans = true;
      continue;
    }
    const bare = only(own.rest.replace(/\b(?:only|just|also|again|for|yes|like|say|about)\b/g, ' '), /^$/) && (own.scopes.length > 0 || own.lasting !== null);
    if (bare && last && 'over' in last && last.does !== 'guard' && last.does !== 'ask' && last.does !== 'match') {
      const over = { ...last.over };
      // “Mute 5 to 9 and a bit of the end” doesn’t say how much of it.
      if (over.scopes.length && ['cut', 'mute', 'speed', 'mono', 'keep'].includes(last.does) && own.scopes.some((s) => s.k === 'start' || s.k === 'end') && own.lasting === null && !['start', 'end'].includes(over.scopes[0].k)) {
        const both = read(`${last.said} and ${clause}`, quotes, at, false);
        if (both.does === 'ask') { steps[steps.length - 1] = both; clauses[clauses.length - 1] += ` and ${back(clause)}`; continue; }
      }
      const [one] = over.scopes;
      // “Lose the ending, from 26 on” says the same part twice. “For 3 s” says how long.
      if (own.lasting !== null && !own.scopes.length) over.lasting = own.lasting;
      else if (one && (one.k === 'start' || one.k === 'end') && over.scopes.length === 1) over.scopes = own.scopes;
      else if (!one || one.k === 'all') { over.scopes = own.scopes; over.except = own.except; }
      else if (last.does === 'title' || own.except !== over.except) { steps.push({ said: back(clause), over: own, does: 'match' }); clauses.push(back(clause)); continue; }
      else over.scopes = [...over.scopes, ...own.scopes];
      steps[steps.length - 1] = { ...last, over, said: `${last.said} and ${back(clause)}` };
      clauses[clauses.length - 1] += ` and ${back(clause)}`;
      continue;
    }
    // “From 4 to 10, slow it down”: the time belongs to what comes next.
    if (last?.does === 'match' && last.over.scopes.length && only(readScopes(plainWords(last.said), at).rest, /^(?:from|for)$/)) {
      const joined = read(`${clause} ${last.said}`, quotes, at, false);
      steps[steps.length - 1] = { ...joined, said: back(joined.said) };
      clauses[clauses.length - 1] = back(`${clause} ${last.said}`);
      continue;
    }
    // “Speed up 10 to 14, 2x”, “play it faster, 1.5x”
    if (last?.does === 'speed' && only(words, /^(?:\d+(?:\.\d+)?(?:x|%)?|x|times|half|double|twice|triple|speed|fast)$/) && rateOf(words)) {
      steps[steps.length - 1] = { ...last, ...rateOf(words)!, much: undefined, said: `${last.said} ${back(clause)}` } as Step;
      clauses[clauses.length - 1] += ` ${back(clause)}`;
      continue;
    }
    // “Speed it up but leave the first 5 seconds at normal speed” is everything but them.
    if (last && ['speed', 'mute', 'mono'].includes(last.does) && (!last.over.scopes.length || last.over.scopes[0].k === 'all') && !last.over.except && own.scopes.length && !own.except && guard(own.rest, own, true)) {
      steps[steps.length - 1] = { ...last, over: { scopes: own.scopes, except: true, lasting: null }, said: `${last.said} except ${own.scopes.map(scopeText).join(' and ')}` };
      clauses[clauses.length - 1] = steps[steps.length - 1].said;
      continue;
    }
    // “The bit from 13 to 15 is useless, cut it” says why first, and where.
    const reason = /^(?:(?:the|that|this|from|whole) |(?:stretch|part|bit|section|piece) )*§ (?:is|are|was|gets) (?:(?:so|really|just|too|very|a bit|pretty|kind of|useless|boring|dull|bad|pointless|awkward|slow|long|empty|nothing|rubbish|trash|awful|terrible|lame|unnecessary|loud|noisy) ?)+$/.test(own.rest) && !own.except && own.scopes.length === 1;
    if (reason && whole.indexOf(part) < whole.length - 1 && /\b(?:it|that)\b/.test(plainWords(whole[whole.indexOf(part) + 1])) && !/\d/.test(whole[whole.indexOf(part) + 1])) { whole[whole.indexOf(part) + 1] = whole[whole.indexOf(part) + 1].replace(/\b(?:it|that)\b/i, scopeText(own.scopes[0])); leans = true; continue; }
    // “I messed up at 7, take out 2 seconds around it”
    const next = whole[whole.indexOf(part) + 1];
    if (next && /^(?:i|he|she|they|we|something|someone|it) [a-z ]+ §$/.test(own.rest) && own.scopes.length === 1 && own.scopes[0].k === 'at' && /\b(?:around|before|after) (?:it|that|there|then)\b/.test(plainWords(next))) { whole[whole.indexOf(part) + 1] = next.replace(/\b(around|before|after) (?:it|that|there|then)\b/i, `$1 ${own.scopes[0].a} s`); leans = true; continue; }
    // “I hate the ending, remove the last 2 seconds”
    if (whole.length > 1 && !own.scopes.some((s) => !['start', 'end', 'loud'].includes(s.k)) && /^(?:i|we) (?:hate|dislike|dont (?:like|love|need|want)|cant stand) (?:how )?(?:the |this |that |my |it\b)/.test(words) && whole.indexOf(part) < whole.length - 1) continue;
    // “Slower. Not slow motion, just a bit” says how much.
    if (last?.does === 'speed' && last.much && /^not (?:slow motion|(?:too|so|that|very|way too) (?:much|fast|slow|hard))\b/.test(words)) { steps[steps.length - 1] = { ...last, rate: Number((1 + (last.rate - 1) * 0.6).toFixed(2)) }; continue; }
    // Why somebody wants it. “The video is too long, keep 5 to 15”
    if (whole.length > 1 && WHY.test(words) && whole.some((c) => c !== said && !WHY.test(plainWords(c)) && read(c, quotes, at, true).does !== 'match')) continue;
    // “Keep 3 to 9, bin the rest” says one thing twice.
    if (last?.does === 'match' && /^(?:only |just )?(?:keep|use)\b/.test(plainWords(last.said)) && LOUD.test(plainWords(last.said)) && own.scopes.length === 1 && own.scopes[0].k === 'rest' && cuts.test(words) && only(own.rest, CUT_WORDS)) { clauses[clauses.length - 1] = 'keep only the loudest part'; leans = true; continue; }
    if (last?.does === 'keep' && own.scopes.length === 1 && own.scopes[0].k === 'rest' && cuts.test(words) && only(own.rest, CUT_WORDS)) continue;
    const it = /\b(?:it|that|this)\b/.test(words) && !own.scopes.length && !own.except;
    const got = read(clause, quotes, at, steps.length > 0 || whole.length > 1);
    if (it && (got.does === 'speed' || got.does === 'mute')) {
      // “Zoom on the loud part and slow it down”: the matcher carries the moment over.
      if (clauses.some((c) => LOUD.test(plainWords(c)))) { steps.push({ said: back(got.said), over: got.over, does: 'match' }); clauses.push(back(clause)); continue; }
      const part = last && ['mute', 'unmute', 'speed', 'mono'].includes(last.does) && last.over.scopes.length === 1 && !last.over.except && ['range', 'first', 'last', 'middle', 'share'].includes(last.over.scopes[0].k) ? scopeText(last.over.scopes[0]) : null;
      if (part && last && last.does !== got.does) {
        const now = back(clause).replace(/\b(?:it|that|this)\b/, ' ').replace(/\s+/g, ' ').trim();
        steps.push({ said: back(clause), over: own, does: 'ask', ask: `Do that to the same part, or to the whole video?`, ways: [{ label: 'The same part', say: `${now} ${part}` }, { label: 'The whole video', say: `${now} the whole video` }] });
        clauses.push(back(clause));
        continue;
      }
    }
    // “Lose the ending” before “from 26 on”: what it is for comes in the next clause.
    if (last?.does === 'match' && bare && cuts.test(plainWords(last.said)) && last.over.scopes.length === 1 && /start|end/.test(last.over.scopes[0].k)) {
      const joined = read(`cut ${clause}`, quotes, at, false);
      if (joined.does === 'cut') { steps[steps.length - 1] = { ...joined, said: `${last.said} ${back(clause)}` }; clauses[clauses.length - 1] = `cut ${back(clause)}`; continue; }
    }
    if (last?.does === 'match' && bare && last.over.scopes.length) {
      // “Fade in at the start and at the end”: the matcher does one place at a time.
      const again = own.scopes.map((s) => readScopes(plainWords(last.said), at).rest.replace(/§/, scopeText(s))).join(' and ');
      if (!/§/.test(again)) { steps.push({ said: back(again), over: { scopes: own.scopes, except: own.except, lasting: own.lasting }, does: 'match' }); clauses.push(back(again)); continue; }
    }
    // “Flash and shake at 17” is both at 17.
    if (last?.does === 'match' && got.does === 'match' && !last.over.scopes.length && got.over.scopes.length === 1 && got.over.scopes[0].k === 'at' && /^(?:add |put |with )?(?:an? |some )?[a-z]+$/.test(before) && /^(?:add )?(?:an? |some )?[a-z]+ §$/.test(own.rest) && tidied.includes(`${last.said} and `)) {
      const both = `${last.said} ${scopeText(got.over.scopes[0])}`;
      steps[steps.length - 1] = { ...last, said: both, over: got.over };
      clauses[clauses.length - 1] = both;
      leans = true;
    }
    // “Add “Wait” and zoom at the same time at 17”
    if (last?.does === 'title' && !last.over.scopes.length && got.over.scopes.length === 1 && got.over.scopes[0].k === 'at' && /\b(?:at the same time|both|together)\b/.test(clause)) {
      steps[steps.length - 1] = { ...last, over: got.over };
      clauses[clauses.length - 1] = `${last.said} ${scopeText(got.over.scopes[0])}`;
      leans = true;
    }
    // Only a time, after something else: “keep” would be a guess.
    if (bare && got.does === 'match' && own.scopes.every((s) => ['range', 'first', 'last', 'middle', 'share'].includes(s.k)) && !own.except && own.scopes.length && !/\b(?:just|only|want|need|keep)\b/.test(clause)) {
      const spot = own.scopes.map(scopeText).join(' and ');
      steps.push({ said: back(clause), over: own, does: 'ask', ask: `Do what with ${spot.replace(/^from /, '')}?`, ways: [{ label: 'Cut it out', say: `cut ${spot}` }, { label: 'Mute it', say: `mute ${spot}` }, { label: 'Keep only that', say: `keep only ${spot}` }], waits: { act: `§ ${spot}` } });
      clauses.push(back(clause));
      continue;
    }
    steps.push({ ...got, said: back(got.said) });
    clauses.push(back(clause));
  }
  // “Shorten it to 12 seconds but keep the ending”: which 12 seconds those are is the question.
  const held = steps.findIndex((s) => s.does === 'back' && !/\bback\b/.test(s.said) && s.over.scopes.every((x) => x.k === 'start' || x.k === 'end'));
  const goal = steps.findIndex((s) => s.does === 'match' && /\b(?:(?:to|into|under) \d+(?:\.\d+)? s|\d+(?:\.\d+)? s long)\b/.test(s.said));
  if (held >= 0 && goal >= 0) {
    const n = Number(/(\d+(?:\.\d+)?) s\b/.exec(steps[goal].said)![1]);
    const side = steps[held].over.scopes[0].k === 'end' ? 'last' : 'first';
    const [a, b] = [Math.min(held, goal), Math.max(held, goal)];
    steps[a] = { said: `${steps[goal].said}, ${steps[held].said}`, over: { scopes: [], except: false, lasting: null }, does: 'ask', ask: `To keep the ${side === 'last' ? 'ending' : 'start'}, it can keep the ${side} ${secs(n)} and cut the rest.`, ways: [{ label: `Keep the ${side} ${secs(n)}`, say: `keep the ${side} ${n} seconds` }] };
    clauses[a] = steps[a].said;
    steps.splice(b, 1);
    clauses.splice(b, 1);
  }
  // “Start at 5 and be 10 seconds long” is one stretch.
  const edge = steps.findIndex((s) => s.does === 'keep' && s.shift && ['from', 'until'].includes(s.over.scopes[0]?.k));
  const long = steps.findIndex((s) => s.does === 'match' && !s.over.scopes.length && /^(?:(?:make|be|it|is|to|have|keep|the|this|my|video|clip|last|lasts|should|for|just|only) )*\d+(?:\.\d+)? s(?: long)?$/.test(plainWords(s.said).replace(/ (?:in total|total)$/, '')));
  if (edge >= 0 && long >= 0) {
    const n = Number(/(\d+(?:\.\d+)?) s\b/.exec(steps[long].said)?.[1] ?? steps[long].over.lasting);
    const at0 = steps[edge].over.scopes[0];
    const span: Scope = at0.k === 'from' ? { k: 'range', a: at0.a, b: at0.a + n } : { k: 'range', a: Math.max(0, (at0 as { b: number }).b - n), b: (at0 as { b: number }).b };
    const [a, b] = [Math.min(edge, long), Math.max(edge, long)];
    steps[a] = { said: `keep ${scopeText(span)}`, over: { scopes: [span], except: false, lasting: null }, does: 'keep' };
    clauses[a] = steps[a].said;
    steps.splice(b, 1);
    clauses.splice(b, 1);
    leans = true;
  }
  // “Leave the first 10 seconds at normal speed, then 1.5x” is everything but them.
  const calm = steps.findIndex((s) => (s.does === 'guard' && s.kept.includes('speed') || s.does === 'speed' && s.rate === 1 && !s.now) && s.over.scopes.length > 0 && !s.over.except);
  const pace = steps.findIndex((s, i) => i > calm && s.does === 'speed' && s.rate !== 1 && (!s.over.scopes.length || s.over.scopes.every((x) => x.k === 'rest' || x.k === 'all')) && !s.over.except);
  if (calm >= 0 && pace >= 0) {
    steps[pace] = { ...steps[pace], over: { scopes: steps[calm].over.scopes, except: true, lasting: null } };
    steps.splice(calm, 1);
    clauses.splice(calm, 1);
    leans = true;
  }
  // “Don’t speed it up, slow it down” is one thing said twice, not something to keep.
  const turned = (g: Step): boolean => g.does === 'guard' && g.kept.length === 1 && g.kept[0] === 'speed' && steps.some((s) => s.does === 'speed' && (s.rate < 1 ? /\bup\b|fast/i.test(g.said) : /\bdown\b|slow/i.test(g.said)));
  const stay = steps.map((s) => !turned(s));
  return { ...(leans ? { leans: true as const } : {}), ...(praised ? { praised: true as const } : {}), clauses: clauses.filter((_, i) => stay[i]), steps: steps.filter((_, i) => stay[i]) };
}
