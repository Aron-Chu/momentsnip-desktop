import { CAPTION_IDS, FIRST_CAPTIONS, FIRST_LOOKS, FIRST_TRANSITIONS, LOOK_IDS, TRANSITION_IDS, fxSpec } from './fx/catalog.js';
import {
  NEUTRAL_ADJUST, keepFlashCap, nextEditorId, totalOutputDuration, isHookSegment,
  type CaptionStyle, type ColorLook, type EditorEffect, type LayoutMode, type NormalizedRect,
  type OutputAspect, type PictureAdjust, type QuickEditorState, type TransitionKind,
} from './model.js';
import { isCaptionFont, type CaptionFont } from './captionFonts.js';
import type { PlacedBoxes } from './formats.js';
import { stageClock, withCaptionText } from './stageFrame.js';
import type { Variant } from './remix.js';

type Shot = {
  start: number; end: number; speed: number; transition: TransitionKind | null; mute: boolean;
};
type Frame = {
  aspect: OutputAspect; layout: LayoutMode; game: NormalizedRect; camera: NormalizedRect | null;
  split: number; pip: number; hud: NormalizedRect | null;
  look: ColorLook; adjust: PictureAdjust;
  caption: CaptionStyle; size: number; y: number; color: string;
  /** Left out for Standard, so those files still open in older builds. */
  font?: CaptionFont;
};
/** One library effect. `at` runs 0 to 1 over the room the effect has, so 1 always ends with the clip. */
export type TemplateFx = { id: string; at: number; seconds: number; amount: number };
/** A portable edit recipe deliberately cannot carry text, IDs, paths, embedded
 * media, fonts, HTML, scripts, URLs or third-party effect references.
 * Version 2 adds effects and the newer looks, caption styles and transitions, all by Tiltup's own
 * names. A recipe that uses none of them is still written as version 1, which older builds open. */
export type EditTemplate = {
  schema: 'tiltup.template/1' | 'tiltup.template/2'; name: string; frame: Frame | null; shots: Shot[]; fx?: TemplateFx[];
};
export type Card = { id: string; recipe: EditTemplate; group: 'Story' | 'Action' | 'Social' | 'Stream' | 'Retro' | 'Party' | 'Saved' | 'Import'; description: string };
/** Marks effects a template put in, so the next template replaces them and leaves the creator's own. */
const FX_PREFIX = 'tfx';
const fromTemplate = (e: EditorEffect) => e.id.startsWith(FX_PREFIX + '-');
export const templateStoreKey = 'tiltup.templates.v1';
export const maxRead = 2 * 1024 * 1024;
export const maxSaved = 40;

function builtIn(
  id: string, name: string, group: Card['group'], description: string,
  aspect: OutputAspect, layout: LayoutMode, look: ColorLook, caption: CaptionStyle,
  cuts: Array<[number,number,number?,TransitionKind?]> = [], adjust: Partial<PictureAdjust> = {},
  placement: Partial<Pick<Frame,'game'|'camera'|'split'|'pip'|'hud'|'y'|'color'|'size'>> = {},
  effects: Array<[id:string, at:number, seconds?:number, amount?:number]> = [],
): Card {
  return { id, group, description, recipe: versioned({
    name, frame: {
      aspect, layout, look, caption, game: {x:0,y:0,w:1,h:1}, camera:null, hud:null, split:.36, pip:.3,
      adjust: {...NEUTRAL_ADJUST, ...adjust}, size: caption==='clean'?52:64, y: aspect==='16:9'?.8:.7,
      color: group==='Social'?'#ffcd6b':group==='Action'?'#8adffc':'#fff3d1', ...placement,
    },
    shots: cuts.map(([start,end,speed=1,transition=null])=>({start,end,speed,transition,mute:false})),
    fx: effects.map(([fx,at,seconds,amount])=>({id:fx,at,seconds:seconds??fxSpec(fx)!.seconds,amount:amount??fxSpec(fx)!.amount})),
  }) };
}
/** The lowest version that can hold this recipe. */
function versioned({fx=[],...recipe}: Omit<EditTemplate,'schema'>): EditTemplate {
  const {frame,shots}=recipe;
  const first=!fx.length&&(!frame||(!frame.font&&FIRST_LOOKS.includes(frame.look)&&FIRST_CAPTIONS.includes(frame.caption)))&&
    shots.every(s=>s.transition===null||FIRST_TRANSITIONS.includes(s.transition));
  return first?{schema:'tiltup.template/1',...recipe}:{schema:'tiltup.template/2',...recipe,fx};
}

