/**
 * Which way words run, and where they can wrap. A canvas sorts out a string it draws whole, but captions are
 * drawn a word at a time, so for them the order is worked out here.
 */

export type Flow = 'ltr' | 'rtl';
/** A joined word follows the one before it with no space. */
export type FlowWord = { text: string; joined?: boolean };
/** A word as it is drawn, with the way it runs once that has been worked out. */
export type FlowPiece = FlowWord & { flow?: Flow };

const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/** A whole text runs the way its first letter does. */
export const flowOf = (text: string): Flow => (RIGHT_TO_LEFT.test(/\p{L}/u.exec(text)?.[0] ?? '') ? 'rtl' : 'ltr');

/** What a letter counts as, by its short name in the Unicode rules for text in two directions (UAX 9). */
type Kind = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'ES' | 'ET' | 'CS' | 'ON' | 'NSM';

function kindOf(letter: string): Kind {
  if (/[0-9\u06F0-\u06F9\uFF10-\uFF19]/.test(letter)) return 'EN';
  if (/[\u0660-\u0669\u066B\u066C]/.test(letter)) return 'AN';
  if (/[\p{Mn}\u200D]/u.test(letter)) return 'NSM';
  if (/[\u061B-\u061F\u066D\u06D4]|(?=\p{L})[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u.test(letter)) return 'AL';
  if (/[\u200F\u05BE\u05C0\u05C3\u05F3\u05F4]/.test(letter) || (/\p{L}/u.test(letter) && RIGHT_TO_LEFT.test(letter))) return 'R';
  if (/[\p{L}\p{Mc}\p{Nd}\p{Regional_Indicator}\u200E]/u.test(letter)) return 'L';
  if (/[+\-\u2212]/.test(letter)) return 'ES';
  if (/[.,:/\u060C]/.test(letter)) return 'CS';
  return /[#%\u00B0\u066A\p{Sc}]/u.test(letter) ? 'ET' : 'ON';
}

/** How deep each letter is nested: even runs left to right, odd runs right to left. Brackets are not paired up. */
function levelsOf(letters: string[], flow: Flow): number[] {
  const base = flow === 'rtl' ? 1 : 0;
  const start: Kind = base ? 'R' : 'L';
  const kinds = letters.map(kindOf);
  let strong: Kind = start;
  kinds.forEach((kind, i) => {
    if (kind === 'NSM') kinds[i] = kinds[i - 1] ?? 'ON';
    else if (kind === 'L' || kind === 'R' || kind === 'AL') strong = kind;
    else if (kind === 'EN' && strong === 'AL') kinds[i] = 'AN';
  });
  // Marks inside a number belong to it: 1,200 and 10:30, and the sign of 50%.
  kinds.forEach((kind, i) => {
    const same = kinds[i - 1] === kinds[i + 1] ? kinds[i - 1] : null;
    if ((same === 'EN' && (kind === 'ES' || kind === 'CS')) || (same === 'AN' && kind === 'CS')) kinds[i] = same;
  });
  kinds.forEach((kind, i) => { if (kind === 'ET' && kinds[i - 1] === 'EN') kinds[i] = 'EN'; });
  for (let i = kinds.length - 2; i >= 0; i -= 1) if (kinds[i] === 'ET' && kinds[i + 1] === 'EN') kinds[i] = 'EN';
  strong = start;
  kinds.forEach((kind, i) => {
    if (kind === 'L' || kind === 'R' || kind === 'AL') strong = kind;
    else if (kind === 'EN' && strong === 'L') kinds[i] = 'L';
  });

  const side = (kind: Kind | undefined): 0 | 1 | null => (kind === undefined ? base : kind === 'L' ? 0 : kind === 'R' || kind === 'AL' || kind === 'EN' || kind === 'AN' ? 1 : null);
  const levels: number[] = [];
  for (let i = 0; i < kinds.length;) {
    const own = side(kinds[i]);
    if (own !== null) {
      levels.push(own === 0 ? base * 2 : kinds[i] === 'EN' || kinds[i] === 'AN' ? 2 : 1);
      i += 1;
      continue;
    }
    // Spaces and marks go with the letters on both sides of them, or with the whole text when those differ.
    let end = i;
    while (side(kinds[end]) === null) end += 1;
    const both = side(kinds[i - 1]) === side(kinds[end]) ? side(kinds[end]) : base;
    while (i < end) { levels.push(both === 0 ? base * 2 : 1); i += 1; }
  }
  return levels;
}

/**
 * The words of wrapped rows, each row from left to right as it is drawn. A word that turns partway comes back in
 * pieces, joined unless something else landed between them, each with the way it runs. Rows with no
 * right-to-left letters come back as they are.
 */
export function drawnOrder<W extends FlowWord>(rows: W[][], flow: Flow): Array<Array<W & FlowPiece>> {
  const words = rows.flat();
  if (!words.some((w) => RIGHT_TO_LEFT.test(w.text))) return rows;
  const letters: string[] = [];
  /** The word each letter is from, or -1 for a space. */
  const from: number[] = [];
  words.forEach((word, i) => {
    if (i && !word.joined) { letters.push(' '); from.push(-1); }
    for (const letter of word.text) { letters.push(letter); from.push(i); }
  });
  const levels = levelsOf(letters, flow);

  let first = 0;
  return rows.map((row) => {
    const order: number[] = [];
    for (let i = from.indexOf(first); i <= from.lastIndexOf(first + row.length - 1); i += 1) order.push(i);
    first += row.length;
    // The deepest runs turn round first, then everything they sit in.
    for (const deep of [2, 1]) {
      for (let i = 0; i < order.length; i += 1) {
        let end = i;
        while (end < order.length && levels[order[end]] >= deep) end += 1;
        order.splice(i, end - i, ...order.slice(i, end).reverse());
        i = end;
      }
    }

    const pieces: Array<W & FlowPiece> = [];
    for (let i = 0; i < order.length;) {
      const same = (at: number) => at < order.length && from[order[at]] === from[order[i]] && levels[order[at]] === levels[order[i]];
      let end = i + 1;
      while (same(end)) end += 1;
      if (from[order[i]] >= 0) {
        const at = Math.min(order[i], order[end - 1]);
        pieces.push({
          ...words[from[order[i]]],
          text: letters.slice(at, at + end - i).join(''),
          joined: i > 0 && from[order[i - 1]] >= 0,
          flow: levels[order[i]] % 2 ? 'rtl' : 'ltr',
        });
      }
      i = end;
    }
    return pieces;
  });
}

/** Scripts written with no space between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

type Segmenter = { segment: (text: string) => Iterable<{ segment: string }> };
let segmenter: Segmenter | null | undefined;
/** The browser's own word list for those scripts. Without one (Firefox before 125) a line stays one word and shrinks to fit. */
function wordList(): Segmenter | null {
  if (segmenter !== undefined) return segmenter;
  const { Segmenter } = Intl as unknown as { Segmenter?: new (locale: string, how: { granularity: 'word' }) => Segmenter };
  segmenter = Segmenter ? new Segmenter('en', { granularity: 'word' }) : null;
  return segmenter;
}

/** Marks, and the short endings Japanese puts after a word, stay with the word before them. */
const staysWith = (part: string, segment: string): boolean =>
  !/[\p{L}\p{N}]/u.test(segment) || (part.length < 6 && /^\p{Script=Hiragana}{1,2}$/u.test(segment));

/** The words of a text, also where nothing is written between them. */
export function wordsOf(text: string): FlowWord[] {
  return text.trim().split(/\s+/).filter(Boolean).flatMap((word) => {
    const list = UNSPACED.test(word) ? wordList() : null;
    if (!list) return [{ text: word }];
    const parts: string[] = [];
    let opening = '';
    for (const { segment } of list.segment(word)) {
      const last = parts.length - 1;
      if (/^[\p{Ps}\p{Pi}]+$/u.test(segment)) opening += segment;
      else if (last >= 0 && !opening && staysWith(parts[last], segment)) parts[last] += segment;
      else {
        parts.push(opening + segment);
        opening = '';
      }
    }
    if (opening) parts.push(opening);
    return parts.map((part, i) => ({ text: part, joined: i > 0 }));
  });
}

/** Words onto lines no wider than this. The last line allowed takes everything left. */
export function wrapWords(words: FlowWord[], maxWidth: number, widthOf: (line: string) => number, maxLines = Infinity): string[] {
  const lines: string[] = [];
  for (const { text, joined } of words) {
    const last = lines[lines.length - 1];
    const longer = last === undefined ? '' : `${last}${joined ? '' : ' '}${text}`;
    if (last === undefined || (lines.length < maxLines && widthOf(longer) > maxWidth)) lines.push(text);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}
