'use strict';
// Contact sheet actions resolve opaque library IDs in the native process.
(() => {
  const dialog = $('shelf'), list = $('shelfFiles'), search = $('shelfSearch');
  const type = $('shelfType'), order = $('shelfSort'), status = $('shelfStatus');
  const box = $('assistantBox'), cancel = $('offerEnd'), confirm = $('offerConfirm');
  const check = $('offerCheck'), note = $('offerNote');
  const samplesButton = $('shelfSamples'), myNote = $('localNote').textContent;
  const viewer = $('viewer'), film = $('viewerVideo'), gif = $('viewerGif');
  const back = $('viewerBack'), notice = $('viewerNote');
  const menu = $('shelfMenu'), undoButton = $('shelfUndo');
  let samples = false;
  // Clips join the list 24 at a time as it scrolls. Twelve posters outside the window stay ready.
  const pageSize = 24, KEEP = 12, LARGE = 128 * 1024 * 1024;
  const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const keep = (key,value) => { try { localStorage.setItem(key,value); } catch { /* This visit only. */ } };
  const dates = new Intl.DateTimeFormat(undefined, {month:'short',day:'numeric',year:'numeric'});
  const names = new Intl.Collator(undefined, {numeric:true,sensitivity:'base'});
  let generation = 0, visit = 0, count, rows = [], found = [], selected, expiry, active = false;
  let pending = false, observer, drawing = false, shown = [], playing = null, turn = 0;
  // A 500-item shelf would otherwise keep 110 MiB of canvas pixels alive.
  // Retain one page of recently seen posters beyond the visible rows.
  const thumbnails = new Map(), recent = new Set();
  const canDraw = (canvas, revision) => revision === generation && dialog.open &&
    canvas.isConnected && canvas.hasAttribute('data-near');
  function releasePoster(canvas) {
    canvas.width = canvas.height = 0;
    delete canvas.dataset.ready;
  }
  function preparePoster(canvas) {
    canvas.width = 320;
    canvas.height = 180;
    return canvas.getContext('2d');
  }
  const make = (tag, text) => {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    return item;
  };
  // Messages go where the person is looking: the open clip, or the list.
  function report(text) {
    (viewer.open ? notice : status).textContent = text;
    if (!viewer.open) undoButton.hidden = true;
  }
  // One step back, for whatever changed last: the button beside the message, or Ctrl+Z.
  let undo = null;
  function undoable(text,run) { report(text); undo = run; undoButton.hidden = false; }
  function stepBack() {
    const run = undo;
    if (!run || pending || folders.busy) return;
    undo = null;undoButton.hidden = true;
    if (document.activeElement === document.body || document.activeElement === undoButton) search.focus({preventScroll:true});
    return run();
  }
  undoButton.onclick = stepBack;
  function glyph(name, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const use = document.createElementNS(svg.namespaceURI,'use');
    use.setAttribute('href','#i-'+name);
    svg.setAttribute('aria-hidden','true');
    if (cls) svg.setAttribute('class',cls);
    svg.append(use);
    return svg;
  }
  const nameOf = row => row.title || row.filename;
  const timeOf = row => {
    const s = Math.max(1,Math.round(row.durationMs/1000)), h = Math.floor(s/3600);
    return (h ? h+':'+pad(Math.floor(s/60)%60) : Math.floor(s/60))+':'+pad(s%60);
  };
  const folders = clipFolders({
    rail:$('shelfFolders'),tools:$('shelfBulk'),grid:list,notify:report,undoable,
    bulk:ids => {
      const chosen = rows.filter(row=>ids.includes(row.id)), ready = chosen.filter(row=>row.status==='ready');
      const starred = chosen.every(row=>row.favorite);
      return [
        ...(ready.length ? [{title:ready.length===1?'Copy file':'Copy files',run:()=>action(()=>copyFiles(ready.map(row=>row.id)))}] : []),
        {title:starred?'Remove favorites':'Favorite',run:()=>action(()=>favorite(ids,!starred))},
        {title:'Remove from library',run:()=>action(()=>forget(ids))},
      ];
    },
    incoming:{takes:e=>takesFiles()&&carries(e,'Files'),drop:(e,folder)=>takeFiles(e.dataTransfer.files,folder)},
    refresh(changed) {
      if (!dialog.open) return;
      if (changed) {search.value='';type.value='';count=pageSize;}
      render();
    },
    save(previous,next) {
      if (!dialog.open || pending || samples) throw Error('Wait for the library to finish, then try again.');
      return invoke('library_organize',{previous,next});
    }
  });
  async function action(run) {
    if (pending || folders.busy || !dialog.open) return;
    const session = visit;
    pending = true;
    dialog.setAttribute('aria-busy','true');
    try { await run(); }
    catch (err) { if (session === visit) report(String(err)); }
    finally {
      pending = false;
      dialog.removeAttribute('aria-busy');
      if (late) void refresh();
    }
  }
  function closeOffer() {
    clearTimeout(expiry);
    selected = null;
    box.hidden = true;
    if (active) void invoke('assistant_stop').catch(() => report('Close Momentsnip to stop assistant access.'));
    active = false;
  }
  function invite(clip) {
    if (active) return report('Stop the current offer before choosing another video.');
    report('');
    selected = clip;
    box.hidden = false;
    check.hidden = true;
    confirm.hidden = false;
    cancel.textContent = 'Cancel';
    note.textContent = 'Offer “' + clip.filename + '” to a local assistant? Apps running as you can see its duration and dimensions, and request that Tiltup open it. No video, filename or path is shared. You decide whether to open it.';
    focusEl(cancel);
    box.scrollIntoView({block:'nearest'});
  }
  cancel.onclick = () => {
    if (pending) return;
    const text = active ? 'Offer ended.' : 'Nothing was shared.';
    closeOffer(); report(text); search.focus();
  };
  confirm.onclick = () => action(async () => {
    if (!selected || active) return;
    const current = selected;
    await invoke('assistant_offer', {id:current.id});
    if (selected !== current || !dialog.open) { await invoke('assistant_stop'); return; }
    active = true;
    report('Waiting for a request.');
    confirm.hidden = true;
    check.hidden = false;
    note.textContent = 'Offering “' + current.filename + '” for 10 minutes. Ask your connected assistant to open the clip in Tiltup, then check for its request here.';
    cancel.textContent = 'Stop sharing';
    focusEl(check);
    expiry = setTimeout(() => { closeOffer(); report('Offer expired.'); search.focus(); }, 600000);
  });
  check.onclick = () => action(async () => {
    if (!active) return;
    const current = selected;
    const result = await invoke('assistant_check').catch(err => { closeOffer(); throw err; });
    if (!dialog.open || current !== selected) return;
    if (result === 'waiting') { report('No request yet.'); return; }
    closeOffer();
    report(result === 'opened' ? 'Sent to Tiltup.' : result === 'declined' ? 'Request declined.' : 'Offer expired.');
    search.focus();
  });
  // Bound both the decoder concurrency and the number of retained images.
  // GIFs are still posters, including when reduced motion is on.
  async function pump() {
    if (drawing) return;
    drawing = true;
    try {
      while (thumbnails.size) {
        const [canvas,row] = thumbnails.entries().next().value;
        const revision = generation;
        thumbnails.delete(canvas);
        if (!canDraw(canvas,revision) || canvas.dataset.ready) continue;
        if (row.kind === 'sound') {
          drawNote(preparePoster(canvas));
          canvas.dataset.ready = '1';
          continue;
        }
        try {
          const data = await invoke('library_thumbnail',{id:row.id});
          if (!canDraw(canvas,revision)) continue;
          if (!await paintPoster(canvas,row,data,()=>canDraw(canvas,revision))) continue;
          canvas.dataset.ready = '1';
          canvas.removeAttribute('title');
        } catch { releasePoster(canvas); canvas.title = 'Preview unavailable'; }
      }
    } finally { drawing = false; }
  }

  // Also draws the background and Saved lately on the start screen.
  async function paintPoster(canvas,row,data,wanted=()=>true) {
    if (row.credit || row.kind === 'gif') {
      const bitmap = await createImageBitmap(new Blob([data],{type:row.credit?'image/webp':'image/gif'}));
      try {
        if (!wanted()) return false;
        const ctx = preparePoster(canvas);
        const scale = Math.min(canvas.width/bitmap.width, canvas.height/bitmap.height);
        const w = bitmap.width*scale, h = bitmap.height*scale;
        ctx.drawImage(bitmap,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
      } finally { bitmap.close(); }
    } else {
      const rgba = new Uint8ClampedArray(data);
      if (rgba.length !== 320*180*4) throw Error('Unexpected poster size.');
      preparePoster(canvas);
      fillPoster(canvas,row,new ImageData(rgba,320,180));
    }
    return true;
  }
  window.paintPoster = paintPoster;

  // A sound file has no picture, so it gets the same note everywhere.
  function drawNote(ctx) {
    const css = getComputedStyle(document.documentElement);
    ctx.fillStyle = css.getPropertyValue('--ms-well').trim();
    const size = ctx.canvas.width/320;
    ctx.scale(size,size);
    ctx.fillRect(0,0,320,180);
    ctx.fillStyle = css.getPropertyValue('--ms-band').trim();
    ctx.translate(124,54);
    ctx.scale(3,3);
    ctx.fill(new Path2D('M8 3.2 22 0v17.2a4 3.4 0 1 1-2.6-3.2V6.1L10.6 8.2v12a4 3.4 0 1 1-2.6-3.2Z'));
    ctx.setTransform(1,0,0,1,0,0);
  }
  const kindOf = row => (/\.(mp3|wav|flac)$/i.exec(row.filename)?.[1] || 'm4a').toUpperCase() + ' sound';
  // The decoder pads tall and wide clips with black. Put the clip over a soft
  // copy of itself instead, so its shape still reads and the row stays even.
  function fillPoster(canvas,row,image) {
    const ctx = canvas.getContext('2d');
    const scale = Math.min(320/row.width,180/row.height);
    const w = Math.round(row.width*scale), h = Math.round(row.height*scale);
    if (!(w > 8 && h > 8) || (w > 312 && h > 172)) { ctx.putImageData(image,0,0); return; }
    const x = Math.round((320-w)/2), y = Math.round((180-h)/2);
    const whole = document.createElement('canvas');
    whole.width = 320; whole.height = 180;
    whole.getContext('2d').putImageData(image,0,0);
    const cover = Math.max(320/w,180/h)*1.15;
    ctx.filter = 'blur(12px) brightness(.55)';
    ctx.drawImage(whole,x+2,y+2,w-4,h-4,160-w*cover/2,90-h*cover/2,w*cover,h*cover);
    ctx.filter = 'none';
    ctx.drawImage(whole,x+1,y+1,w-2,h-2,x+1,y+1,w-2,h-2);
  }
  // The room takes a little colour from the clip under the pointer.
  function tint(canvas) {
    if (!canvas?.dataset.ready) return;
    const dot = document.createElement('canvas');
    dot.width = dot.height = 1;
    const ctx = dot.getContext('2d');
    ctx.drawImage(canvas,0,0,1,1);
    const [r,g,b] = ctx.getImageData(0,0,1,1).data, top = Math.max(r,g,b,1);
    const cap = Math.min(1,120/top);
    dialog.style.setProperty('--shelf-tint',`rgb(${[r,g,b].map(v=>Math.round(v*cap)).join(' ')})`);
  }
  for (const kind of ['pointerover','focusin']) {
    list.addEventListener(kind,event=>tint(event.target.closest('li')?.querySelector('canvas')));
  }
  function empty(title,text,label,run) {
    $('shelfEmptyTitle').textContent = title;
    $('shelfEmptyText').textContent = text;
    $('shelfEmptyGo').textContent = label || '';
    $('shelfEmptyGo').hidden = !label;
    $('shelfEmptyGo').onclick = run || null;
  }
  // Rust renames the old list. It never deletes one, and never replaces one it can read.
  function unreadable() {
    $('shelfTools').hidden = true;
    samplesButton.hidden = true;
    empty('Your library list can’t be read','Your clips are safe where you saved them. You can start a new, empty library. The old list is kept beside it.','Start a new library',
      ()=>action(async()=>{ await invoke('library_restart'); pending=false; await fill(); report('New library started. Add your clips again to see them here.'); }));
    $('shelfEmpty').hidden = false;
    $('shelfEmptyGo').focus({preventScroll:true});
  }
  const clearSearch = () => { search.value='';type.value='';reset();search.focus(); };
  const addFiles = () => action(()=>add('library_add'));
  const rowOf = id => rows.find(row=>row.id===id);
  const cardFor = id => [...list.children].find(li=>li.dataset.id===id);

  function render(focusId) {
    generation++;
    thumbnails.clear();
    recent.clear();
    observer?.disconnect();
    observer = new IntersectionObserver((records,watcher) => {
      if (watcher !== observer || !dialog.open) return;
      for (const {isIntersecting,target} of records) {
        if (!target.isConnected) continue;
        target.toggleAttribute('data-near',isIntersecting);
        if (isIntersecting) {
          recent.delete(target);
          if (target.dataset.ready) continue;
          const row = rows.find(r => r.id === target.dataset.id);
          if (row) thumbnails.set(target,row);
        } else {
          thumbnails.delete(target);
          if (target.dataset.ready) recent.add(target);
        }
      }
      while (recent.size > KEEP) {
        const oldest = recent.values().next().value;
        recent.delete(oldest);
        releasePoster(oldest);
      }
      void pump();
    }, {root:dialog,rootMargin:'90px'});
    shown = [];
    if (menu.matches(':popover-open')) menu.hidePopover();
    peekEnd();
    // Reuse the visible page during a folder or filter change.
    drawn = new Map(Array.from(list.querySelectorAll('canvas[data-ready]'))
      .map(c=>[c.dataset.id,c]));
    list.replaceChildren();
    const key = search.value.trim().toLocaleLowerCase(), filter = type.value;
    const matches = found = rows.filter(r => {
      if (!samples && !folders.contains(r.id)) return false;
      const text = samples ? [r.filename,r.title,r.tags,r.category,r.credit].join(' ').toLocaleLowerCase() : '';
      return (samples ? key.split(/\s+/).every(word=>text.includes(word)) : r.filename.toLocaleLowerCase().includes(key)) &&
      (!filter || (filter === 'favorite' ? r.favorite :
      filter === 'offline' ? r.status !== 'ready' :
      filter === 'large' ? r.status === 'ready' && r.sizeBytes > LARGE : r.labels.includes(filter)));
    });
    if (order.value === 'name') matches.sort((a,b) => names.compare(a.filename,b.filename));
    if (order.value === 'length') matches.sort((a,b) => a.durationMs-b.durationMs);
    if (order.value === 'size') matches.sort((a,b) => b.sizeBytes-a.sizeBytes);
    $('shelfTools').hidden = rows.length === 0;
    $('shelfKeys').hidden = samples || !matches.length;
    shown = matches.filter(r => r.status === 'ready');
    report('');
    $('shelfCount').textContent = !matches.length ? '' : matches.length+(matches.length===1?' file':' files')+
      ' · '+sizeText(matches.reduce((n,r)=>n+r.sizeBytes,0));
    $('shelfEmpty').hidden = matches.length > 0;
    if (!rows.length) empty('No clips yet', $('shelfAuto').checked ?
        'What you save in Momentsnip Desktop shows up here. You can also drop videos and sound anywhere in this window.' :
        'Drop videos and sound anywhere in this window, or choose Add to library after a save.','Add files…',addFiles);
    else if (!matches.length && folders.current && !key && !filter) {
      if (folders.name) empty('This folder is empty','Drag clips onto its name from Library, or drop files here. You can also select clips and choose Add to folder.');
      else empty('Everything has a folder','New clips wait here until you file them.');
    } else if (!matches.length) empty('No matches','Try a different name or filter.','Clear search',clearSearch);
    if (!samples) folders.mount(rows.map(row=>row.id),matches.map(row=>row.id));
    if (focusId) while (count < matches.length && matches.findIndex(row=>row.id===focusId) >= count) count += pageSize;
    grow();
    if (focusId) (cardFor(focusId)?.querySelector('[data-pick]') || search).focus({preventScroll:true});
  }
  let drawn = new Map();
  // Add cards up to the current count. Everything already in the list stays where it is.
  function grow() {
    for (const row of found.slice(list.children.length,count)) list.append(card(row));
    $('shelfMore').hidden = found.length <= count;
    if (!samples) folders.mark();
    // Watching again reports the end once more, even if it never left the view.
    ends.unobserve($('shelfMore'));ends.observe($('shelfMore'));
  }
  const ends = new IntersectionObserver(([end]) => {
    if (!end.isIntersecting || !dialog.open || $('shelfMore').hidden || viewer.open) return;
    count += pageSize;grow();
  },{root:dialog,rootMargin:'0px 0px 600px'});
  ends.observe($('shelfMore'));

  function card(row) {
    const id = row.id, li=make('li'), title=make('bdi',nameOf(row)), info=make('div');
    const ready = row.status === 'ready';
    li.dataset.id = id;
    li.className = samples ? 'sample' : '';
    title.title = row.filename;
    info.className='shelfInfo';
    if (row.addedMs) title.title += ' · added '+dates.format(row.addedMs);
    const detail = ready ? (row.kind==='sound' ? kindOf(row) : row.width+' × '+row.height)+' · '+sizeText(row.sizeBytes) :
      row.status==='missing' ? 'File missing. Restore it to its original folder.' : 'File changed. Open it again before sharing.';
    info.append(title,make('small',detail));
    if (samples) {
      const credit=make('small',row.category+' · '+row.credit);
      credit.title=row.source;
      info.append(credit);
    }
    const canvas=make('canvas');canvas.width=canvas.height=0;canvas.dataset.id=id;
    canvas.setAttribute('aria-hidden','true');
    const poster = drawn.get(id);
    if (ready && poster && poster.dataset.version === String(row.addedMs)) {
      preparePoster(canvas).drawImage(poster,0,0);
      canvas.dataset.ready='1';
    }
    canvas.dataset.version=String(row.addedMs);
    // The picture is the play button. A missing file keeps its place.
    const play=make(ready?'button':'div');
    play.className='shelfPlay';
    play.append(canvas);
    if (ready) {
      play.type='button';
      play.setAttribute('aria-label','Play '+nameOf(row));
      const badge=make('span');badge.className='shelfTime';
      badge.append(glyph('play'),row.kind==='gif'?'GIF '+timeOf(row):timeOf(row));
      play.append(badge);
      if (!samples) folders.decorate(li,id,row.filename,play);
      play.addEventListener('click',()=>openViewer(rowOf(id)));
      if (row.kind === 'video') {
        play.addEventListener('pointerenter',e=>{ if (e.pointerType === 'mouse') peek(row,play); });
        play.addEventListener('pointerleave',peekEnd);
        play.addEventListener('dragstart',peekEnd);
      }
    } else if (!samples) folders.decorate(li,id,row.filename,play);
    const shot=make('div');
    shot.className='shelfShot';
    shot.append(play);
    li.append(shot);
    if (!samples) {
      const star = make('button');
      star.className='shelfStar';
      star.append(glyph('star'));
      star.setAttribute('aria-pressed',String(row.favorite));
      star.setAttribute('aria-label','Favorite '+row.filename);star.title='Favorite (F)';
      star.onclick=()=>action(()=>favorite([id],!rowOf(id).favorite));
      shot.append(star);
    }
    // One quick way on over the picture. Everything else is in the menu.
    if (ready) {
      const quick=make('button',samples ? 'Add to library' : row.kind==='video' ? 'Edit in Tiltup' : 'Copy file');
      quick.className='shelfQuick';
      quick.setAttribute('aria-label',quick.textContent+' · '+nameOf(row));
      quick.onclick=()=>action(()=>samples ? add('starter_add',{id}) : row.kind==='video' ? editClip(id) : copyFiles([id]));
      shot.append(quick);
    }
    const foot=make('div'), dots=make('button');
    foot.className='shelfFootline';
    dots.className='shelfDots';dots.append(glyph('dots'));
    dots.setAttribute('aria-label','More actions for '+nameOf(row));dots.title='More actions';
    dots.setAttribute('aria-haspopup','menu');dots.setAttribute('aria-expanded','false');
    dots.onclick=()=>{
      if (dots.getAttribute('aria-expanded') === 'true' || closed.by === dots && Date.now()-closed.at < 80) return;
      const r=dots.getBoundingClientRect();
      openMenu(id,r.right,r.bottom+4,dots,true);
    };
    foot.append(info,dots);
    li.append(foot);
    if (ready) observer.observe(canvas);
    return li;
  }

  /* ---------- What you can do with a clip ---------- */
  async function copyFiles(ids) {
    await invoke('library_copy',{ids});
    report(ids.length===1 ? 'File copied. Paste where files are accepted.' : ids.length+' files copied. Paste where files are accepted.');
  }
  async function editClip(id) {
    await invoke('library_edit',{id});report('Sent to Tiltup.');
  }
  async function showFile(id) {
    await invoke('library_reveal',{id});report('Opened its folder in File Explorer.');
  }
  const these = ids => ids.length===1 ? '“'+rowOf(ids[0]).filename+'”' : ids.length+' clips';
  async function favorite(ids,enabled) {
    const changed=ids.filter(id=>rowOf(id).favorite!==enabled);
    const set=async(ids,enabled)=>{
      await invoke('library_favorite',{ids,enabled});
      for (const row of rows) if (ids.includes(row.id)) row.favorite=enabled;
      if (dialog.open) render(focused());
    };
    await set(changed,enabled);
    if (!dialog.open) return;
    undoable((enabled?'Added ':'Took ')+these(changed)+(enabled?' to favorites.':' out of favorites.'),
      ()=>action(async()=>{ await set(changed,!enabled);report('Undone.'); }));
  }
  const focused = () => document.activeElement?.closest?.('#shelfFiles li')?.dataset.id;
  // Only the entry goes. The file stays where it is, so this needs an undo and not a second question.
  async function forget(ids) {
    const text='Removed '+these(ids)+' from the library. '+(ids.length===1?'The file stays':'The files stay')+' on disk.';
    if (ids.includes(selected?.id)) closeOffer();
    const last=found.findLastIndex(row=>ids.includes(row.id));
    const next=(found.slice(last+1).find(row=>!ids.includes(row.id)) || found.slice(0,last).findLast(row=>!ids.includes(row.id)))?.id;
    await invoke('library_forget',{ids});
    for (const id of ids) folders.forget(id);
    rows=rows.filter(row=>!ids.includes(row.id));render(next);
    if (!next) (rows.length?search:$('shelfClose')).focus({preventScroll:true});
    undoable(text,()=>action(async()=>{
      await invoke('library_restore');
      const [items,groups]=await Promise.all([invoke('library_entries'),invoke('library_folders')]);
      if (!dialog.open) return;
      rows=items;folders.sync(groups);render(ids[0]);report('Back in the library.');
    }));
  }
  // The name on the card is the name on disk, so this renames the file too.
  function rename(id) {
    const li=cardFor(id), name=li?.querySelector('bdi'), row=rowOf(id);
    if (!name || row.status!=='ready' || li.querySelector('.shelfRename')) return;
    li.scrollIntoView({block:'nearest'});
    const dot=row.filename.lastIndexOf('.'), stem=row.filename.slice(0,dot), end=row.filename.slice(dot);
    const box=make('input');
    box.className='shelfRename';box.type='text';box.maxLength=120;box.value=stem;box.spellcheck=false;box.autocomplete='off';
    box.setAttribute('aria-label','New name for '+row.filename+', without '+end);
    name.hidden=true;name.before(box);
    box.focus();box.select();
    let over=false;
    const close=focus=>{ over=true;box.remove();name.hidden=false;if (focus) li.querySelector('[data-pick]').focus({preventScroll:true}); };
    const save=async kept=>{
      const text=box.value.trim();
      if (over) return;
      if (!text || text===stem) return close(kept);
      if (pending) return;
      over=true;box.readOnly=true;
      await action(async()=>{
        try { await change(id,text); }
        catch(err) {
          if (!dialog.open) return;
          if (kept && box.isConnected) { over=false;box.readOnly=false;box.setAttribute('aria-invalid','true');box.focus(); }
          else close(false);
          throw err;
        }
        undoable('Renamed to “'+rowOf(id).filename+'”.',()=>action(async()=>{ await change(id,stem);report('Undone.'); }));
      });
    };
    box.onkeydown=e=>{
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key==='Enter') { e.preventDefault();void save(true); }
      else if (e.key==='Escape') { e.preventDefault();close(true);report(''); }
    };
    box.onblur=()=>void save(false);
  }
  async function change(id,name) {
    const entry=await invoke('library_rename',{id,name});
    Object.assign(rowOf(id),entry);
    if (dialog.open) render(id);
    window.dispatchEvent(new Event('library-changed'));
  }
  // Opening a second video replaces the current trim, so ask once in place.
  async function trimClip(b,row) {
    const large = row.sizeBytes > LARGE, words = b.querySelector('span') || b;
    if (source && !b.dataset.sure) {
      const label = words.textContent, spoken = b.getAttribute('aria-label');
      words.textContent='Replace trim?';b.dataset.sure='yes';
      b.setAttribute('aria-label','Replace current trim with '+row.filename);
      b.onblur=()=>{delete b.dataset.sure;words.textContent=label;if(spoken)b.setAttribute('aria-label',spoken);else b.removeAttribute('aria-label');};
      report('Choose again to replace the current trim. Saved files stay on disk.');
      return;
    }
    if (viewer.open) viewer.close();
    dialog.close();
    await choose(null, $('shelfOpen'), row.id, large);
  }

  /* ---------- The clip menu ---------- */
  // One menu for the dots button, a right-click and the Menu key. On a selection it acts on all of it.
  // A press on the open menu's own button closes it first, so that press must not open it again.
  let opener = null, closed = {by:null,at:0};
  function openMenu(id,x,y,from,atEnd) {
    if (pending || folders.busy || viewer.open) return;
    const row=rowOf(id), many=!samples && folders.picked.length>1 && folders.picked.includes(id) ? folders.picked : null;
    const ready=row.status==='ready', video=row.kind==='video';
    menu.replaceChildren();
    const put=(icon,text,keys,run,stays)=>{
      const b=make('button'), words=make('span',text);
      b.type='button';b.setAttribute('role','menuitem');b.tabIndex=-1;
      b.append(glyph(icon),words);
      if (keys) { const k=make('kbd',keys);k.setAttribute('aria-hidden','true');b.append(k);b.setAttribute('aria-keyshortcuts',keys.replace('Ctrl','Control').replace('Del','Delete').replace(' ','+')); }
      b.onclick=()=>{
        if (stays && source && !b.dataset.sure) return void action(()=>run(b));
        menu.hidePopover();void action(()=>run(b));
      };
      menu.append(b);
    };
    const rule=()=>{ if (menu.lastElementChild) { const hr=make('hr');menu.append(hr); } };
    if (many) {
      const usable=many.filter(id=>rowOf(id).status==='ready'), starred=many.every(id=>rowOf(id).favorite);
      menu.setAttribute('aria-label',many.length+' selected clips');
      if (usable.length) put('copy','Copy '+usable.length+(usable.length===1?' file':' files'),'Ctrl C',()=>copyFiles(usable));
      put('folder','Add to folder…','M',()=>later(()=>folders.file(many)));
      put('star',starred?'Remove favorites':'Favorite','F',()=>favorite(many,!starred));
      rule();
      put('minus','Remove from library','Del',()=>forget(many));
    } else {
      menu.setAttribute('aria-label','Actions for '+nameOf(row));
      if (ready) put('play','Play','P',()=>later(()=>openViewer(row)));
      if (ready && video) put('spark','Edit in Tiltup','E',()=>editClip(id));
      if (ready && video && !samples) put('cut',row.sizeBytes>LARGE?'Trim smaller':'Trim','T',b=>trimClip(b,row),true);
      rule();
      if (ready) put('copy','Copy file','Ctrl C',()=>copyFiles([id]));
      if (samples) put('plus','Add to library','',()=>add('starter_add',{id}));
      else {
        if (ready) {
          put('out','Show in folder','',()=>showFile(id));
          put('edit','Rename…','F2',()=>later(()=>rename(id)));
        }
        rule();
        put('folder','Add to folder…','M',()=>later(()=>folders.file([id])));
        put('star',row.favorite?'Remove favorite':'Favorite','F',()=>favorite([id],!row.favorite));
        if (ready && video) put('hand','Offer to assistant','',()=>invite(row));
        rule();
        put('minus','Remove from library','Del',()=>forget([id]));
      }
    }
    opener=from;
    menu.showPopover();
    const w=menu.offsetWidth, h=menu.offsetHeight, right=dialog.clientWidth;
    menu.style.left=Math.max(8,Math.min(atEnd?x-w:x,right-w-8))+'px';
    menu.style.top=(y+h>innerHeight-8 ? Math.max(8,y-h-(atEnd?from.offsetHeight+8:0)) : y)+'px';
    if (from?.classList.contains('shelfDots')) from.setAttribute('aria-expanded','true');
    cardFor(id)?.classList.add('is-open');
    menu.firstElementChild.focus({preventScroll:true});
  }
  // Runs once this action has let go of the library, for steps that open something of their own.
  const later = run => { setTimeout(run); };
  menu.addEventListener('toggle',event=>{
    if (event.newState==='open') return;
    closed={by:opener,at:Date.now()};
    if (opener?.classList.contains('shelfDots')) opener.setAttribute('aria-expanded','false');
    for (const li of list.querySelectorAll('.is-open')) li.classList.remove('is-open');
    opener=null;
  });
  menu.addEventListener('keydown',event=>{
    const items=[...menu.querySelectorAll('button')], at=items.indexOf(document.activeElement), key=event.key;
    const to={ArrowDown:at+1,ArrowUp:at-1,Home:0,End:items.length-1}[key];
    if (to!==undefined) { event.preventDefault();event.stopPropagation();items.at(to%items.length).focus(); }
    else if (key==='Tab') { event.preventDefault();menu.hidePopover(); }
    else if (key.length===1 && key!==' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const ring=[...items.slice(at+1),...items.slice(0,at+1)];
      ring.find(b=>b.querySelector('span').textContent.toLowerCase().startsWith(key.toLowerCase()))?.focus();
    }
  });
  list.addEventListener('contextmenu',event=>{
    if (event.target.closest('input')) return;
    const li=event.target.closest('li');
    if (!li) return;
    event.preventDefault();
    // The Menu key has no pointer, so its menu hangs from the clip's own button.
    const dots=li.querySelector('.shelfDots'), r=dots.getBoundingClientRect(), keyed=event.button!==2 || !event.clientX && !event.clientY;
    if (keyed) openMenu(li.dataset.id,r.right,r.bottom+4,dots,true);
    else openMenu(li.dataset.id,event.clientX,event.clientY,li.querySelector('[data-pick]')||dots,false);
  });

  /* ---------- A moving picture under the pointer ---------- */
  let peeking = null;
  function peek(row,play) {
    peekEnd();
    if (calm() || recall('footage-still')==='1' || pending || viewer.open || folders.dragging) return;
    const mine = peeking = {play,token:null,film:null,wait:setTimeout(async()=>{
      const token = await invoke('library_play',{id:row.id}).catch(()=>null);
      if (!token) return;
      if (peeking!==mine || viewer.open || !play.isConnected) { void invoke('library_stop',{token}).catch(()=>{}); return; }
      mine.token=token;
      const film = mine.film = make('video');
      film.className='shelfPeek';film.muted=film.loop=film.playsInline=true;film.disablePictureInPicture=true;
      film.setAttribute('aria-hidden','true');
      film.onplaying=()=>film.classList.add('on');
      film.src='http://clip.localhost/'+token;
      play.insertBefore(film,play.querySelector('.shelfTime'));
      film.play().catch(()=>{});
    },450)};
  }
  function peekEnd() {
    const old = peeking;
    peeking = null;
    if (!old) return;
    clearTimeout(old.wait);
    if (old.film) { old.film.pause();old.film.removeAttribute('src');old.film.load();old.film.remove(); }
    if (old.token) void invoke('library_stop',{token:old.token}).catch(()=>{});
  }

  /* ---------- One clip, large ---------- */
  // The native side streams the file under a random token, for this window only.
  const cardOf = row => [...list.querySelectorAll('.shelfPlay canvas')].find(c=>c.dataset.id===row.id);
  const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
  // The clip grows out of its picture and goes back to it.
  function morph(card,change) {
    const picture = $('viewerPicture');
    if (!card || !document.startViewTransition || calm()) { change(); return; }
    const from = viewer.open ? picture : card, to = viewer.open ? card : picture;
    from.style.viewTransitionName='clip';
    const move = document.startViewTransition(()=>{
      from.style.viewTransitionName='';change();to.style.viewTransitionName='clip';
    });
    move.finished.finally(()=>{to.style.viewTransitionName='';});
    move.ready.catch(()=>{});
  }
  function unload() {
    film.pause();
    if (film.hasAttribute('src')) { film.removeAttribute('src'); film.load(); }
    if (gif.src) { URL.revokeObjectURL(gif.src); gif.removeAttribute('src'); }
  }
  function dress(row) {
    playing = row;
    const at = shown.findIndex(r=>r.id===row.id);
    $('viewerName').textContent = nameOf(row);
    $('viewerName').title = row.filename;
    $('viewerInfo').textContent = [timeOf(row),row.kind==='sound' ? kindOf(row) : row.width+' × '+row.height,sizeText(row.sizeBytes),
      shown.length>1 && at>=0 ? (at+1)+' of '+shown.length : ''].filter(Boolean).join(' · ');
    const first = at < 1, last = at < 0 || at >= shown.length-1, held = document.activeElement;
    // Focus moves before its arrow turns off, so the keyboard stays in the viewer.
    if (held === $('viewerPrev') && first) $(last ? 'viewerClose' : 'viewerNext').focus();
    if (held === $('viewerNext') && last) $(first ? 'viewerClose' : 'viewerPrev').focus();
    $('viewerPrev').disabled = first;
    $('viewerNext').disabled = last;
    film.hidden = row.kind === 'gif';
    gif.hidden = !film.hidden;
    const wide = row.kind==='sound' ? 16 : row.width, tall = row.kind==='sound' ? 9 : row.height;
    $('viewerPicture').style.setProperty('--shape',wide+' / '+tall);
    $('viewerPicture').style.setProperty('--ratio',String(wide/tall));
    // The built-in sound controls are never wider than this.
    $('viewerPicture').style.setProperty('--most',row.kind==='sound' ? '500px' : '100cqw');
    film.removeAttribute('poster');
    if (row.kind==='sound') {
      const art = make('canvas');
      art.width = 1280; art.height = 720;
      drawNote(art.getContext('2d'));
      film.poster = art.toDataURL();
    }
    const card = cardOf(row), ctx = back.getContext('2d');
    ctx.clearRect(0,0,320,180);
    if (card?.dataset.ready) ctx.drawImage(card,0,0);
    const bar = $('viewerActions');
    bar.replaceChildren();
    const put = (label,run,cls='outline') => {
      const b = make('button',label);
      b.className = cls;
      b.onclick = () => action(()=>run(b));
      bar.append(b);
    };
    const video = row.kind === 'video';
    if (video) put('Edit in Tiltup',()=>{film.pause();return editClip(row.id);},'shelfPaper');
    if (video && !samples) put(row.sizeBytes > LARGE ? 'Trim smaller' : 'Trim',b=>trimClip(b,row));
    put('Copy file',()=>copyFiles([row.id]));
    put('Show in folder',()=>showFile(row.id));
    if (samples) put('Add to library',async()=>{ viewer.close(); await add('starter_add',{id:row.id}); });
  }
  async function load(row) {
    const mine = ++turn;
    unload();
    notice.textContent = '';
    try {
      if (row.kind === 'gif') {
        const data = await invoke('library_thumbnail',{id:row.id});
        if (mine !== turn || !viewer.open) return;
        gif.src = URL.createObjectURL(new Blob([data],{type:row.credit?'image/webp':'image/gif'}));
        gif.alt = nameOf(row);
        return;
      }
      const token = await invoke('library_play',{id:row.id});
      if (!viewer.open) { void invoke('library_stop').catch(()=>{}); return; }
      if (mine !== turn || !token) return;
      film.src = 'http://clip.localhost/'+token;
      film.setAttribute('aria-label',nameOf(row));
      await film.play().catch(()=>{});
    } catch (err) { if (mine === turn && viewer.open) notice.textContent = String(err); }
  }
  function openViewer(row) {
    if (pending || folders.busy || viewer.open) return;
    peekEnd();
    morph(cardOf(row),()=>{
      dress(row);
      viewer.showModal();
      (film.hidden ? $('viewerClose') : film).focus({preventScroll:true});
    });
    // Rendering waits for the transition, but the file doesn't have to.
    queueMicrotask(()=>void whenOpen(()=>load(row)));
  }
  function whenOpen(run) {
    if (viewer.open) return run();
    requestAnimationFrame(()=>whenOpen(run));
  }
  function step(by) {
    const next = shown[shown.findIndex(r=>r.id===playing?.id)+by];
    if (!next || pending) return;
    dress(next);void load(next);
  }
  const shut = () => { if (viewer.open) morph(cardOf(playing),()=>viewer.close()); };
  $('viewerPrev').onclick=()=>step(-1);
  $('viewerNext').onclick=()=>step(1);
  $('viewerClose').onclick=shut;
  viewer.addEventListener('cancel',event=>{event.preventDefault();shut();});
  viewer.addEventListener('click',event=>{ if (event.target === viewer || event.target.classList.contains('viewerStage')) shut(); });
  viewer.addEventListener('keydown',event=>{
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const onFilm = event.target === film, key = event.key;
    const by = key==='PageDown' || !onFilm && key==='ArrowRight' ? 1 : key==='PageUp' || !onFilm && key==='ArrowLeft' ? -1 : 0;
    if (by) { event.preventDefault(); step(by); }
    else if (key===' ' && event.target===viewer && !film.hidden) { event.preventDefault(); film.paused ? film.play() : film.pause(); }
  });
  film.addEventListener('error',()=>{
    if (film.hasAttribute('src')) notice.textContent = 'This file can’t play here. Show in folder opens it in your own player.';
  });
  viewer.addEventListener('close',()=>{
    turn++;unload();
    void invoke('library_stop').catch(()=>{});
    const row = playing, opener = returnTo;
    playing = returnTo = null;
    if (opener) { dialog.close(); if (opener.isConnected) focusEl(opener); return; }
    if (dialog.open && row) (cardOf(row)?.closest('button') || search).focus({preventScroll:true});
  });

  dialog.addEventListener('keydown',event=>{
    if (event.key.toLowerCase()!=='z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.target.matches('input[type=search],input[type=text]')) return;
    if (undo && !folders.open) { event.preventDefault();stepBack(); }
  });
  list.addEventListener('keydown',event=>{
    if (pending || folders.busy || event.altKey || event.isComposing || event.defaultPrevented) return;
    const li=event.target.closest('li');
    if (!li) return;
    const key=event.key.toLowerCase(), id=li.dataset.id, row=rowOf(id), ready=row.status==='ready';
    const picks=[...list.querySelectorAll('[data-pick]')], pick=li.querySelector('[data-pick]');
    const chosen=samples ? [] : folders.picked, ids=chosen.includes(id) ? chosen : [id];
    const act=run=>{ event.preventDefault();if (!event.repeat) run(); };
    if (event.ctrlKey || event.metaKey) {
      if (key==='a' && !samples) act(()=>{ folders.reach(found[0].id,found[0].id);folders.reach(found.at(-1).id,found[0].id); });
      if (key==='c') act(()=>{
        const files=ids.filter(id=>rowOf(id).status==='ready');
        if (files.length) void action(()=>copyFiles(files));
      });
      return;
    }
    const columns=getComputedStyle(list).gridTemplateColumns.split(' ').length;
    const delta={arrowleft:-1,arrowright:1,arrowup:-columns,arrowdown:columns}[key];
    if (delta && !samples) {
      event.preventDefault();
      let to=picks.indexOf(pick)+delta;
      // Down from the last full row still reaches the clips below it.
      if (delta===columns && to>=picks.length && Math.floor(to/columns)===Math.floor((picks.length-1)/columns)) to=picks.length-1;
      if (!picks[to]) return;
      if (event.shiftKey) folders.reach(picks[to].dataset.pick,id);
      picks[to].focus();
      return;
    }
    if (event.shiftKey) return;
    if (key==='p' && ready) act(()=>openViewer(row));
    else if (key==='e' && ready && row.kind==='video') act(()=>void action(()=>editClip(id)));
    else if (samples) return;
    else if (key==='t' && ready && row.kind==='video') act(()=>{
      if (!source) return void action(()=>trimClip(li.querySelector('.shelfDots'),row));
      const r=li.querySelector('.shelfDots').getBoundingClientRect();
      openMenu(id,r.right,r.bottom+4,li.querySelector('.shelfDots'),true);
      [...menu.querySelectorAll('button')].find(b=>b.textContent.startsWith('Trim'))?.click();
    });
    else if (key==='f') act(()=>void action(()=>favorite(ids,!ids.every(id=>rowOf(id).favorite))));
    else if (key==='m') act(()=>folders.file(ids));
    else if (key==='f2') act(()=>rename(id));
    else if (key==='delete') act(()=>void action(()=>forget(ids)));
  });
  function reset() { count=pageSize; render(); }
  function showSamples(enabled) {
    samples=enabled;
    $('shelfAutoLabel').hidden=enabled;
    folders.leave();
    $('shelfFolders').hidden=enabled;
    $('shelfBulk').hidden=true;
    dialog.classList.toggle('samples',enabled);
    $('shelfTitle').textContent=samples?'Sample clips':'Clip library';
    $('shelfAdd').hidden=samples;
    samplesButton.textContent=samples?'Your clips':'Samples';
    dialog.style.removeProperty('--shelf-tint');
    $('localNote').textContent=samples?
      'Only samples you add will appear in your library.':myNote;
    $('shelfLabel').textContent=search.placeholder=samples?'Search samples':'Find by filename';
    list.setAttribute('aria-label',samples?'Sample clips':'Saved clips');
    for (const option of type.options) {
      if (['favorite','offline','large'].includes(option.value)) option.hidden=samples;
    }
    order.options[0].textContent=samples?'Featured':'Newest first';
    search.value='';type.value='';order.value=enabled ? 'date' : sorted();
  }
  samplesButton.onclick=()=>action(async () => {
    if (active || selected) return report('Finish the current offer before viewing samples.');
    const session=visit, next=!samples;
    const items=await invoke(next?'starter_entries':'library_entries');
    if (session!==visit || !dialog.open) return;
    showSamples(next);rows=items;reset();
    (rows.length?search:samplesButton).focus();
  });
  async function add(command,args,folder) {
    if (active) return report('Stop the current offer before adding another file.');
    const session = visit;
    const answer = await invoke(command,args);
    const added = answer?.entries || (answer ? [answer] : []), skipped = answer?.skipped || 0;
    if (!added.length || session !== visit || !dialog.open) return;
    closeOffer();
    const [refreshed,groups] = await Promise.all([invoke('library_entries'),invoke('library_folders')]);
    if (session !== visit || !dialog.open) return;
    rows = refreshed;folders.reset(groups);
    showSamples(false);
    count=pageSize;render(added.at(-1).id);
    const missed=skipped ? ' '+skipped+(skipped===1?' file':' files')+' couldn’t be added. Choose an H.264 MP4, or a sound as M4A, MP3, WAV or FLAC, up to 8 GB.' : '';
    const what=added.length === 1 ? 'Added “'+added[0].filename+'”' : 'Added '+added.length+' files';
    if (folder) await folders.put(added.map(entry=>entry.id),folder,name=>what+' to '+name+'.'+missed);
    else report(what+(added.length === 1 ? '. The original stays in its folder.' : '. The originals stay in their folders.')+missed);
  }
  /* ---------- Files dropped from File Explorer ---------- */
  const takesFiles = () => dialog.open && !viewer.open && !folders.open && !folders.busy && !folders.dragging && !samples && !pending && !active &&
    $('shelfEmptyTitle').textContent !== 'Your library list can’t be read' && !document.querySelector('dialog[open]:not(#shelf)');
  function takeFiles(files,folder) {
    window.dropHint(false);
    const into = folder ?? (folders.name ? folders.current : '');
    return action(async()=>{
      report('Adding your files…');
      await window.handOver(files);
      await add('library_add',{dropped:true},into);
    });
  }
  window.shelfFiles = {
    ready:takesFiles,
    get text(){ return folders.name ? 'Drop to add to '+folders.name : 'Drop to add to your library'; },
    take:takeFiles,
    async open(files) { await $('shelfOpen').onclick();if (takesFiles()) await takeFiles(files); },
  };
  $('shelfAdd').onclick=addFiles;
  const sorted = () => [...order.options].some(o=>o.value===recall('shelf-sort')) ? recall('shelf-sort') : 'date';
  search.oninput=reset;type.onchange=reset;
  order.onchange=()=>{ if (!samples) keep('shelf-sort',order.value);reset(); };
  $('shelfMore').onclick=()=>{const from=list.children.length;count+=pageSize;grow();list.children[from]?.querySelector('button')?.focus();};
  for (const size of document.getElementsByName('shelfSize')) {
    if (size.value===recall('shelf-size')) size.checked=true;
    size.onchange=()=>{ keep('shelf-size',size.value);sizes(); };
  }
  const sizes = () => { list.dataset.size=document.querySelector('[name=shelfSize]:checked').value; };
  sizes();
  $('shelfOpen').onclick=async () => {
    if (busy || pending || dialog.open || $('helpSheet').open) return;
    samplesButton.hidden=true;
    $('shelfEmpty').hidden=true;
    showSamples(false);dialog.showModal();dialog.scrollTop=0;
    report('Reading this computer’s library…');
    visit++;
    await fill();
  };
  async function fill() {
    const session=visit;
    await action(async () => {
      const [items,pack,groups]=await Promise.all([invoke('library_entries'),invoke('starter_available').catch(()=>false),invoke('library_folders')])
        .catch(err=>{ if (session === visit && String(err).startsWith('Couldn’t read the local clip library')) unreadable(); throw err; });
      if(session !== visit) return;
      samplesButton.hidden=pack!==true;
      folders.reset(groups);rows=items;reset();
      (rows.length ? search : $('shelfEmptyGo')).focus({preventScroll:true});
    });
  }
  // Play one clip from outside the library, then go back there.
  let returnTo = null;
  window.playSaved = async (id, opener) => {
    await $('shelfOpen').onclick();
    if (!dialog.open) return;
    const row = rows.find(row=>row.id===id);
    if (row?.status !== 'ready') { report('That clip was moved or is no longer in the library.'); return; }
    returnTo = opener;
    openViewer(row);
  };
  $('shelfClose').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    if (viewer.open) viewer.close();
    peekEnd();undo=null;undoButton.hidden=true;if (menu.matches(':popover-open')) menu.hidePopover();
    visit++;generation++;closeOffer();observer?.disconnect();observer=null;thumbnails.clear();recent.clear();
    list.replaceChildren();$('shelfKeys').hidden=true;$('shelfEmpty').hidden=true;$('shelfCount').textContent='';shown=[];$('shelfTools').hidden=true;$('shelfMore').hidden=true;
    folders.reset([]);rows=[];search.value='';report('');focusEl($('shelfOpen'));
  });
  window.addEventListener('pagehide',closeOffer);
  // A video finished in Tiltup joins the library while this window is open.
  // The list redraws in place; an open clip, an offer or typed text is left alone.
  const arrived = new Channel();
  let late = false;
  async function refresh() {
    if (!dialog.open || samples) return;
    if (pending || active || selected || viewer.open || folders.dragging || list.querySelector('.shelfRename')) { late = true; return; }
    late = false;
    const session = visit, held = focused();
    const items = await invoke('library_entries').catch(() => null);
    if (!items || session !== visit || !dialog.open || pending || viewer.open) return;
    const fresh = items.filter(item => !rows.some(row => row.id === item.id));
    rows = items;
    render(held);
    if (fresh.length) report('Added “' + fresh[0].filename + '” from Tiltup.');
  }
  arrived.onmessage = () => { window.dispatchEvent(new Event('library-changed')); void refresh(); };
  viewer.addEventListener('close',() => { if (late) void refresh(); });
  void invoke('watch_library',{changed:arrived}).catch(() => {});
})();
