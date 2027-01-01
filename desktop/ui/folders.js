'use strict';
// Both the offline contact sheet and Desktop use this view. The caller owns
// persistence. It receives IDs and labels only, never a path or media bytes.
// Desktop also passes `undoable` (a message with a way back), `bulk` (more actions for a
// selection), `total` (how long a selection runs), `incoming` (files from File Explorer) and
// `marked` (told when the selection changes). `lists` gives lists that fill themselves, as
// {title, items:[{id, name, count, kind}]}, and `listed` says whether one of them holds a clip.
function clipFolders({rail, tools, grid, refresh, notify, save, undoable, bulk, total, incoming, marked, lists, listed}) {
  let folders = [], current = '', source = [], matches = [], dragging, busy = false, version = 0;
  let anchor = '', last = '', lasso = null;
  const screen = grid.closest('dialog'), scroller = screen || document.scrollingElement;
  const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
  const selected = new Set();
  const make = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const glyphs = {
    folder:'M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18',
    inbox:'M3 13l3-9h12l3 9v6H3v-6Zm0 0h6l1 3h4l1-3h6',
    library:'M3 4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 14h7v6h-7z',
    plus:'M5 12h14M12 5v14', edit:'M4 16 16 4a3 3 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
    add:'M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7ZM9 13h6m-3-3v6',
    video:'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm6 4v6l5-3z',
    gif:'M19 8.5A8 8 0 0 0 4.6 11M5 15.5A8 8 0 0 0 19.4 13M19 4v4.5h-4.5M5 20v-4.5h4.5',
    picture:'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM3.5 17l5-5 3.5 3.5 2.500-2.500 5.500 5M15.500 9h.01',
    sound:'M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4',
    site:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18M12 3c3 2.700 3.800 6 3.800 9s-.8 6.300-3.800 9c-3-2.700-3.800-6-3.800-9S9 5.700 12 3Z',
    check:'m5 12 4 4L19 6', down:'m6 9 6 6 6-6'
  };
  function icon(key) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [name,value] of Object.entries({viewBox:'0 0 24 24',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round',fill:'none','aria-hidden':'true'}))svg.setAttribute(name,value);
    const p=document.createElementNS(svg.namespaceURI,'path');
    p.setAttribute('d',glyphs[key]);svg.append(p);return svg;
  }
  function button(title, click, glyph, compact=false) {
    const b=make('button');b.type='button';
    if(glyph)b.append(icon(glyph));
    if(compact){ b.setAttribute('aria-label',title);b.title=title; }
    else b.append(make('span',title));
    b.onclick=click;
    return b;
  }
  const lookup=id=>folders.find(x=>x.id===id), isList=id=>id.includes(':');
  const label=ids=>ids.length===1?'1 clip':ids.length+' clips';
  const titles=new Map();
  // One clip is named, so it is clear which one went where.
  const named=ids=>{
    const name=ids.length===1&&titles.get(ids[0]);
    return name?'“'+(name.length>44?name.slice(0,28)+'…'+name.slice(-13):name)+'”':label(ids);
  };
  const path=(row,items=folders)=>{
    const result=[];
    while(row&&result.length<5){
      result.unshift(row.name);
      row=items.find(f=>f.id===row.parent);
    }
    return result;
  };
  const ordered=()=>folders.slice().sort((a,b)=>path(a).join('/').localeCompare(path(b).join('/'),undefined,{numeric:true}));
  const panel=make('div',undefined,'ms-tree'), tree=make('nav');
  tree.setAttribute('aria-label','Clip folders');
  const open=button('Folders',()=>unfold(!panel.classList.contains('expanded')),'folder');
  // A long list that was scrolled leaves its button in view when it closes.
  function unfold(on) {
    panel.classList.toggle('expanded',on);open.setAttribute('aria-expanded',String(on));
    if(!on)rail.parentElement.scrollTop=0;
  }
  open.append(icon('down'));open.className='ms-picker';open.setAttribute('aria-expanded','false');
  const create=button('New folder',()=>editor('create',[...selected]),'plus');
  create.className='ms-new';create.setAttribute('aria-haspopup','dialog');
  const hint=make('p',undefined,'ms-hint');hint.hidden=true;hint.setAttribute('aria-hidden','true');
  panel.append(open,tree,create,hint);rail.append(panel);
  const modal=make('dialog',undefined,'ms-folder-dialog');
  modal.setAttribute('aria-labelledby','ms-folder-title');
  document.body.append(modal);
  modal.oncancel=e=>{if(busy)e.preventDefault();};
  const form=make('form');
  modal.append(form);
  function pick(id) {
    current=id;selected.clear();unfold(false);
    refresh(true);
    const target=open.offsetWidth ? open : [...tree.querySelectorAll('[data-folder]')].find(el=>el.dataset.folder===current);
    target?.focus({preventScroll:true});
  }
  function navigation() {
    tree.replaceChildren();
    function entry(id,name,count,kind) {
      const row=make('div',undefined,'ms-folder-row');
      const b=button(name,()=>pick(id),kind);
      b.dataset.folder=id;b.title=name;b.setAttribute('aria-current',String(id===current));
      if(id===current)open.querySelector('span').textContent=name;
      const total=make('small',String(count));total.setAttribute('aria-hidden','true');b.append(total);
      row.append(b);
      if (kind==='folder') {
        const item=lookup(id);
        row.dataset.level=String(path(item).length);
        b.title=path(item).join(' / ');
        const edit=button('Edit folder '+name,()=>editor('edit',[],item),'edit',true);
        edit.setAttribute('aria-haspopup','dialog');edit.className='ms-rename';row.append(edit);
        liftable(b,()=>{
          const ghost=make('div',undefined,'ms-ghost ms-ghost-folder');
          ghost.append(icon('folder'),make('span',name));
          return {what:{folder:id},ghost};
        });
      }
      // Nothing can be put into a list that fills itself. Files dropped there join the library.
      if(isList(id))row.classList.add('ms-auto');
      else target(b,e=>plan(e,id,kind),total,row);
      tree.append(row);
    }
    entry('','Library',source.length,'library');
    entry('unfiled','Unfiled',source.filter(id=>!folders.some(f=>f.members.includes(id))).length,'inbox');
    tree.append(make('h3','Folders'));
    for(const f of ordered())entry(f.id,f.name,f.members.length,'folder');
    if(!folders.length)tree.append(make('p','Group clips by project, topic or client.'));
    // A person's own folders come first. These need no care, so they can wait below.
    for(const {title,items} of lists?.()||[]){
      if(!items.length)continue;
      tree.append(make('h3',title,'ms-auto'));
      for(const {id,name,count,kind} of items)entry(id,name,count,kind);
    }
  }
  /* ---------- Dragging ---------- */
  // Every drag has a keyboard way too: Add to folder, New folder and Edit folder.
  // Clips never leave the window this way, so the drag is the app's own and not the system's: it works for every kind
  // of pointer, and what is held can spring into the folder or back to where it was.
  let hold=null;
  function liftable(el,begin) {
    el.dataset.drag='';
    el.addEventListener('pointerdown',e=>{
      if(e.button||e.pointerType==='touch'||busy||lasso||hold||e.target.closest('input,.ms-check,.shelfStar,.shelfQuick,.shelfDots'))return;
      hold={el,begin,x:e.clientX,y:e.clientY,shiftKey:e.shiftKey};
      addEventListener('pointermove',carry);addEventListener('pointerup',drop);
      addEventListener('pointercancel',letGo);
      addEventListener('keydown',keys,true);addEventListener('keyup',keys,true);
    });
  }
  function carry(e) {
    Object.assign(hold,{px:e.clientX,py:e.clientY,shiftKey:e.shiftKey});
    // Let go where this window could not see it.
    if(!e.buttons)return letGo();
    if(!hold.ghost){
      if(Math.hypot(e.clientX-hold.x,e.clientY-hold.y)<6)return;
      const {what,ghost,done}=hold.begin();
      dragging=what;hold.ghost=ghost;hold.done=done;
      hold.el.dispatchEvent(new Event('ms-lift',{bubbles:true}));
      (screen||document.body).append(ghost);
      document.documentElement.classList.add('ms-carrying');
      rail.style.minHeight=rail.offsetHeight+'px';
      const narrow=open.offsetWidth;
      panel.classList.add('lifting');
      if(narrow)present();
      // The folders are where it can go. They come into view if the panel was scrolled past them.
      else if(what.folder===undefined)rail.scrollTop=rail.scrollHeight>rail.clientHeight ? tree.querySelector('h3:not(.ms-auto)').offsetTop-tree.offsetTop : 0;
      if(!calm())ghost.animate([{scale:.6,opacity:0},{scale:1,opacity:1}],{duration:260,easing:spring()});
      requestAnimationFrame(creep);
    }
    aim();
  }
  // A narrow window keeps its folders closed behind their button. They open right there for the drop, where a person
  // already looks for them. Where the button is scrolled away, or opening it would push the clips about, they rise
  // from the bottom edge instead. Folders that were open and in sight stay put.
  function present() {
    const top=grid.offsetTop;
    hold.opened=hold.rose=!panel.classList.contains('expanded');
    panel.classList.add('staying');unfold(true);
    if(inSight()&&grid.offsetTop===top)return;
    hold.rose=true;
    panel.classList.remove('staying');
    if(hold.opened)unfold(false);
  }
  // The folders as they lie on the screen: the list with its button, New folder and the line below.
  function over({px,py},near=0) {
    const r=panel.getBoundingClientRect(), box=rail.parentElement.getBoundingClientRect();
    const fixed=getComputedStyle(panel).position==='fixed';
    const top=fixed?r.top:Math.max(r.top,box.top), bottom=fixed?r.bottom:Math.min(r.bottom,box.bottom);
    return px>r.left-near&&px<r.right+near&&py>top-near&&py<bottom+near;
  }
  // Which row the pointer is on. The whole line counts, its pencil and the edge beside it too. Folders that
  // opened under a hand which has hardly moved take nothing yet.
  const below=({px,py,rose,far})=>{
    if(rose&&!far)return;
    const row=at=>targets.get(document.elementFromPoint(at,py)?.closest('[data-drop]'));
    if(row(px))return row(px);
    const r=tree.getBoundingClientRect();
    return over({px,py})?row(r.x+r.width/2):undefined;
  };
  function aim() {
    const {px,py,ghost,shiftKey}=hold;
    hold.far||=Math.hypot(px-hold.x,py-hold.y)>=24;
    const at=below(hold);
    // Its own property, so growing or shrinking the picture never moves it from the hand.
    ghost.style.translate=(px-20)+'px '+(py-20)+'px';
    // Over the folders it steps aside, so their names can be read.
    ghost.classList.toggle('aside',over(hold));
    if(hold.at&&hold.at!==at)hold.at.off();
    hold.at=at;
    hold.act=at?at.over({shiftKey}):null;
    if(!hold.act)say('');
  }
  // The top of the open list, as far as the person scrolled it, can be reached: it isn't under the header.
  function inSight() {
    const {top}=rail.parentElement.getBoundingClientRect();
    const row=[...tree.querySelectorAll('[data-folder]')].find(row=>row.getBoundingClientRect().top>=top), r=row?.getBoundingClientRect();
    return !!r&&row.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }
  // A long list of folders moves on by itself near its ends. Rows still rising into place come to a pointer that waits.
  function creep() {
    if(!hold?.ghost)return;
    for(const box of [tree,rail,rail.parentElement]){
      const r=box.getBoundingClientRect(), {px,py}=hold;
      if(box.scrollHeight<=box.clientHeight+1||px<r.left||px>r.right||py<r.top-24||py>r.bottom+24)continue;
      const by=py<r.top+36?-7:py>r.bottom-36?7:0;
      if(by)box.scrollTop+=by;
    }
    if(below(hold)!==hold.at)aim();
    requestAnimationFrame(creep);
  }
  function keys(e) {
    if(e.key==='Shift'&&hold.ghost){hold.shiftKey=e.type==='keydown';aim();}
    if(e.key!=='Escape'||e.type!=='keydown'||!hold.ghost)return;
    e.preventDefault();e.stopPropagation();letGo();
    addEventListener('pointerup',hush,{capture:true,once:true});
  }
  function unhold() {
    removeEventListener('pointermove',carry);removeEventListener('pointerup',drop);
    removeEventListener('pointercancel',letGo);
    removeEventListener('keydown',keys,true);removeEventListener('keyup',keys,true);
    const was=hold;hold=null;
    if(was?.ghost){was.at?.off();was.done?.();if(was.opened)unfold(false);land();}
    return was;
  }
  // The press that carried a clip is not a click on it.
  function hush() {
    const quiet=e=>{e.preventDefault();e.stopImmediatePropagation();};
    addEventListener('click',quiet,{capture:true,once:true});
    setTimeout(()=>removeEventListener('click',quiet,true));
  }
  function drop(e) {
    if(hold.ghost){
      Object.assign(hold,{px:e.clientX,py:e.clientY,shiftKey:e.shiftKey});aim();
      hush();
    }
    // Somebody who lets a clip go this close to the folders meant one of them. Ctrl+Z still undoes the change before it.
    const meant=hold.ghost&&dragging.clips&&hold.far&&over(hold,16), {act}=hold;
    const run=act?.run, to=hold.at?.el.getBoundingClientRect(), stays=panel.classList.contains('staying'), was=unhold();
    if(!was.ghost)return;
    away(was,run&&to);
    if(!run){
      if(meant)notify((act?.text?act.text.replace(/\.$/,'')+'. ':'')+'Nothing was moved.'+(act?'':' Let go on a folder’s name.'));
      return;
    }
    void run({shiftKey:was.shiftKey});
    // Open folders lie over the clips here. Once one has taken the drop they make way for the notice and its Undo.
    if(stays&&panel.classList.contains('expanded'))open.onclick();
  }
  function letGo() { const was=unhold();if(was?.ghost)away(was); }
  // Into the folder that took it, or back to where it was picked up.
  function away({ghost,x,y,px,py},to) {
    if(calm())return ghost.remove();
    const end=to?{x:to.left+26,y:to.top+to.height/2}:{x,y};
    ghost.style.translate='none';ghost.classList.remove('aside');ghost.classList.add('going');
    ghost.animate([{transform:`translate(${px-20}px,${py-20}px)`,opacity:1},{transform:`translate(${end.x-20}px,${end.y-20}px) scale(${to?.15:.8})`,opacity:to?.4:0}],
      {duration:to?220:260,easing:'cubic-bezier(.33,0,.2,1)',fill:'forwards'}).finished.finally(()=>ghost.remove());
  }
  const spring=()=>getComputedStyle(document.documentElement).getPropertyValue('--ms-spring').trim()||'ease-out';
  function land() {
    dragging=null;
    document.documentElement.classList.remove('ms-carrying');
    panel.classList.remove('lifting','staying');rail.style.minHeight='';
    say('');
    for(const el of panel.querySelectorAll('.over'))el.classList.remove('over');
  }
  // The clips under the pointer, up to three deep, with a count when there are more.
  function stack(ids) {
    const ghost=make('div',undefined,'ms-ghost'), cards=[...grid.querySelectorAll('[data-folder-card]')];
    for(const id of ids.slice(0,3).reverse()){
      const from=cards.find(c=>c.dataset.folderCard===id)?.querySelector('canvas,img');
      const copy=make('canvas');copy.width=144;copy.height=81;
      try{ if(from){const scale=Math.max(144/from.width,81/from.height),w=from.width*scale,h=from.height*scale;copy.getContext('2d').drawImage(from,72-w/2,40.5-h/2,w,h);} }catch{ /* A picture that isn't ready stays blank. */ }
      ghost.append(copy);
    }
    if(ids.length>1)ghost.append(make('b',String(ids.length)));
    return ghost;
  }
  // The line stays for the whole drag: rows must not shift under the pointer.
  function say(text) {
    if(!text&&dragging)text=dragging.folder?'Drop on a folder to nest it.':'Drop on a folder to file '+label(dragging.clips)+'.';
    hint.textContent=text;hint.hidden=!text;
  }
  // One rule for every row: it turns to paper, counts what it would take and says so below.
  const targets=new WeakMap();
  function target(el,plan,total,line=el) {
    const count=total?.textContent;
    const off=()=>{if(!el.classList.contains('over'))return;el.classList.remove('over');if(total)total.textContent=count;say('');};
    const over=e=>{
      const act=plan(e);
      if(!act?.run)off();
      if(act)say(act.text);
      if(!act?.run)return act;
      el.classList.add('over');
      if(total&&act.count)total.textContent='+'+act.count;
      return act;
    };
    line.dataset.drop='';targets.set(line,{el,over,off});
    // Files from File Explorer still come the system's way.
    el.ondragover=e=>{
      const act=over(e);
      if(!act?.run)return;
      e.preventDefault();e.stopPropagation();
      e.dataTransfer.dropEffect='copy';
    };
    el.ondragleave=e=>{if(!el.contains(e.relatedTarget)){off();say('');}};
    el.ondrop=e=>{
      const act=plan(e);off();
      if(!act?.run)return;
      e.preventDefault();e.stopPropagation();land();void act.run(e);
    };
  }
  function plan(e,id,kind) {
    const row=kind==='folder'?lookup(id):null;
    if(!dragging){
      if(kind==='inbox'||!incoming?.takes(e))return null;
      return {text:row?'Add to the library and '+row.name:'Add to the library',run:e=>incoming.drop(e,id)};
    }
    if(dragging.folder){
      const moved=lookup(dragging.folder), parent=row?id:'';
      if(!moved||kind==='inbox'||moved.id===id)return null;
      if(row&&path(row).length&&within(row,moved.id))return {text:'A folder can’t go inside itself.'};
      if(moved.parent===parent)return {text:moved.name+' is already here.'};
      const next=folders.map(f=>f.id===moved.id?{...f,parent}:f), problem=issue(next);
      if(problem)return {text:problem};
      return {text:row?'Move inside '+row.name:'Move to the top',
        run:()=>commit(next,row?'Moved '+moved.name+' inside '+row.name+'.':'Moved '+moved.name+' to the top.')};
    }
    const ids=dragging.clips, here=lookup(current);
    if(kind==='library')return here?{text:'Take '+label(ids)+' out of '+here.name,run:()=>file(ids,current,true)}:null;
    if(kind==='inbox'){
      const filed=ids.filter(id=>folders.some(f=>f.members.includes(id)));
      if(!filed.length)return null;
      return {count:filed.length,text:'Take '+label(filed)+' out of every folder',run:()=>commit(
        folders.map(f=>({...f,members:f.members.filter(id=>!filed.includes(id))})),'Took '+label(filed)+' out of every folder.')};
    }
    const fresh=ids.filter(id=>!row.members.includes(id)).length, moves=e.shiftKey&&here&&here!==row;
    if(!fresh&&!moves)return {text:'Already in '+row.name+'.'};
    return {count:fresh,
      text:(moves?'Move ':'Add ')+label(ids)+' to '+row.name+(here&&here!==row&&!moves?'. Hold Shift to move.':''),
      run:()=>file(ids,row.id,false,moves)};
  }
  function within(row,id){while(row){if(row.id===id)return true;row=lookup(row.parent);}return false;}
  target(create,()=>dragging?.clips?{text:'Start a folder with '+label(dragging.clips),
    run:()=>{const ids=held;editor('create',ids);}}:null);
  let held=[];

  /* ---------- Selecting ---------- */
  function toggle(id,range) {
    if(range&&anchor&&matches.includes(anchor))return reach(id);
    if(selected.has(id))selected.delete(id);else selected.add(id);
    anchor=last=id;selection();
  }
  // Shift takes everything between the last pick and this one.
  function reach(id,from) {
    if(!matches.includes(anchor))anchor=from||id;
    const [a,b]=[matches.indexOf(anchor),matches.indexOf(id)].sort((x,y)=>x-y);
    for(const one of matches.slice(a,b+1))selected.add(one);
    last=id;
    selection();
  }
  function clear(focus) {
    selected.clear();selection();
    if(focus)grid.querySelector('[data-pick]')?.focus({preventScroll:true});
  }
  // Drag a box over empty space to pick what it touches. Shift or Ctrl adds to the selection.
  const field=grid.closest('.ms-content')||grid;
  field.addEventListener('pointerdown',e=>{
    if(e.pointerType!=='mouse'||e.button||busy||lasso||!grid.querySelector('[data-pick]'))return;
    if(!grid.contains(e.target)&&e.target!==field)return;
    if(e.target.closest('button,a,input,select,textarea,label,[data-drag]'))return;
    const adds=e.shiftKey||e.ctrlKey||e.metaKey;
    lasso={x:e.clientX,y:e.clientY+scroller.scrollTop,at:e,before:[...selected],base:adds?[...selected]:[],adds,cards:[],box:null};
    addEventListener('pointermove',sweep);
    addEventListener('pointerup',settle);
    addEventListener('pointercancel',settle);
    addEventListener('keydown',abandon,true);
  });
  // A press on empty space starts a box, not a text selection.
  field.addEventListener('mousedown',e=>{
    if(!lasso)return;
    e.preventDefault();
    if(grid.contains(document.activeElement)&&document.activeElement.matches('input'))document.activeElement.blur();
  });
  function sweep(e) {
    lasso.at=e;
    if(lasso.box)return;
    if(Math.hypot(e.clientX-lasso.x,e.clientY+scroller.scrollTop-lasso.y)<6)return;
    lasso.box=make('div',undefined,'ms-lasso');
    (screen||document.body).append(lasso.box);
    requestAnimationFrame(draw);
  }
  function draw() {
    if(!lasso?.box)return;
    const {clientX:px,clientY:py}=lasso.at, edge=72;
    const push=py<edge?py-edge:py>innerHeight-edge?py-innerHeight+edge:0;
    if(push)scroller.scrollTop+=Math.max(-22,Math.min(22,push/3));
    const top=scroller.scrollTop, y=lasso.y-top;
    const l=Math.min(lasso.x,px), t=Math.min(y,py), w=Math.abs(px-lasso.x), h=Math.abs(py-y);
    Object.assign(lasso.box.style,{left:l+'px',top:t+'px',width:w+'px',height:h+'px'});
    if(lasso.cards.length!==grid.children.length)lasso.cards=[...grid.children].map(card=>{
      const r=card.getBoundingClientRect();
      return {id:card.dataset.folderCard,l:r.left,r:r.right,t:r.top+top,b:r.bottom+top};
    });
    const hit=lasso.cards.filter(c=>c.id&&c.r>l&&c.l<l+w&&c.b>t+top&&c.t<t+h+top).map(c=>c.id);
    selected.clear();
    for(const id of [...lasso.base,...hit])selected.add(id);
    mark();
    requestAnimationFrame(draw);
  }
  function release() {
    removeEventListener('pointermove',sweep);removeEventListener('pointerup',settle);
    removeEventListener('pointercancel',settle);removeEventListener('keydown',abandon,true);
    const was=lasso;lasso=null;was?.box?.remove();return was;
  }
  function settle(e) {
    const was=release();
    if(!was.box){if(!was.adds&&e.type==='pointerup'&&selected.size)clear();return;}
    anchor=last=[...selected].at(-1)||'';
    selection();
    [...grid.querySelectorAll('[data-pick]')].find(b=>b.dataset.pick===anchor)?.focus({preventScroll:true});
  }
  function abandon(e) {
    if(e.key!=='Escape')return;
    e.preventDefault();e.stopPropagation();
    const was=release();
    selected.clear();for(const id of was.before)selected.add(id);
    selection();
  }

  // `deep` also looks in the folders inside this one, as a search does.
  function contains(id,deep) {
    if(!current)return true;
    if(isList(current))return listed(current,id);
    if(current==='unfiled')return !folders.some(f=>f.members.includes(id));
    return folders.some(f=>(f.id===current||deep&&under(f))&&f.members.includes(id));
  }
  function under(f) {
    for(let up=lookup(f.parent),n=0;up&&n<5;up=lookup(up.parent),n++)if(up.id===current)return true;
    return false;
  }
  function selection() {
    const ids=[...selected], held=tools.contains(document.activeElement);
    tools.replaceChildren();tools.hidden=!ids.length;
    // The next Shift selection starts fresh once nothing is picked.
    if(!ids.length)anchor='';
    if(ids.length){
      const all=matches.every(id=>selected.has(id));
      const selectAll=button('Select all',()=>{matches.forEach(id=>selected.add(id));selection();});
      selectAll.hidden=all;selectAll.className='ms-all';
      const add=button('Add to folder',()=>editor(folders.length?'file':'create',ids),'add');
      add.className='ms-primary';
      // The ticks cover the lengths on the cards, so the bar says how long the selection runs.
      const length=total?.(ids);
      tools.append(make('strong',ids.length+' selected'+(length?' · '+length+(ids.length>1?' total':''):'')),selectAll,add);
      if(lookup(current)){
        tools.append(button('Take out of folder',()=>file(ids,current,true)));
      }
      for(const {title,run} of bulk?.(ids)||[])tools.append(button(title,run));
      tools.append(button('Clear',()=>clear(true)));
    }
    mark();
    if(held&&ids.length)tools.querySelector('.ms-primary').focus({preventScroll:true});
  }
  function mark() {
    for(const b of grid.querySelectorAll('[data-pick]')){
      const yes=selected.has(b.dataset.pick);
      b.setAttribute('aria-checked',String(yes));
      b.closest('[data-folder-card]').classList.toggle('is-selected',yes);
    }
    grid.classList.toggle('selecting',selected.size>0);marked?.();
  }
  // The first Esc clears a selection. With none, it closes the library.
  // Esc is taken as a key where it can be. Each cancel event turned down makes the browser count one
  // window fewer, and after two of them a single Esc closes a menu and the library behind it.
  const shelf=document.getElementById('shelf');
  shelf.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.defaultPrevented||!selected.size||e.target.matches('input')&&e.target.value||shelf.querySelector(':popover-open'))return;
    e.preventDefault();clear(true);
  });
  shelf.addEventListener('cancel',e=>{
    if(e.target!==e.currentTarget||!selected.size)return;
    e.preventDefault();clear(true);
  });
  function decorate(card,id,title,handle) {
    card.dataset.folderCard=id;
    const b=button('Select '+title,e=>toggle(id,e.shiftKey),'check',true);
    b.dataset.pick=id;b.className='ms-check';b.setAttribute('role','checkbox');
    card.prepend(b);
    // Ctrl and Shift pick a clip from its picture, as they do in File Explorer.
    handle.addEventListener('click',e=>{
      if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey)return;
      e.preventDefault();e.stopImmediatePropagation();toggle(id,e.shiftKey);
    },true);
    titles.set(id,title);
    // The picture and the name both carry the clip.
    liftable(card,()=>{
      const ids=selected.has(id)?matches.filter(one=>selected.has(one)):[id];
      held=ids;
      for(const one of grid.querySelectorAll('[data-folder-card]'))one.classList.toggle('is-lifted',ids.includes(one.dataset.folderCard));
      return {what:{clips:ids},ghost:stack(ids),done:()=>{for(const one of grid.querySelectorAll('.is-lifted'))one.classList.remove('is-lifted');}};
    });
  }
  function mount(all,filtered) {
    source=all;matches=filtered;
    for(const id of selected)if(!matches.includes(id))selected.delete(id);
    if(lasso)release();
    navigation();selection();
  }
  function reset(data) {
    version++; folders=data; current='';selected.clear();anchor='';
    if(hold)unhold();else land();
    if(lasso)release();
    unfold(false);
    if(modal.open)modal.close();
  }
  function issue(next){
    if(next.length>100)return 'You can keep up to 100 folders.';
    const seen=new Set();
    for(const f of next) {
      if(!f.name||f.name.trim()!==f.name||f.name.length>60||/[\\/\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(f.name))
        return 'Use 1–60 characters without slashes or control characters.';
      const key=f.parent+'/'+f.name.normalize('NFC').toLowerCase();
      if(seen.has(key))return 'That name is already in use here.';
      seen.add(key);
      if(path(f,next).length>4)return 'Folders can be up to four levels deep.';
    }
  }
  async function commit(next, message, destination=current, undoing=false, took='', back=[]) {
    if(busy)return;
    const snapshot=version, before=folders;
    busy=true;
    for(const control of form.elements)control.disabled=true;
    try{
      const problem=issue(next);if(problem)throw Error(problem);
      await save(folders,next);
      if(snapshot!==version)return;
      folders=next;selected.clear();
      if(modal.open)modal.close();
      const changed=current!==destination;
      current=destination;refresh(changed);
      // The folder that took it says so.
      if(took&&!calm())[...tree.querySelectorAll('[data-folder]')].find(el=>el.dataset.folder===took)
        ?.animate([{background:'var(--ms-band)',color:'var(--ms-on-band,#201c1f)',scale:1.03},{scale:1}],{duration:700,easing:spring()});
      if(undoable&&!undoing)undoable(message,()=>commit(before,'Undone.',!lookup(current)||before.some(f=>f.id===current)?current:'',true));
      else notify(message);
      const card=back.map(id=>id&&grid.querySelector('[data-pick="'+id+'"]')).find(Boolean);
      const target=card || (open.offsetWidth ? open : tree.querySelector('[aria-current=true]'));
      target?.focus({preventScroll:true});
    } catch(e){
      if(snapshot!==version)return;
      const msg=e?.message || String(e);
      if(modal.open)form.querySelector('[role=alert]').textContent=msg;
      else notify(msg);
    } finally {
      busy=false;
      for(const control of form.elements)control.disabled=false;
    }
  }
  let filedIn='';   // the folder clips went to last, offered first
  function file(ids,target,remove,move=false) {
    const item=lookup(target);
    if(!item||!ids.length)return;
    const next=folders.map(f=>{
      if((remove&&f.id===target)||(move&&f.id===current))return {...f,members:f.members.filter(id=>!ids.includes(id))};
      if(f.id===target)return {...f,members:[...new Set([...f.members,...ids])]};
      return f;
    });
    if(!remove)filedIn=target;
    // Back to the clips: to the first of these, or to the one that takes its place.
    const at=matches.indexOf(matches.find(id=>ids.includes(id))), after=matches.slice(at+1).find(id=>!ids.includes(id))||matches.slice(0,Math.max(at,0)).findLast(id=>!ids.includes(id));
    const delta=Math.abs(next.find(f=>f.id===target).members.length-item.members.length);
    return commit(next,remove?'Removed '+named(ids)+' from '+item.name+'.':move?'Moved '+named(ids)+' to '+item.name+'.':
delta?'Added '+(ids.length===1?named(ids):delta+(delta===1?' clip':' clips'))+' to '+item.name+'.':'Already in '+item.name+'.',current,false,remove?'':target,[ids[0],after]);
  }

  function editor(mode,ids,item) {
    if(busy)return;
    const editing=mode==='edit', choosing=mode==='file', deleting=mode==='delete';
    const title=make('h2',editing?'Edit folder':deleting?'Delete folder?':choosing?'Add '+label(ids):'New folder');
    title.id='ms-folder-title';form.replaceChildren(title);
    const input=make('input');input.type='text';input.maxLength=60;input.autocomplete='off';
    input.value=item?.name||'';input.required=true;
    const parent=make('select');
    const field=(text,node)=>{const l=make('label',text);l.append(node);form.append(l);};
    const canDelete=item&&!folders.some(x=>x.parent===item.id);
    const move=make('input');move.type='checkbox';
    if(deleting) {
      form.append(make('p','“'+item.name+'” will be removed. Its clips stay in your library and on disk.'));
    } else {
      if(!choosing){field('Folder name',input);parent.add(new Option('Library',''));}
      const nested=new Set(item?[item.id]:[]);
      for(const f of ordered()){
        if(nested.has(f.parent))nested.add(f.id);
        if(!choosing&&(nested.has(f.id)||path(f).length>=4))continue;
        if(choosing&&f.id===current)continue;
        const opt=new Option(path(f).join(' / '),f.id);parent.add(opt);
        if(choosing?f.id===filedIn:f.id===(item?.parent??current))opt.selected=true;
      }
      if(choosing&&!parent.options.length)return editor('create',ids);
      field(choosing?'Folder':'Inside',parent);
      if(choosing)form.append(button('New folder',()=>editor('create',ids),'plus'));
      if(ids.length&&lookup(current)&&!editing&&choosing){
        const l=make('label','Move out of '+lookup(current).name,'ms-move');l.prepend(move);
        if(window.ticketMark){move.className='stubbox';move.after(ticketMark());}
        form.append(l);
      }
      if(editing){
        if(canDelete)form.append(button('Delete folder…',()=>editor('delete',[],item)));
        else form.append(make('p','Move subfolders out before deleting this folder.'));
      }else form.append(make('p',ids.length?'Organize '+label(ids)+' without moving the original files.':'Files stay in their original locations.'));
    }
    const error=make('div');error.setAttribute('role','alert');
    const cancel=button('Cancel',()=>modal.close());
    const submit=make('button',deleting?'Delete folder':editing?'Save changes':choosing?'Add to folder':ids.length?'Create and add':'Create folder','ms-primary');
    submit.type='submit';move.onchange=()=>{submit.textContent=move.checked?'Move to folder':'Add to folder';};
    const buttons=make('div',undefined,'ms-submit');buttons.append(cancel,submit);form.append(error,buttons);
    form.onsubmit=e=>{
      e.preventDefault();if(busy)return;
      if(choosing)return file(ids,parent.value,false,move.checked);
      if(deleting)return commit(folders.filter(f=>f.id!==item.id),'Folder deleted. No files were removed.',current===item.id?item.parent:current);
      const name=input.value.trim().normalize('NFC');
      if(editing)return commit(folders.map(f=>f.id===item.id?{...f,name,parent:parent.value}:f),'Folder updated.');
      const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
      return commit([...folders,{name,parent:parent.value,id,members:ids}],ids.length?'Created '+name+' with '+label(ids)+'.':'Created '+name+'.',ids.length?id:current);
    };
    if(!modal.open)modal.showModal();
    (deleting?cancel:choosing?parent:input).focus();
    if(editing)input.select();
  }
  // File clips that just arrived, and open that folder.
  function put(ids,target,message) {
    const item=lookup(target);
    if(!item)return;
    return commit(folders.map(f=>f===item?{...f,members:[...new Set([...f.members,...ids])]}:f),message(item.name),target);
  }
  return {reset,mount,decorate,contains,mark,reach,clear,put,show:pick,
    // The names of every folder a clip is in, and of the folders around those.
    over(id){return folders.filter(f=>f.members.includes(id)).flatMap(f=>path(f));},
    // Select exactly these.
    pick(ids){selected.clear();for(const id of ids)if(matches.includes(id))selected.add(id);anchor=last=ids.at(-1);selection();},
    // Add these to the selection, or take them out of it.
    choose(ids,on){for(const id of ids)if(on&&matches.includes(id))selected.add(id);else selected.delete(id);if(on)anchor=last=ids.at(-1);selection();},
    get current(){return current;},
    get picked(){return matches.filter(id=>selected.has(id));},
    get dragging(){return !!dragging;},
    // The clip selected last, while it is still selected.
    get last(){return selected.has(last)?last:'';},
    file(ids){editor(folders.length?'file':'create',ids);},
    // Fresh folder data after an undo. The open folder stays open.
    sync(data){folders=data;if(current&&current!=='unfiled'&&!isList(current)&&!lookup(current))current='';},
    get open(){return modal.open;},get busy(){return busy;},
    get name(){return lookup(current)?.name;},
    leave(){ current=''; selected.clear(); },
    forget(id){ folders=folders.map(f=>({...f,members:f.members.filter(member=>member!==id)}));selected.delete(id); }
  };
}