export const collection: Card[] = [
  builtIn('postcard','Moving postcard','Story','Warm square crop with a soft vignette.','1:1','fill_crop','warm_irl','clean',[],{vignette:.26}),
  builtIn('rush','Jump cut','Action','Fill a portrait frame with bright, clean color and bold captions.','9:16','fill_crop','clean_pop','pop',
    [[0,.2],[.32,.57,1.25],[.71,1,1,'zoom_in']]),
  builtIn('wide','Wide screen','Story','Keep the full frame with a quiet, desaturated look.','16:9','blur_fit','none','clean',[],{saturation:-.38,contrast:.14,vignette:.18}),
  builtIn('read','Caption card','Social','Keep the whole shot. Set a high-contrast caption below it.','9:16','blur_fit','clean_pop','bar'),
  builtIn('day','Day in three','Story','Wide crop with warm color and a soft vignette.','16:9','fill_crop','warm_irl','clean',
    [[0,.24],[.38,.61,1,'dissolve'],[.76,1,1,'dissolve']],{vignette:.18}),
  builtIn('fast','Speed run','Action','Wide crop with vivid color and highlighted captions.','16:9','fill_crop','vivid_gamer','highlight',
    [[0,.22],[.22,.78,2,'whip_pan'],[.78,1,1,'zoom_in']]),
  builtIn('quiet','Silver screen','Story','Black and white with fine grain and a darker edge.','16:9','fill_crop','none','clean',[],{saturation:-1,contrast:.25,grain:.12,vignette:.32}),
  builtIn('talk','Talking point','Social','Fill a portrait frame with highlighted subtitles.','9:16','fill_crop','none','highlight',[],{contrast:.08}),
  builtIn('pulse','Four beats','Action','Square crop with high contrast and bold captions.','1:1','fill_crop','high_contrast','pop',
    [[0,.18],[.24,.41,1.25,'zoom_in'],[.48,.7,1,'whip_pan'],[.78,1,1,'glitch']]),
  builtIn('loop','Quick recap','Social','Keep the whole picture in a square, with captions on a bar.','1:1','blur_fit','clean_pop','bar',
    [[0,.34],[.64,1,1,'dissolve']]),
  builtIn('lift','Slow reveal','Action','Fill a portrait frame with muted, high-contrast color.','9:16','fill_crop','high_contrast','clean',
    [[0,.34],[.34,.62,.5],[.62,1]],{saturation:-.24}),
  builtIn('full','Full story','Social','Show the whole scene with a warm portrait surround.','9:16','blur_fit','warm_irl','pop',[],{vignette:.13}),
  // These are fixed starting boxes. Creators choose where the camera is on
  // their recording. Nothing analyses faces or fetches remote assets.
  builtIn('duo','Facecam stack','Stream','Put the facecam above the action. Set the corner to match your recording.',
    '9:16','stacked_cam_top','none','clean',[],{},
    {camera:{x:0,y:.7,w:.3,h:.3},game:{x:.305,y:.14,w:.39,h:.78},split:.32,y:.77}),
  builtIn('score','Scoreline','Stream','Show a top-center scoreboard between the gameplay and the camera.',
    '9:16','stacked_game_top','clean_pop','highlight',[],{},
    {camera:{x:.7,y:.7,w:.3,h:.3},game:{x:.305,y:.14,w:.39,h:.78},
      hud:{x:.28,y:0,w:.44,h:.12},split:.28,y:.45}),
  builtIn('corner','Corner replay','Stream','Move a corner camera into the square frame.',
    '1:1','pip_corner','clean_pop','pop',[[0,.35],[.35,.66,.5],[.66,1]],{},
    {camera:{x:0,y:0,w:.3,h:.3},game:{x:.305,y:.14,w:.39,h:.78},pip:.28,y:.8}),
  builtIn('last','Final round','Stream','Crop to the middle of the game with vivid color.',
    '9:16','fill_crop','vivid_gamer','pop',[[0,.42,2],[.52,.76,1.25,'whip_pan'],[.76,1,1,'zoom_in']],{},
    {game:{x:.305,y:.14,w:.39,h:.78}}),
  builtIn('widecast','Match recap','Stream','Keep the whole game and its interface in a wide frame.',
    '16:9','blur_fit','none','bar',[[0,.22],[.39,.56,1,'dissolve'],[.68,1,1,'dissolve']]),
  builtIn('reaction','Reaction cut','Stream','Give the camera half the frame, with warm color.',
    '9:16','stacked_cam_top','warm_irl','clean',[[0,.29],[.62,1]],{contrast:.08},
    {camera:{x:.7,y:0,w:.3,h:.3},game:{x:.305,y:.14,w:.39,h:.78},split:.5,y:.76}),

  builtIn('golden','Golden hour','Story','Warm evening light with a slow push in.','9:16','fill_crop','golden','underline',[],{vignette:.18},{color:'#ffd9a0'},
    [['push_in',0,4],['light_leak',.55,2]]),
  builtIn('cinema','Movie still','Story','Cinema bars, cool shadows and quiet words.','16:9','fill_crop','teal_ember','clean',[],{grain:.1,vignette:.2},{},
    [['letterbox',0,30,.5],['fade_in',0],['fade_out',1]]),
  builtIn('memory','Old memory','Story','Faded color and a hazy opening.','1:1','fill_crop','faded','clean',[],{grain:.14},{},
    [['dream',0,3],['fade_out',1]]),
  builtIn('noir','Noir','Story','Hard black and white under a spotlight.','9:16','fill_crop','noir','typed',[],{grain:.16,vignette:.35},{color:'#ffffff'},
    [['spotlight',0,3,.6]]),
  builtIn('field','Out in the field','Story','Green, open and calm, with a handheld feel.','16:9','fill_crop','forest','underline',[],{},{color:'#bfe8a8'},
    [['handheld',0,8,.4]]),
  builtIn('chapters','Three chapters','Story','Three parts, each opening like a page.','9:16','blur_fit','matte','bar',
    [[0,.3],[.35,.65,1,'slide_over'],[.7,1,1,'slide_over']],{},{},[['chapter',0]]),
  builtIn('winter','First snow','Story','Cold light and slow flakes.','9:16','fill_crop','cold_night','clean',[],{vignette:.15},{color:'#d6efff'},
    [['snow',0,10,.5]]),

  builtIn('impact','Impact','Action','A crash zoom, a shockwave and thick words.','9:16','fill_crop','vivid_gamer','one_word',[],{contrast:.08},{color:'#ffe14d'},
    [['crash_zoom',.4],['shockwave',.44]]),
  builtIn('quake','Heavy hit','Action','High contrast and one hard shake.','9:16','fill_crop','bleach','outline',[],{},{color:'#ff6b57'},
    [['quake',.45,1.1]]),
  builtIn('chase','Chase','Action','Speed lines, a wobble and slanted cuts.','9:16','fill_crop','high_contrast','highlight',
    [[0,.26],[.3,.52,1.5,'wipe_slant'],[.56,.76,1.5,'wipe_slant'],[.8,1,1,'zoom_through']],{},{},[['handheld',0,8,.6],['speed_lines',.7]]),
  builtIn('comic','Comic page','Action','Print dots, loud color and sliding pieces.','1:1','fill_crop','candy','block',[],{contrast:.1},{color:'#ffe14d'},
    [['shards',0],['halftone',0,30,.35]]),
  builtIn('count','Countdown','Action','Three, two, one, then a ring.','9:16','blur_fit','arcade','outline',[],{},{},
    [['countdown',0,3]]),
  builtIn('lockon','Target lock','Action','Brackets close on the middle, then a tight push.','9:16','fill_crop','cold_night','pop',[],{},{color:'#8dff9a'},
    [['target',.3],['push_in',.5,3,.7]]),

  builtIn('oneword','One word at a time','Social','Whole picture, one big word on screen.','9:16','blur_fit','clean_pop','one_word',[],{},{color:'#ffffff',y:.72}),
  builtIn('neon','Neon words','Social','Glowing captions over a dark, rich picture.','9:16','fill_crop','midnight','neon',[],{},{color:'#b599ff'}),
  builtIn('follow','Read along','Social','Words fill in as they are said.','9:16','blur_fit','fresh','follow',[],{},{color:'#ffd166'}),
  builtIn('sticker','Sticker notes','Social','Captions on solid color with a tilted tag.','9:16','fill_crop','fresh','block',[],{},{color:'#ff9075'},
    [['tag',.1]]),
  builtIn('quote','Quote card','Social','A soft picture behind a line worth keeping.','1:1','fill_crop','matte','clean',[],{vignette:.3},{},
    [['tilt_shift',0,30,.6],['fade_out',1]]),
  builtIn('typed','Typed out','Social','Words arrive as they are said, on silver.','9:16','fill_crop','silver','typed',[],{},{color:'#ffffff'}),
  builtIn('progress','Stay to the end','Social','A bar shows how much is left.','9:16','blur_fit','clean_pop','highlight',[],{},{},
    [['progress',0,600]]),

  builtIn('neonstack','Neon stack','Stream','Camera on top, violet shadows and glowing words.','9:16','stacked_cam_top','arcade','neon',[],{},
    {camera:{x:0,y:.7,w:.3,h:.3},game:{x:.305,y:.14,w:.39,h:.78},split:.34,y:.76,color:'#b599ff'}),
  builtIn('clutch','Clutch round','Stream','Heartbeat build-up in the middle of the game.','9:16','fill_crop','high_contrast','outline',[],{vignette:.25},
    {game:{x:.305,y:.14,w:.39,h:.78},color:'#ff6b57'},[['heartbeat',.4,3],['spotlight',.4,3,.5]]),
  builtIn('replay','Tape replay','Stream','The whole game on worn tape.','9:16','blur_fit','faded','bar',[],{},{},
    [['tape',0,30,.6],['viewfinder',0,30,.7]]),
  builtIn('talkshow','Side by side talk','Stream','Camera and game share the frame evenly.','9:16','stacked_game_top','fresh','follow',[],{},
    {camera:{x:.7,y:.7,w:.3,h:.3},game:{x:.305,y:.14,w:.39,h:.78},split:.45,y:.52}),

  builtIn('vhs','Worn tape','Retro','Soft lines, drifting color and static.','9:16','fill_crop','faded','bar',[],{},{},
    [['tape',0,30,.7],['tracking',.5],['static',0,.6]]),
  builtIn('reel','Film reel','Retro','Scratches, dust and sprocket holes.','1:1','fill_crop','dusty','clean',[],{},{},
    [['old_film',0,30],['film_strip',0,30]]),
  builtIn('print','Instant print','Retro','Freezes onto a white print, then plays on.','1:1','fill_crop','dusty','clean',[],{},{},
    [['shutter',0],['instant_photo',.05,2.4]]),
  builtIn('duotone','Two inks','Retro','Orange and ink, like a gig poster.','9:16','fill_crop','none','outline',[],{contrast:.1},{color:'#ff9075'},
    [['duo_ember',0,600,1],['halftone',0,600,.3]]),

  builtIn('confetti','Big win','Party','Confetti, bloom and bouncy words.','9:16','fill_crop','candy','pop',[],{},{color:'#ffe14d'},
    [['confetti',.5,3.5],['glow',.5,2]]),
  builtIn('club','Night out','Party','Rolling color over cuts on the beat.','9:16','fill_crop','arcade','neon',
    [[0,.24],[.26,.48,1,'spin'],[.5,.74,1,'light_burn'],[.76,1,1,'iris_open']],{},{color:'#ff8fd0'},[['party',0,30,.5],['pulse',0,8,.3]]),
  builtIn('hearts','For someone','Party','Rose light and floating hearts.','9:16','fill_crop','rose','underline',[],{},{color:'#ffb3cb'},
    [['hearts',.3,3],['petals',0,6,.4]]),
];

