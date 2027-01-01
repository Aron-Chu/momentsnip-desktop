import { useMemo, useRef, useState, type MutableRefObject } from 'react';
import { placedBoxes, type WallState } from './formats';
import { TRANSITIONS } from './labels';
import { type QuickEditorState, type TransitionKind } from './model';
import { gamePan, visibleGameRect, withGamePan } from './stageFrame';
import {
  collection, fromEdit, maxRead, maxSaved, parseTemplate, readTemplateFile, savedTemplates,
  templateStoreKey, templateVariant, timingPlan, withPlaced, type Card, type EditTemplate, type TemplateSet,
} from './templates';
import './templates.css';

type Filter = 'All' | 'Story' | 'Action' | 'Social' | 'Stream' | 'Retro' | 'Party' | 'Saved';
type Task = 'create' | 'copy' | 'delete' | 'set' | null;
const noPreviews: never[]=[];
type Options = {
  wall:WallState;
  visible:boolean;
  state:QuickEditorState;
  sourceAspect:number;
  thumbs:MutableRefObject<Array<HTMLCanvasElement | null>>;
  restart:()=>void;
};
function readSaved() {
  try {
    const raw=localStorage.getItem(templateStoreKey);
    return {raw, saved:savedTemplates(raw), readable:true};
  } catch { return {raw:null, saved:[], readable:false}; }
}
function download(t:EditTemplate|TemplateSet) {
  const blob=new Blob([JSON.stringify(t,null,2)],{type:'application/json'});
  const link=document.createElement('a');
  link.download=t.schema==='tiltup.set/1'?'Tiltup-saved-templates.json':'Tiltup-template.json';
  link.href=URL.createObjectURL(blob);
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),30_000);
}

