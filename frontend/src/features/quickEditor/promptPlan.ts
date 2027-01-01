import { LOOK_IDS, LOOK_ROWS, lookLabel } from './fx/catalog.js';
import { applyFormat, focusCard, formatOfState, syncWallToState } from './formats.js';
import type { WallState } from './formats.js';
import type { QuickEditorState, ColorLook } from './model.js';
import { cutOutputRange, totalOutputDuration } from './model.js';
import { gamePan, visibleGameRect, withCamSplit, withCaptionText, withGamePan, withTrim } from './stageFrame.js';

const frames = {
  blur: 'Whole picture', gameplay: 'Crop to fill', cam_top: 'Camera on top',
  cam_below: 'Camera below', corner_cam: 'Corner camera',
};
const looks = Object.fromEntries(LOOK_IDS.map((id) => [id, id === 'none' ? 'Original colour' : lookLabel(id)])) as Record<ColorLook, string>;
type Edit = {
  aspect?: '9:16' | '1:1' | '16:9';
  frame?: keyof typeof frames;
  pan?: number | 'left' | 'right';
  split?: number;
  look?: ColorLook;
  caption?: string;
  trim?: [number, number] | { edge: 'first' | 'last'; seconds: number; keep: boolean } | { remove: [number, number] };
};

export type Proposal = { state: QuickEditorState; changes: string[]; unchanged: string[] };

export class EditRequestError extends Error {}

// Seconds and source timecodes. Keep "remove" and "keep" explicit so the
// preview never silently interprets a cut-out as the part the user wanted.
function sourceSeconds(raw: string): number {
  const value = raw.trim();
  if (/^\d+(?:\.\d+)?\s*(?:s|seconds?)?$/.test(value)) return parseFloat(value);
  if (!/^(?:\d+:[0-5]\d|\d+:[0-5]\d:[0-5]\d)(?:\.\d+)?$/.test(value)) {
    throw new EditRequestError('Use seconds or a time like 1:05.5 for each end of the range.');
  }
  return value.split(':').reduce((clock, part) => 60 * clock + Number(part), 0);
}

