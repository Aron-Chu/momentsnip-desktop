'use strict';
// Both the offline contact sheet and Desktop use this view. The caller owns
// persistence. It receives IDs and labels only, never a path or media bytes.
// Desktop also passes `undoable` (a message with a way back), `bulk` (more actions for a
// selection) and `incoming` (files from File Explorer).
function clipFolders({rail, tools, grid, refresh, notify, save, undoable, bulk, incoming}) {
  let folders = [], current = '', source = [], matches = [], dragging, busy = false, version = 0;
  let anchor = '', lasso = null;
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
  const lookup=id=>folders.find(x=>x.id===id);
  const label=ids=>ids.length===1?'1 clip':ids.length+' clips';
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
  const open=button('Folders',()=>{ const on=panel.classList.toggle('expanded');open.setAttribute('aria-expanded',String(on));},'folder');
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
    current=id;selected.clear();panel.classList.remove('expanded');open.setAttribute('aria-expanded','false');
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
        b.draggable=true;
        b.ondragstart=e=>{
          if(!start(e,{folder:id},'move'))return;
          const ghost=make('div',undefined,'ms-ghost ms-ghost-folder');
          ghost.append(icon('folder'),make('span',name));lift(e,ghost);
        };
        b.ondragend=land;
      }
      target(b,e=>plan(e,id,kind),total);
      tree.append(row);
    }
    entry('','Library',source.length,'library');
    entry('unfiled','Unfiled',source.filter(id=>!folders.some(f=>f.members.includes(id))).length,'inbox');
    tree.append(make('h3','Folders'));
    for(const f of ordered())entry(f.id,f.name,f.members.length,'folder');
    if(!folders.length)tree.append(make('p','Group clips by project, topic or client.'));
  }
  /* ---------- Dragging ---------- */
  // Every drag has a keyboard way too: Add to folder, New folder and Edit folder.
  function start(e,what,effect) {
    if(busy||lasso){e.preventDefault();return false;}
    dragging=what;
    // Never put a filename, clip ID or local address on the OS dragboard.
    e.dataTransfer.clearData();e.dataTransfer.setData('application/x-momentsnip-selection','clips');
    e.dataTransfer.effectAllowed=effect;
    // A narrow window keeps its folders closed, so they rise from the bottom edge for the drop.
    // The browser ends a drag whose source moves during dragstart, hence the wait.
    setTimeout(()=>{
      if(!dragging)return;
      rail.style.minHeight=rail.offsetHeight+'px';
      panel.classList.add('lifting');
      say('');
    });
    return true;
  }
  function land() {
    dragging=null;
    panel.classList.remove('lifting');rail.style.minHeight='';
    say('');
    for(const el of panel.querySelectorAll('.over'))el.classList.remove('over');
  }
  function lift(e,ghost) {
    (screen||document.body).append(ghost);
    e.dataTransfer.setDragImage(ghost,20,20);
    setTimeout(()=>ghost.remove());
  }
  // The clips under the pointer, up to three deep, with a count when there are more.
  function stack(ids) {
    const ghost=make('div',undefined,'ms-ghost'), cards=[...grid.querySelectorAll('[data-folder-card]')];
    for(const id of ids.slice(0,3).reverse()){
      const from=cards.find(c=>c.dataset.folderCard===id)?.querySelector('canvas,img');
      const copy=make('canvas');copy.width=144;copy.height=81;
      try{ if(from)copy.getContext('2d').drawImage(from,0,0,144,81); }catch{ /* A picture that isn't ready stays blank. */ }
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
  function target(el,plan,total) {
    const count=total?.textContent;
    const off=()=>{if(!el.classList.contains('over'))return;el.classList.remove('over');if(total)total.textContent=count;say('');};
    el.ondragover=e=>{
      const act=plan(e);
      if(act)say(act.text);
      if(!act?.run){off();if(act)say(act.text);return;}
      e.preventDefault();e.stopPropagation();
      e.dataTransfer.dropEffect=act.effect||'copy';
      el.classList.add('over');
      if(total&&act.count)total.textContent='+'+act.count;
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
      return {effect:'move',text:row?'Move inside '+row.name:'Move to the top',
        run:()=>commit(next,row?'Moved '+moved.name+' inside '+row.name+'.':'Moved '+moved.name+' to the top.')};
    }
    const ids=dragging.clips, here=lookup(current);
    if(kind==='library')return here?{effect:'move',text:'Take '+label(ids)+' out of '+here.name,run:()=>file(ids,current,true)}:null;
    if(kind==='inbox'){
      const filed=ids.filter(id=>folders.some(f=>f.members.includes(id)));
      if(!filed.length)return null;
      return {effect:'move',count:filed.length,text:'Take '+label(filed)+' out of every folder',run:()=>commit(
        folders.map(f=>({...f,members:f.members.filter(id=>!filed.includes(id))})),'Took '+label(filed)+' out of every folder.')};
    }
    const fresh=ids.filter(id=>!row.members.includes(id)).length, moves=e.shiftKey&&here&&here!==row;
    if(!fresh&&!moves)return {text:'Already in '+row.name+'.'};
    return {effect:moves?'move':'copy',count:fresh,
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
    anchor=id;selection();
  }
  // Shift takes everything between the last pick and this one.
  function reach(id,from) {
    if(!matches.includes(anchor))anchor=from||id;
    const [a,b]=[matches.indexOf(anchor),matches.indexOf(id)].sort((x,y)=>x-y);
    for(const one of matches.slice(a,b+1))selected.add(one);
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
    if(e.target.closest('button,a,input,select,textarea,label,[draggable=true]'))return;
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
    anchor=[...selected].at(-1)||'';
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

  function contains(id) {
    return !current || (current==='unfiled' ? !folders.some(f=>f.members.includes(id)) : lookup(current)?.members.includes(id));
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
      tools.append(make('strong',ids.length+' selected'),selectAll,add);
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
    grid.classList.toggle('selecting',selected.size>0);
  }
  // The first Esc clears a selection. With none, it closes the library.
  document.getElementById('shelf').addEventListener('cancel',e=>{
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
    handle.draggable=true;
    handle.ondragstart=e=>{
      const ids=selected.has(id)?matches.filter(one=>selected.has(one)):[id];
      if(!start(e,{clips:ids},'copyMove'))return;
      held=ids;lift(e,stack(ids));
      for(const one of grid.querySelectorAll('[data-folder-card]'))one.classList.toggle('is-lifted',ids.includes(one.dataset.folderCard));
    };
    handle.ondragend=()=>{for(const one of grid.querySelectorAll('.is-lifted'))one.classList.remove('is-lifted');land();};
  }
  function mount(all,filtered) {
    source=all;matches=filtered;
    for(const id of selected)if(!matches.includes(id))selected.delete(id);
    if(lasso)release();
    navigation();selection();
  }
  function reset(data) {
    version++; folders=data; current='';selected.clear();anchor='';
    land();if(lasso)release();
    panel.classList.remove('expanded');open.setAttribute('aria-expanded','false');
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
  async function commit(next, message, destination=current, undoing=false) {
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
      if(undoable&&!undoing)undoable(message,()=>commit(before,'Undone.',!lookup(current)||before.some(f=>f.id===current)?current:'',true));
      else notify(message);
      const target=open.offsetWidth ? open : tree.querySelector('[aria-current=true]');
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
  function file(ids,target,remove,move=false) {
    const item=lookup(target);
    if(!item||!ids.length)return;
    const next=folders.map(f=>{
      if((remove&&f.id===target)||(move&&f.id===current))return {...f,members:f.members.filter(id=>!ids.includes(id))};
      if(f.id===target)return {...f,members:[...new Set([...f.members,...ids])]};
      return f;
    });
    const delta=Math.abs(next.find(f=>f.id===target).members.length-item.members.length);
    return commit(next,remove?'Removed '+label(ids)+' from '+item.name+'.':move?'Moved '+label(ids)+' to '+item.name+'.':
      delta?'Added '+delta+(delta===1?' clip':' clips')+' to '+item.name+'.':'Already in '+item.name+'.');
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
        if(!choosing&&f.id===(item?.parent??current))opt.selected=true;
      }
      if(choosing&&!parent.options.length)return editor('create',ids);
      field(choosing?'Folder':'Inside',parent);
      if(choosing)form.append(button('New folder',()=>editor('create',ids),'plus'));
      if(ids.length&&lookup(current)&&!editing&&choosing){
        const l=make('label','Move out of '+lookup(current).name,'ms-move');l.prepend(move);form.append(l);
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
  return {reset,mount,decorate,contains,mark,reach,clear,put,get current(){return current;},
    get picked(){return matches.filter(id=>selected.has(id));},
    get dragging(){return !!dragging;},
    file(ids){editor(folders.length?'file':'create',ids);},
    // Fresh folder data after an undo. The open folder stays open.
    sync(data){folders=data;if(current&&current!=='unfiled'&&!lookup(current))current='';},
    get open(){return modal.open;},get busy(){return busy;},
    get name(){return lookup(current)?.name;},
    leave(){ current=''; selected.clear(); },
    forget(id){ folders=folders.map(f=>({...f,members:f.members.filter(member=>member!==id)}));selected.delete(id); }
  };
}