function valid(ok:unknown, reason='This isn’t a supported Tiltup template.'): asserts ok {
  if(!ok) throw new Error(reason);
}
function object(v: unknown): v is Record<string,unknown> {
  return typeof v==='object' && !!v && !Array.isArray(v);
}
function fields(v:unknown,names:string): asserts v is Record<string,unknown> {
  valid(object(v)&&Object.keys(v).sort().join(' ')===names.split(' ').sort().join(' '));
}
function num(v:unknown,min:number,max:number): v is number {
  return typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
}
function rect(v:unknown): v is NormalizedRect {
  if(!object(v))return false;
  fields(v,'x y w h');
  return num(v.x,0,1)&&num(v.y,0,1)&&num(v.w,.01,1)&&num(v.h,.01,1)&&v.x+v.w<=1.000001&&v.y+v.h<=1.000001;
}
export function cleanName(v:unknown): string {
  valid(typeof v==='string' && v.trim().length>0 && v.length<=60 &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v),'Give the template a name of 1–60 characters.');
  return v.trim().normalize('NFC');
}
export function parseTemplate(v: unknown): EditTemplate {
  const second=object(v)&&v.schema==='tiltup.template/2';
  fields(v,'schema name frame shots'+(second?' fx':''));
  valid(second||v.schema==='tiltup.template/1');
  const known=(value:unknown,all:readonly string[],first:readonly string[])=>typeof value==='string'&&(second?all:first).includes(value);
  const name=cleanName(v.name);
  const f=v.frame;
  if(f!==null) {
    const lettered=second&&object(f)&&'font' in f;
    fields(f,'aspect layout game camera split pip hud look adjust caption size y color'+(lettered?' font':''));
    valid(!lettered||isCaptionFont(f.font));
    valid(['9:16','16:9','1:1'].includes(String(f.aspect)) && typeof f.aspect==='string');
    valid(typeof f.layout==='string' && ['fill_crop','blur_fit','stacked_cam_top','stacked_game_top','pip_corner'].includes(f.layout));
    valid(rect(f.game) && (f.camera===null||rect(f.camera)) && (f.hud===null||rect(f.hud)));
    valid(f.camera!==null || f.layout==='fill_crop'||f.layout==='blur_fit');
    valid(num(f.split,.2,.6)&&num(f.pip,.18,.5));
    valid(known(f.look,LOOK_IDS,FIRST_LOOKS));
    fields(f.adjust,'exposure contrast saturation grain vignette');
    valid(num(f.adjust.exposure,-1,1)&&num(f.adjust.contrast,-1,1)&&num(f.adjust.saturation,-1,1)&&
      num(f.adjust.grain,0,1)&&num(f.adjust.vignette,0,1));
    valid(known(f.caption,CAPTION_IDS,FIRST_CAPTIONS));
    valid(num(f.size,12,160)&&num(f.y,0,1)&&typeof f.color==='string'&&/^#[\da-f]{6}$/i.test(f.color));
  }
  const shots=v.shots;
  valid(Array.isArray(shots)&&shots.length<=32&&(f!==null||shots.length>0),'Use 1–32 timed shots or a framing template.');
  let end=0;
  for(const shot of shots){
    fields(shot,'start end speed transition mute');
    valid(num(shot.start,end,1)&&num(shot.end,0,1)&&shot.end>shot.start&&num(shot.speed,.25,4)&&typeof shot.mute==='boolean',
      'Timing needs forward, non-overlapping shots at 0.25× to 4× speed.');
    valid(shot.transition===null || (shot.transition!=='flash_cut' && known(shot.transition,TRANSITION_IDS,FIRST_TRANSITIONS)));
    end=shot.end;
  }
  if(!second)return {schema:'tiltup.template/1',name,frame:f as Frame|null,shots};
  const fx=v.fx;
  valid(Array.isArray(fx)&&fx.length<=24&&(f!==null||!fx.length),'Use up to 24 effects, together with a look.');
  for(const item of fx){
    fields(item,'id at seconds amount');
    valid(typeof item.id==='string'&&fxSpec(item.id),'This template uses an effect this version of Tiltup doesn’t have.');
    valid(num(item.at,0,1)&&num(item.seconds,.1,600)&&num(item.amount,0,1));
  }
  return {schema:'tiltup.template/2',name,frame:f as Frame|null,shots,fx};
}

export function fromEdit(state:QuickEditorState, name:string, timing:boolean):EditTemplate {
  if(timing)valid(state.segments.every(s=>!s.ramp&&!isHookSegment(s)&&s.transitionIn!=='flash_cut') &&
    !state.effects.some(e=>e.type==='freeze_frame'),'Save the look only. Ramps, flash cuts, teasers and freezes need manual editing.');
  const total=totalOutputDuration(state);
  return parseTemplate(versioned({
    name,
    frame:{aspect:state.aspect,layout:state.layoutMode,game:{...state.gameRect},
      camera:['stacked_cam_top','stacked_game_top','pip_corner'].includes(state.layoutMode)?{...state.camRect}:null,
      split:state.camSplitRatio,pip:state.pipScale,hud:state.hudRect?{...state.hudRect}:null,look:state.colorLook,
      adjust:{...state.adjust},caption:state.captions.style,size:state.captions.fontSize,y:state.captions.yRatio,color:state.captions.highlightColor,
      ...(state.captions.font==='standard'?{}:{font:state.captions.font})},
    shots:timing?state.segments.map(s=>({start:s.sourceStart/state.sourceDuration,end:s.sourceEnd/state.sourceDuration,
      speed:s.speed,transition:s.transitionIn??null,mute:s.muted})):[],
    fx:state.effects.filter(e=>e.type==='fx'&&e.fx).slice(0,24).map(e=>({id:e.fx!,seconds:Math.min(600,Math.max(.1,e.duration)),
      at:total-e.duration>.01?Math.min(1,Math.max(0,e.start/(total-e.duration))):0,amount:Math.min(1,Math.max(0,e.intensity))})),
  }));
}

/** Extract only the visible timeline rhythm from a plain local draft. No
 * material IDs are followed. No source files, links or embedded assets load.
 * Adjacent boundaries may differ by a microsecond due to rounding. */
function decode(raw:string):unknown {
  valid(raw.length<=maxRead,'Choose a JSON file up to 2 MB.');
  try {return JSON.parse(raw.replace(/^\ufeff/,''));}
  catch {throw Error('Choose readable JSON. Binary and locked drafts aren’t supported.');}
}

export type TemplateSet={schema:'tiltup.set/1';templates:EditTemplate[]};

/** Validate the whole set before presenting any of it for import. */
export function readTemplateFile(raw:string):EditTemplate|TemplateSet {
  const obj=decode(raw);
  if(object(obj)&&obj.schema==='tiltup.set/1') {
    fields(obj,'schema templates');
    valid(Array.isArray(obj.templates)&&obj.templates.length>0&&obj.templates.length<=maxSaved,'Choose a set of 1–40 templates.');
    const templates=obj.templates.map(parseTemplate);
    valid(new Set(templates.map(t=>t.name.toLowerCase())).size===templates.length,'This set has duplicate template names.');
    return {schema:'tiltup.set/1',templates};
  }
  return parseSingle(obj);
}

export function readTemplate(raw:string):EditTemplate {
  return parseSingle(decode(raw));
}

function parseSingle(obj:unknown):EditTemplate {
  valid(object(obj));
  if ('schema' in obj || !Array.isArray(obj.tracks))return parseTemplate(obj);
  valid(obj.tracks.length<=128,'This draft has too many tracks.');
  const tracks=obj.tracks.filter(t=>object(t)&&t.type==='video');
  valid(tracks.length===1,'Choose a draft with one video track.');
  const parts=tracks[0].segments;
  valid(Array.isArray(parts)&&parts.length>=2&&parts.length<=32,'Choose a draft with 2–32 video shots.');
  let end=0;
  const points=parts.map((item,idx)=>{
    const t=object(item)&&item.target_timerange;
    valid(object(t)&&num(t.start,0,86_400_000_000)&&Number.isSafeInteger(t.start)&&
       num(t.duration,1,86_400_000_000)&&Number.isSafeInteger(t.duration),'Expected shot positions in whole microseconds.');
    valid(idx===0||Math.abs(t.start-end)<=1,'Use a continuous video track without gaps or overlaps.');
    end=t.start+t.duration;
    return t.start;
  });
  const length=end-points[0];
  valid(length>0);
  return parseTemplate({schema:'tiltup.template/1',name:'Imported rhythm',frame:null,
    shots:points.map((start,i)=>({start:(start-points[0])/length,end:((points[i+1]??end)-points[0])/length,
      speed:1,transition:null,mute:false}))});
}

export function savedTemplates(raw:string|null): EditTemplate[] {
  if(raw===null)return [];
  valid(raw.length<=maxRead,'The saved template library is too large.');
  const rows:unknown=JSON.parse(raw);
  valid(Array.isArray(rows)&&rows.length<=maxSaved);
  const saved=rows.map(parseTemplate);
  valid(new Set(saved.map(s=>s.name.toLowerCase())).size===saved.length);
  return saved;
}

/**
 * The same recipe looking where the creator's camera and HUD really are. A recipe's own boxes
 * are only a guess for a clip nobody has placed them on, so a box already placed wins.
 */
export function withPlaced(recipe:EditTemplate, placed:PlacedBoxes):EditTemplate {
  const f=recipe.frame;
  if(!f||!((f.camera&&placed.camera)||(f.hud&&placed.hud)))return recipe;
  return {...recipe,frame:{...f,camera:f.camera&&(placed.camera??f.camera),hud:f.hud&&(placed.hud??f.hud)}};
}

/** What a template's timing would do to this clip, in the clip's own source times. */
export type TimingPlan={
  /** Source spans that would no longer play, first to last. */
  removes:Array<{start:number;end:number}>;
  removed:number;
  /** The clip would end up shorter than it is now. */
  shorter:boolean;
  /** One plain sentence or more, ready to show before anything is applied. */
  text:string;
  /** Why the timing can't be used on this edit. */
  disabled?:string;
};

function listOf(items:string[]):string {
  return items.length<2?items.join(''):items.slice(0,-1).join(', ')+' and '+items[items.length-1];
}
const span=(a:number,b:number)=>stageClock(a)+' to '+stageClock(b);

/**
 * Names the footage a template's timing takes out before it is used. The cuts are
 * fixed parts of the clip: nothing here listens for pauses or looks for highlights.
 */
export function timingPlan(base:QuickEditorState, recipe:EditTemplate):TimingPlan|null {
  if(!recipe.shots.length)return null;
  const timed=templateVariant(base,{...recipe,frame:null},'',true);
  if(timed.disabled)return {removes:[],removed:0,shorter:false,text:timed.disabled,disabled:timed.disabled};
  const kept=timed.state.segments;
  const from=base.segments[0].sourceStart, to=base.segments[0].sourceEnd;
  const removes:TimingPlan['removes']=[];
  let at=from;
  for(const s of kept){
    if(s.sourceStart-at>1e-3)removes.push({start:at,end:s.sourceStart});
    at=s.sourceEnd;
  }
  if(to-at>1e-3)removes.push({start:at,end:to});
  const removed=removes.reduce((sum,r)=>sum+r.end-r.start,0);
  const was=totalOutputDuration(base), becomes=totalOutputDuration(timed.state);
  const shorter=was.toFixed(1)!==becomes.toFixed(1)&&becomes<was;
  const paced=kept.filter(s=>s.speed!==1);
  const quiet=kept.filter(s=>s.muted&&!base.segments[0].muted);
  const joins=kept.filter(s=>s.transitionIn).length;
  const parts=[
    was.toFixed(1)+' s '+(was.toFixed(1)===becomes.toFixed(1)?'stays the same length.':'becomes '+becomes.toFixed(1)+' s.'),
    !removes.length?'Nothing is removed.':(removes.length===1?'1 part is':removes.length+' parts are')+' removed: '+
      listOf(removes.map(r=>span(r.start,r.end)))+'.',
    paced.length?'Plays '+listOf(paced.map(s=>span(s.sourceStart,s.sourceEnd)+' at '+s.speed+'×'))+'.':'',
    quiet.length?'Mutes '+listOf(quiet.map(s=>span(s.sourceStart,s.sourceEnd)))+'.':'',
    joins?'Adds '+joins+(joins===1?' transition.':' transitions.'):'',
  ];
  return {removes,removed,shorter,text:parts.filter(Boolean).join(' ')};
}

/**
 * One template on this edit. The look comes first and alone: `timing` is a separate
 * choice the creator makes, since it can take footage out.
 */
export function templateVariant(base:QuickEditorState, recipe:EditTemplate, title='', timing=false):Variant {
  const f=recipe.frame;
  const unavailable=(disabled:string):Variant=>({state:base,hint:disabled,disabled});
  const useCuts=timing&&recipe.shots.length>0;
  const own=base.effects.filter(e=>!fromTemplate(e));
  if(!f&&!useCuts)return unavailable('This template has no look, only cuts and speed. Choose its cuts to try it.');
  if(useCuts){
    const shot=base.segments[0];
    if(base.segments.length!==1||shot.ramp||shot.transitionIn||isHookSegment(shot)||shot.speed!==1||
      own.length||base.stickers.length||base.audio.music||base.audio.sfxCues.length||
      base.captions.lines.length||base.captions.bleep||base.hookHeadline||base.padHits.length||base.chatBurstAt!==null)
      return unavailable('This needs one uncut, normal-speed clip with no words, effects or music yet.');
  }
  let next=base;
  if(f)next={
    ...next,aspect:f.aspect,layoutMode:f.layout,gameRect:{...f.game},camRect:f.camera?{...f.camera}:next.camRect,
    camSplitRatio:f.split,pipScale:f.pip,hudRect:f.hud?{...f.hud}:null,colorLook:f.look,adjust:{...f.adjust},
    captions:{...next.captions,style:f.caption,font:f.font??'standard',fontSize:f.size,yRatio:f.y,highlightColor:f.color},
  };
  if(useCuts){
    const shot=base.segments[0];
    const time=(fraction:number)=>fraction===1?shot.sourceEnd:shot.sourceStart+fraction*(shot.sourceEnd-shot.sourceStart);
    const segments=recipe.shots.map((s,i)=>({
      id:i===0?shot.id:nextEditorId('seg'),sourceStart:time(s.start),sourceEnd:time(s.end),
      speed:s.speed,muted:shot.muted||s.mute,transitionIn:i===0?null:s.transition,
    }));
    if(segments.some(s=>(s.sourceEnd-s.sourceStart)/s.speed<.1 || s.sourceEnd-s.sourceStart<.05 ||
      (s.transitionIn&&(s.sourceEnd-s.sourceStart)/s.speed<.3)))
      return unavailable('This clip is too short for these cuts.');
    next={...next,segments,selectedSegmentId:segments[0].id};
    if(totalOutputDuration(next)>Math.max(600,totalOutputDuration(base)*2))return unavailable('The result would be too long. Trim the clip first.');
  }
  if(f){
    const total=totalOutputDuration(next);
    const added=(recipe.fx??[]).map((item):EditorEffect=>{
      const duration=Math.min(item.seconds,total);
      return {id:nextEditorId(FX_PREFIX),type:'fx',fx:item.id,start:item.at*(total-duration),duration,intensity:item.amount,target:'both'};
    });
    // The creator's own effects stay, and a flash too close to one of theirs is left out.
    if(added.length||own.length!==base.effects.length)next={...next,effects:keepFlashCap([...own,...added])};
  }
  if(title.trim()&&f&&!base.captions.lines.length)next=withCaptionText(next,null,title.trim().slice(0,100));
  const hint=useCuts ? next.segments.length+' shots · '+totalOutputDuration(next).toFixed(1)+' s'+
    (next.segments.some(s=>s.muted)?' · Includes muted audio':''):'Keeps your cuts, speed and sound.';
  return {state:next,hint,focus:0};
}