function readClause(input: string): Edit {
  const caption = /^(?:(?:add|set|change) (?:the )?(?:caption(?: text)?(?: to| saying)?[: ]+)?|(?:the )?caption(?: text)?(?: to| saying)?[: ]+)\s*(.+)$/i.exec(input);
  if (caption) {
    const literal = /^(?:"([^"]+)"|“([^”]+)”|'((?:[^']|(?<=\p{L})'(?=\p{L}))+)'|‘((?:[^’]|(?<=\p{L})’(?=\p{L}))+)’)$/u.exec(caption[1]);
    const value = literal?.slice(1).find(Boolean)?.trim();
    if (value && value.length <= 100) return { caption: value };
    if (/^["“'‘]/.test(caption[1]) || /^caption\b/i.test(input)) {
      throw new EditRequestError('Put 1–100 characters in matching quotes, like Caption “Last round”.');
    }
  }
  const s = input.toLowerCase().replace(/^(?:please )?(?:put |set |use |move |keep |make |show |give me |apply |place )?(?:the |my |a )?/, '')
    .replace(/\b(?:face ?cam|webcam|cam)\b/g, 'camera').replace(/\b(?:colour|color) /g, '').trim();
  if (/^(?:(?:this|it) )?(?:vertical|9:16)$/.test(s)) return { aspect: '9:16' };
  if (/^(?:(?:this|it) )?(?:square|1:1)$/.test(s)) return { aspect: '1:1' };
  if (/^(?:(?:this|it) )?(?:landscape|wide|horizontal|16:9)$/.test(s)) return { aspect: '16:9' };
  if (/^(?:(?:whole|full|entire) (?:picture|frame|clip|video|view|scene)|no crop|fit|blur fit|fit to frame)$/.test(s)) return { frame: 'blur' };
  if (/^(?:crop(?: to fill)?|fill (?:the )?(?:screen|frame)|zoom in|game only|full screen)$/.test(s)) return { frame: 'gameplay' };
  if (/^(?:camera (?:on top|above|up top)(?: (?:the )?(?:game|gameplay))?|top camera)$/.test(s)) return { frame: 'cam_top' };
  if (/^camera (?:below|on (?:the )?bottom|under)(?: (?:the )?(?:game|gameplay))?$/.test(s)) return { frame: 'cam_below' };
  if (/^(?:corner camera|camera in (?:the )?corner|picture in picture)$/.test(s)) return { frame: 'corner_cam' };
  const camera = /^camera(?: height| size)?(?: (?:to|at|take up))? (\d{1,3})\s*%$/.exec(s);
  if (camera) return { split: Number(camera[1]) };
  if (/^(?:camera )?(?:one |a )?third(?: of the frame)?$/.test(s)) return { split: 33 };
  if (/^(?:cent(?:er|re)(?: (?:the )?(?:crop|game|frame))?|pan to (?:the )?cent(?:er|re))$/.test(s)) return { pan: 50 };
  const pan = /^(?:pan|game|game position|crop position|crop|frame)(?: (?:to|at))? (\d{1,3})\s*%$/.exec(s);
  if (pan) return { pan: Number(pan[1]) };
  const direction = /^(?:pan|game|crop|frame) (?:to the )?(left|right)(?: a little)?$/.exec(s);
  if (direction) return { pan: direction[1] as 'left' | 'right' };
  const style = s.replace(/^(?:give it |it |a |the )*/, '').replace(/ (?:look|filter|style)$/, '');
  if (/^warm(?:er| irl)?$/.test(style)) return { look: 'warm_irl' };
  if (/^vivid(?: gamer)?$/.test(style)) return { look: 'vivid_gamer' };
  if (/^clean(?: pop)?$/.test(style)) return { look: 'clean_pop' };
  if (style === 'high contrast') return { look: 'high_contrast' };
  if (/^(?:original|natural|no|none|remove)$/.test(style) && /look|filter|original/.test(s)) return { look: 'none' };
  const named = LOOK_ROWS.find(([id, label]) => id !== 'none' && label.toLowerCase() === style);
  if (named) return { look: named[0] };
  // Resolve durations against the current selection. Explicit ranges below
  // always use the original source clock, including after another trim.
  const phrase = input.toLowerCase().replace(/^please /, '').replace(/\s+/g, ' ');
  const edge = /^(keep|cut|trim|remove)(?: off)? (?:the )?(first|last) (?:(\d+(?:\.\d+)?)\s*(?:s|seconds?)|second)$/.exec(phrase);
  if (edge) return { trim: {
    edge: edge[2] === 'first' ? 'first' : 'last',
    seconds: Number(edge[3] ?? 1),
    keep: edge[1] === 'keep',
  } };
  const length = /^make (?:it|this|(?:the |this )?clip) (\d+(?:\.\d+)?)\s*(?:s|seconds?)(?: long)?$/.exec(phrase);
  if (length) return { trim: { edge: 'first', seconds: Number(length[1]), keep: true } };
  if (/^(?:remove|cut|trim|delete|shorten)(?: out)? (?:the )?(?:silences?|quiet gaps?|pauses?|dead air)$/.test(phrase)) {
    throw new EditRequestError('“' + input + '” needs an audio review. Open Remix → Tight pacing to preview shortening a pause. Preview other edits separately.');
  }
  const range = /^(cut (?:down )?to|cut out|cut|trim|keep|remove|delete)(?: from| to)? (.+?)\s*(?:-|–|to)\s*(.+)$/.exec(phrase);
  if (range) {
    const times: [number, number] = [sourceSeconds(range[2]), sourceSeconds(range[3])];
    if (!times.every(Number.isFinite)) throw new EditRequestError('Choose a time inside this clip.');
    // “Cut 2 to 4” takes that part out. “Trim”, “trim to” and “cut to” a range leave only that part.
    return { trim: ['remove', 'delete', 'cut', 'cut out'].includes(range[1]) ? { remove: times } : times };
  }
  throw new EditRequestError('I couldn’t match the whole request. Try replacing “' + input + '” with one of the examples.');
}