export function useTemplateGallery({visible,state,wall,sourceAspect,thumbs,restart}:Options) {
  const [library,setLibrary]=useState(()=>visible?readSaved():{raw:null,saved:[],readable:true});
  const [filter,setFilter]=useState<Filter>('All');
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState(collection[0].id);
  const [imported,setImported]=useState<EditTemplate|null>(null);
  const [pendingSet,setPendingSet]=useState<EditTemplate[]>([]);
  const [corner,setCorner]=useState('');
  const [score,setScore]=useState('');
  const [timing,setTiming]=useState(false);
  const [transition,setTransition]=useState<'original' | 'none' | TransitionKind>('original');
  const [pan,setPan]=useState<number|null>(null);
  const [caption,setCaption]=useState('');
  const [task,setTask]=useState<Task>(null);
  const [name,setName]=useState('');
  const [includeCuts,setIncludeCuts]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const custom=(recipe:EditTemplate):Card=>({
    recipe,id:'saved:'+recipe.name,group:'Saved',description:recipe.frame?'Your framing and look, ready for another clip.':'Holds cuts and speed only, with no look.',
  });
  const cards=useMemo<Card[]>(()=>{
    if(!visible)return [];
    const user=library.saved.map(custom);
    const staged:Card[]=imported?[{recipe:imported,id:'imported',group:'Import',
      description:imported.frame?'Imported Tiltup template.':'Holds cuts and speed only. No media, effects or sound were imported.'}]:[];
    const list=filter==='All'?[...staged,...collection,...user]:filter==='Saved'?user:collection.filter(x=>x.group===filter);
    const terms=query.trim().toLowerCase().split(/\s+/);
    return list.filter(c=>{
      const termsOfCard=[c.recipe.name,c.group,c.description,c.recipe.frame?.aspect,c.recipe.frame?.look,c.recipe.frame?.caption].join(' ').toLowerCase();
      return terms.every(x=>termsOfCard.includes(x));
    });
  },[visible,query,filter,imported,library]);
  const placed=useMemo(()=>placedBoxes(state,wall),[state,wall]);
  const active=cards.find(c=>c.id===selected)??cards[0];
  const recipe=useMemo(()=>{
    if(!active)return null;
    // A corner or scoreboard picked here is newer than the box on the clip.
    const original=withPlaced(active.recipe,{camera:corner?null:placed.camera,hud:score?null:placed.hud});
    const shots=transition==='original'?original.shots:original.shots.map((s,i)=>({
      ...s,transition:i>0&&transition!=='none'?transition:null,
    }));
    const frame=original.frame;
    if(!frame)return {...original,shots};
    const camera=corner&&frame.camera?{...frame.camera,
      x:corner.endsWith('right')?1-frame.camera.w:0,y:corner.startsWith('bottom')?1-frame.camera.h:0,
    }:frame.camera;
    const hud=score==='off'?null:!score||!frame.hud?frame.hud:
      {...frame.hud,y:score==='top'?0:1-frame.hud.h};
    const game=pan===null?frame.game:withGamePan({...state,layoutMode:frame.layout,gameRect:frame.game,
      aspect:frame.aspect,camSplitRatio:frame.split,hudRect:hud},sourceAspect,pan).gameRect;
    return {...original,shots,frame:{...frame,game,camera,hud}};
  },[active,transition,pan,sourceAspect,state,corner,score,placed]);
  const proposals=useMemo(()=>cards.map(card=>({
    id:card.id, name:card.recipe.name, proposal:card===active&&recipe?templateVariant(state,recipe,caption,timing):templateVariant(state,withPlaced(card.recipe,placed),caption),
  })),[cards,state,caption,active,recipe,timing,placed]);
  const plan=useMemo(()=>recipe&&timingPlan(state,recipe),[state,recipe]);
  const current=proposals.find(p=>p.id===active?.id);
  const blocked=!current||!!task||busy||!!current.proposal.disabled;
  function reset(id='') {
    restart();setTiming(false);setPan(null);setCorner('');setTransition('original');setSelected(id);setError('');setMessage('');setTask(null);
    setPendingSet([]);setScore('');
  }
  function browse(group:Filter, search:string, id='') {
    setQuery(search);setFilter(group);reset(id);
    scroll.current?.scrollTo({top:0,left:0});
  }
  function prepare(which:Task) {
    restart();setTask(which);setName(which==='copy'?active.recipe.name:'');
    if(!which)setPendingSet([]);
    setError('');setMessage('');setIncludeCuts(false);
  }
  function persist(next:EditTemplate[]) {
    if(!library.readable)throw Error('Template storage is unavailable. Check storage access for this device.');
    if(next.length>maxSaved)throw Error('This library holds '+maxSaved+' templates. Delete one first.');
    if(localStorage.getItem(templateStoreKey)!==library.raw)
      throw Error('Templates changed in another window. Close and reopen Templates.');
    const raw=JSON.stringify(next);
    const saved=savedTemplates(raw);
    localStorage.setItem(templateStoreKey,raw);
    setLibrary({raw,saved,readable:true});
  }
  const incoming=pendingSet.filter(t=>!library.saved.some(v=>v.name.toLowerCase()===t.name.toLowerCase()));
  const slots=maxSaved-library.saved.length;
  function save() {
    try {
      if(task==='set'){
        if(!incoming.length || incoming.length>slots)return;
        persist([...incoming,...library.saved]);
        browse('Saved','',custom(incoming[0]).id);
        setMessage('Added '+incoming.length+(incoming.length===1?' template.':' templates.')+' Existing templates are unchanged.');
        return;
      }
      if(task==='delete'){
        if(active?.group!=='Saved')return;
        persist(library.saved.filter(t=>t.name!==active.recipe.name));
        browse('Saved','');setMessage('Template removed. Your clips are unchanged.');return;
      }
      const next=task==='create'?fromEdit(state,name,includeCuts):parseTemplate({...recipe,name});
      if(library.saved.some(c=>c.name.toLowerCase()===next.name.toLowerCase()))
        throw Error('A template with that name already exists. Choose a different name.');
      persist([next,...library.saved]);
      browse('Saved','',custom(next).id);
      setMessage('Saved on this device.');
    } catch(e){ setError(e instanceof Error && !(e instanceof DOMException)?e.message:'Couldn’t save. Check available browser storage.'); }
  }
  async function load(file?:File) {
    if(!file||busy)return;
    reset(selected);setBusy(true);
    try {
      if(file.size>maxRead)throw Error('Choose a JSON file up to 2 MB.');
      const recipe=readTemplateFile(await file.text());
      if(recipe.schema==='tiltup.set/1'){
        setPendingSet(recipe.templates);
        prepare('set');
        return;
      }
      setImported(recipe);browse('All','','imported');
      setMessage(recipe.frame?'Previewing an imported template. Save a copy to keep it.':'Timing fitted to this clip. No referenced files were opened.');
    } catch(e){setError(e instanceof Error?e.message:'Couldn’t read this template.');}
    finally{setBusy(false);}
  }
  const frame=active?.recipe.frame;
  const shots=active?.recipe.shots??[];
  const crop=frame&&current&&!current.proposal.disabled?visibleGameRect(current.proposal.state,sourceAspect):null;
  const cropControl=crop&&(crop.w<.999||crop.h<.999)?gamePan(crop):null;
  const gallery=visible&&<section className="tpl-choices" aria-label="Browse templates">
    {!task?<><div className="tpl-find">
      <input aria-label="Search templates" type="search" placeholder="Search" value={query} maxLength={80} disabled={busy}
        onChange={e=>browse(filter,e.currentTarget.value)} />
      {filter==='Saved'&&library.saved.length?
        <button type="button" disabled={busy} onClick={()=>download({schema:'tiltup.set/1',templates:library.saved})}
          title="Download all saved templates without footage or caption text">Download set</button>:
        <button type="button" disabled={busy} onClick={()=>prepare('create')}>Save this edit</button>}
      <button type="button" disabled={busy} onClick={()=>input.current?.click()} title="Tiltup templates or a plain local draft with one video track">Import</button>
      <input type="file" hidden accept=".json,application/json" aria-label="Choose template file" ref={input}
        onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';void load(file);}} />
    </div>
    <div className="tpl-tabs" role="group" aria-label="Template categories">
      {(['All','Stream','Story','Action','Social','Retro','Party','Saved'] as const).map(key=>
        <button type="button" key={key} aria-pressed={filter===key} disabled={busy} onClick={()=>browse(key,'')}>{key}
          {key==='All'&&<small> {collection.length+library.saved.length+(imported?1:0)}</small>}
          {key==='Saved'&&library.saved.length>0&&<small> {library.saved.length}</small>}</button>)}
    </div></>:null}
    {!task&&<div className="rm-recipes tpl-list" ref={scroll}>
      {cards.map((card,i)=>{
        const spec=card.recipe;
        return <button className="rm-recipe" type="button" key={card.id} aria-pressed={active===card} disabled={busy}
          title={spec.name} aria-label={spec.name} onClick={()=>reset(card.id)}>
          <canvas width="1" height="1" aria-hidden="true" ref={canvas=>{thumbs.current[i]=canvas;}} />
          <span>{spec.name}</span>
          <small>{spec.frame?.aspect||'Timing'} · {spec.frame?.camera?'Camera':spec.shots.length?'Optional cuts':'Look only'}</small>
        </button>;
      })}
      {!cards.length&&<div className="tpl-blank"><strong>{query?'No templates match':'No saved templates yet'}</strong>
        <p>{query?'Try another name, shape or look.':'Save the framing and color of the clip you’re editing. Reuse it with another video.'}</p>
        <button type="button" onClick={()=>query?browse('All',''):prepare('create')}>{query?'Clear search':'Save this edit'}</button>
      </div>}
    </div>}

    {task&&<form className="tpl-form" onSubmit={e=>{e.preventDefault();save();}}>
      {task==='set'?<>
        <h3>Import saved templates</h3>
        <p>{incoming.length} new · {pendingSet.length-incoming.length} already saved · {slots} {slots===1?'space':'spaces'} left</p>
        <ul className="tpl-import-list" aria-label="Templates in this set">{pendingSet.map(item=>
          <li key={item.name}><bdi>{item.name}</bdi><small>{incoming.includes(item)?item.frame?.aspect||'Timing':'Already saved'}</small></li>)}</ul>
        <p>{!incoming.length?'All names are already saved. Your templates will stay as they are.':incoming.length>slots?
          'There isn’t enough space for this set. Remove some saved templates first.':
          'Save these on this device. Names you already have will be skipped. This won’t change your current edit.'}</p>
      </>:task==='delete'?<>
        <h3>Delete “{active.recipe.name}”?</h3><p>The template will leave this device. Your clips and edits stay in place.</p>
      </>:<>
        <h3>{task==='create'?'Save your current edit':'Keep a copy'}</h3>
        <label>Template name<input type="text" autoFocus value={name} placeholder="Friday highlights" required maxLength={60}
          onChange={e=>setName(e.currentTarget.value)} /></label>
        {task==='create'&&<>
          <label className="rm-confirm"><input type="checkbox" checked={includeCuts} onChange={e=>setIncludeCuts(e.currentTarget.checked)} />Include cuts, speed, mutes and transitions</label>
          <p>Save the framing, color and caption style from your timeline. Cuts scale to the next clip.</p>
        </>}
        <p>Saved here on this device. Video, audio files, stickers, effects and caption text stay out of the template.</p>
      </>}
      <div className="tpl-buttons">
        <button type="button" autoFocus={task==='set'||task==='delete'} onClick={()=>prepare(null)}>Cancel</button>
        <button type="submit" className="pe-primary" disabled={task==='set'&&(!incoming.length||incoming.length>slots||!library.readable)}>
          {task==='set'?'Add to saved':task==='delete'?'Delete template':'Save template'}</button>
      </div>
    </form>}
    {!task&&active&&current&&<div className="tpl-detail">
      <div className="tpl-row">
        <strong>{active.recipe.name}</strong>
        {active.group==='Saved'?<button type="button" onClick={()=>prepare('delete')}>Delete…</button>:
          <button type="button" onClick={()=>prepare('copy')}>Save a copy</button>}
        <button type="button" title="Download this template without media or caption text" onClick={()=>recipe&&download(recipe)}>Download JSON</button>
      </div>
      <p>{active.description}</p>
      {plan&&<fieldset className="tpl-timing">
        <legend>Cuts and speed</legend>
        <label><input type="radio" name="tpl-timing" checked={!timing} onChange={()=>{restart();setTiming(false);}}/>
          <span>Keep my timing<small>{frame?'Only the look changes. Nothing is cut.':'This template has no look to use without its cuts.'}</small></span></label>
        <label data-off={!!plan.disabled||undefined}><input type="radio" name="tpl-timing" checked={timing} disabled={!!plan.disabled}
          onChange={()=>{restart();setTiming(true);}}/>
          <span>{plan.shorter?'Use the shorter cut':'Use its cuts and speed'}<small>{plan.text}</small></span></label>
        <div className="tpl-beats" aria-hidden="true">{shots.map(s=><span key={s.start}
          style={{left:(s.start*100)+'%',width:((s.end-s.start)*100)+'%'}}/>)}</div>
      </fieldset>}
      <p role="status">{timing||!plan?current.proposal.hint:''}</p>
      {timing&&shots.length>1&&<label className="tpl-title">
        <span>Transitions</span>
        <select value={transition} onChange={e=>{restart();setTransition(e.currentTarget.value as typeof transition);}}>
          <option value="original">As designed</option><option value="none">Straight cuts</option>
          {TRANSITIONS.filter(x=>x.id!=='flash_cut').map(x=><option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </label>}
      {frame?.camera&&<div className="tpl-source">
        <label className="tpl-title">
        <span>Facecam source</span>
        <select value={corner} onChange={e=>{restart();setCorner(e.currentTarget.value);}}>
          <option value="">{placed.camera?'Where you placed it':'As designed'}</option><option value="top-left">Top left</option>
          <option value="top-right">Top right</option><option value="bottom-left">Bottom left</option>
          <option value="bottom-right">Bottom right</option>
        </select>
        </label>
        {frame.hud&&<label className="tpl-title">
          <span>Scoreboard</span>
          <select value={score} onChange={e=>{restart();setScore(e.currentTarget.value);}}>
            <option value="">{placed.hud?'Where you placed it':'As designed'}</option><option value="top">Top</option>
            <option value="bottom">Bottom</option><option value="off">Hide strip</option>
          </select>
        </label>}
      </div>}
      {cropControl&&<label className="tpl-title">
        <span>Crop {cropControl.axis==='x'?'left / right':'up / down'}</span>
        <input type="range" min="0" max="100" step="1" value={pan??cropControl.value}
          onChange={e=>{restart();setPan(e.currentTarget.valueAsNumber);}} />
        <output>{pan??cropControl.value}%</output>
      </label>}
      {frame&&!state.captions.lines.length&&<label className="tpl-title">
        <span>Caption</span><input type="text" value={caption} placeholder="Add your words" maxLength={100}
          onChange={e=>{restart();setCaption(e.currentTarget.value);}} />
      </label>}
    </div>}
    <div className="tpl-message">
      {error?<p role="alert">{error}</p>:message?<p role="status">{message}</p>:!library.readable?
        <p role="alert">Saved templates are unavailable. You can still use a built-in look.</p>:
        !task&&<details><summary>Which files can I import?</summary>
          <p>Open a Tiltup template, a saved set or a plain draft in JSON, up to 2 MB. Drafts supply the timing of 2–32 adjoining shots on one video track. All shots use your current clip. Media, music and effects stay out.</p>
        </details>}
    </div>
  </section>;
  const showBase=task==='create'||task==='set'||!current;
  const changes=[active?.recipe.name??'Template'];
  if(timing&&plan&&!plan.disabled)changes.push(plan.removes.length?'Removed '+plan.removed.toFixed(1)+' s':'Changed the speed');
  return {gallery,changes,saving:!!task,timed:timing&&!!plan&&!plan.disabled,proposals:task?noPreviews:proposals,blocked,
    current:showBase?{name:'Current edit',proposal:{state,hint:'',needs:undefined,disabled:undefined}}:current};
}