/** Parse all instructions before changing anything. A failed clause invalidates the entire proposal. */
function parse(text: string): Edit {
  if (!text.trim() || text.length > 400) throw new EditRequestError('Describe the edit in 1–400 characters.');
  // Keep separators inside quoted captions literal.
  const parts: string[] = [];
  let closing = '';
  const pairs: Record<string, string> = { '"': '"', '“': '”', "'": "'", '‘': '’' };
  for (const token of text.trim().split(/(["“‘]|['’](?!\p{L})|(?<!\p{L})'|”|[,;\n]|\s+(?:and then|and|then)\s+)/iu)) {
    if (!closing && /^(?:[,;\n]|\s+(?:and then|and|then)\s+)$/i.test(token)) {
      if (parts[parts.length - 1]?.trim()) parts.push('');
      continue;
    }
    if (closing && token === closing) closing = '';
    else if (!closing && pairs[token]) closing = pairs[token];
    if (!parts.length) parts.push('');
    parts[parts.length - 1] += token;
  }
  const plan: Edit = {};
  for (const part of parts) {
    const piece = readClause(part.trim().replace(/^(?:and |then )/i, '').replace(/[.!]$/, ''));
    if (Object.keys(piece).some((k) => Object.prototype.hasOwnProperty.call(plan, k))) throw new EditRequestError('Choose just one setting for each change.');
    Object.assign(plan, piece);
  }
  if (!Object.keys(plan).length) throw new EditRequestError('Describe an edit first.');
  return plan;
}

export function planPrompt(text: string, original: QuickEditorState, wall: WallState, sourceAspect: number, request?: string): Proposal {
  const plan = parse(text);
  if (request !== undefined) {
    const intent = request.replace(/"[^"]*"|“[^”]*”/g, '');
    if ((/\b(one by one|1\s*[x×:]\s*1|square)\b/i.test(intent) && plan.aspect !== '1:1') ||
        (/\b(nine by sixteen|9\s*[x×:]\s*16|vertical)\b/i.test(intent) && plan.aspect !== '9:16') ||
        (/\b(sixteen by nine|16\s*[x×:]\s*9|landscape)\b/i.test(intent) && plan.aspect !== '16:9')) {
      throw new EditRequestError('The suggestion missed your aspect ratio. Try Square, Vertical or Landscape.');
    }
  }
  if (request !== undefined && Array.isArray(plan.trim) && /\b(?:cut(?: out)?|remove|delete)(?: from)? \d/i.test(request)) {
    throw new EditRequestError('The suggestion would keep the part you asked to cut. Try “Cut 0:02 to 0:04”.');
  }
  if (request !== undefined && plan.caption && !request.includes(plan.caption)) {
    throw new EditRequestError('The suggested caption differs from your words. Enter it in quotes using the Caption command.');
  }
  let state = original;
  const changes: string[] = [];
  const unchanged: string[] = [];
  if (plan.aspect && state.aspect === plan.aspect) unchanged.push(plan.aspect);
  if (plan.aspect && state.aspect !== plan.aspect) {
    state = { ...state, aspect: plan.aspect };
    changes.push(({ '9:16': 'Vertical', '1:1': 'Square', '16:9': 'Landscape' })[plan.aspect] + ' video · ' + plan.aspect);
  }
  if (plan.trim) {
    if (state.segments.length !== 1 || state.segments[0].speed !== 1 || state.segments[0].ramp || state.effects.length) {
      throw new EditRequestError('Use the timeline to trim a clip with cuts, effects or speed changes.');
    }
    let start = state.segments[0].sourceStart;
    let end = state.segments[0].sourceEnd;
    const was = [start, end];
    if ('remove' in plan.trim) {
      const [from, to] = plan.trim.remove;
      if (from < start || to > end || from >= to || end - start - (to - from) < 0.5) {
        throw new EditRequestError('Remove a range inside the current selection and leave at least half a second.');
      }
      const expected = [[start, from], [to, end]].filter(([a,b]) => b > a);
      const result = cutOutputRange(state, from - start, to - start);
      if (result.segments.length !== expected.length || result.segments.some((segment, i) =>
        Math.abs(segment.sourceStart - expected[i][0]) > 0.0001 ||
        Math.abs(segment.sourceEnd - expected[i][1]) > 0.0001)) {
        throw new EditRequestError('That range could not be removed exactly. Use the timeline to review the cut.');
      }
      state = result;
      changes.push('Remove ' + from + '–' + to + ' s of the source');
    } else {
      if (Array.isArray(plan.trim)) {
        [start, end] = plan.trim;
      } else {
        const { seconds, edge, keep } = plan.trim;
        if (seconds <= 0 || seconds > end - start) {
          throw new EditRequestError('Choose a duration within the current selection.');
        }
        if (edge === 'first') {
          if (keep) end = start + seconds;
          else start += seconds;
        } else {
          if (keep) start = end - seconds;
          else end -= seconds;
        }
        start = Number(start.toFixed(9));
        end = Number(end.toFixed(9));
      }
      if (start < 0 || end > state.sourceDuration || end - start < 0.5) {
        throw new EditRequestError('Give a range of at least half a second inside the original clip.');
      }
      const same = state.segments[0].sourceStart === start && state.segments[0].sourceEnd === end;
      if (!same) state = withTrim(state, start, end);
      const [kept] = state.segments;
      if (state.segments.length !== 1 || !kept ||
          Math.abs(kept.sourceStart - start) > 0.0001 || Math.abs(kept.sourceEnd - end) > 0.0001) {
        throw new EditRequestError('That range could not be kept exactly. Use the trim handles to review it.');
      }
      const span = (a: number, b: number) => Number(a.toFixed(2)) + '–' + Number(b.toFixed(2)) + ' s';
      const gone = [[was[0], Math.min(was[1], start)], [Math.max(was[0], end), was[1]]].filter(([a, b]) => b - a > 0.005);
      (same ? unchanged : changes).push('Keep ' + span(start, end) + ' of the source' +
        (gone.length ? ' · removes ' + gone.map(([a, b]) => span(a, b)).join(' and ') : ''));
    }
  }
  if (plan.frame) {
    if (plan.frame !== 'blur' && plan.frame !== 'gameplay' && !wall.hasCam) {
      throw new EditRequestError('Mark your camera first: pick a layout with a camera and place its box. Tiltup needs to know which part of the video to use.');
    }
    if (formatOfState(state) !== plan.frame) {
      state = applyFormat(state, focusCard(syncWallToState(wall, original), plan.frame), plan.frame);
      changes.push(frames[plan.frame]);
    } else unchanged.push(frames[plan.frame]);
  }
  if (plan.split !== undefined) {
    if (!wall.hasCam || !['stacked_cam_top', 'stacked_game_top'].includes(state.layoutMode)) {
      throw new EditRequestError('Mark your camera first, then choose Camera on top or Camera below to set its height.');
    }
    if (plan.split < 20 || plan.split > 60) throw new EditRequestError('Choose a camera height between 20% and 60%.');
    const same = state.camSplitRatio === plan.split / 100;
    if (!same) state = withCamSplit(state, sourceAspect, plan.split / 100);
    (same ? unchanged : changes).push('Camera height ' + plan.split + '%');
  }
  if (plan.pan !== undefined) {
    const rect = visibleGameRect(state, sourceAspect);
    if (!rect || Math.max(1 - rect.w, 1 - rect.h) < 0.0001) {
      throw new EditRequestError('There’s no room to pan this layout. Try “Crop to fill, pan to 65%”.');
    }
    const { axis, value } = gamePan(rect);
    if (axis !== 'x' && typeof plan.pan !== 'number') throw new EditRequestError('This frame moves vertically. Try “Pan to 60%”.');
    const pan = typeof plan.pan === 'number' ? plan.pan : value + (plan.pan === 'right' ? 10 : -10);
    if (pan < 0 || pan > 100) throw new EditRequestError('Choose a frame position between 0% and 100%.');
    // Changing layout can coincidentally round the new crop to the requested
    // position. Still set the exact pan and report it as part of that edit.
    const same = pan === value && original.aspect === state.aspect && original.layoutMode === state.layoutMode &&
      original.camSplitRatio === state.camSplitRatio;
    if (!same) state = withGamePan(state, sourceAspect, pan);
    (same ? unchanged : changes).push('Frame position ' + pan + '%');
  }
  if (plan.look && plan.look === state.colorLook) unchanged.push(looks[plan.look] + ' look');
  if (plan.look && plan.look !== state.colorLook) {
    state = { ...state, colorLook: plan.look };
    changes.push(looks[plan.look] + ' look');
  }
  if (plan.caption !== undefined) {
    const lines = state.captions.lines;
    if (lines.length > 1) throw new EditRequestError('This clip has multiple caption lines. Edit the line in Captions to keep the others.');
    const existing = lines[0];
    const same = existing?.text === plan.caption && state.captions.enabled;
    if (!same) state = withCaptionText(state, existing?.id ?? null, plan.caption);
    if (!state.captions.enabled) state = { ...state, captions: { ...state.captions, enabled: true } };
    if (same) unchanged.push('Caption “' + plan.caption + '”');
    else changes.push((existing ? 'Replace caption with “' : 'Add caption “') + plan.caption + '”');
  }
  if (totalOutputDuration(state) <= 0) throw new EditRequestError('That would leave an empty clip.');
  if (state === original || JSON.stringify(state) === JSON.stringify(original)) {
    throw new EditRequestError('Your clip already has those settings.');
  }
  return { state, changes, unchanged };
}
