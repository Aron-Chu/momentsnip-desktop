'use strict';
// Contact sheet actions resolve opaque library IDs in the native process.
(() => {
  const dialog = $('shelf'), list = $('shelfFiles'), search = $('shelfSearch');
  const type = $('shelfType'), order = $('shelfSort'), status = $('shelfStatus');
  const box = $('assistantBox'), cancel = $('offerEnd'), confirm = $('offerConfirm');
  const check = $('offerCheck'), note = $('offerNote');
  const samplesButton = $('shelfSamples'), myNote = $('localNote').textContent;
  const viewer = $('viewer'), film = $('viewerVideo'), gif = $('viewerGif');
  const notice = $('viewerNote');
  const menu = $('shelfMenu'), undoButton = $('shelfUndo');
  let samples = false;
  // Clips join the list 24 at a time as it scrolls. Twelve posters outside the window stay ready.
  const pageSize = 24, KEEP = 12, LARGE = 128 * 1024 * 1024;
  // The most Discord takes from someone without Nitro.
  const CHAT = 20 * 1024 * 1024;
  const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const keep = (key,value) => { try { localStorage.setItem(key,value); } catch { /* This visit only. */ } };
  const dates = new Intl.DateTimeFormat(undefined, {month:'short',day:'numeric',year:'numeric'});
  const names = new Intl.Collator(undefined, {numeric:true,sensitivity:'base'});
  let generation = 0, visit = 0, count, rows = [], found = [], selected, expiry, active = false;
  let pending = false, observer, drawing = false, shown = [], playing = null, turn = 0;
  // A 500-item shelf would otherwise keep about 500 MB of canvas pixels alive.
  // Retain a few recently seen posters beyond the visible ones.
  const thumbnails = new Map(), recent = new Set();
  const canDraw = (canvas, revision) => revision === generation && dialog.open &&
    canvas.isConnected && canvas.hasAttribute('data-near');
  function releasePoster(canvas) {
    canvas.width = canvas.height = 0;
    delete canvas.dataset.ready;
  }
  function preparePoster(canvas,width=320,height=180) {
    canvas.width = Math.max(1,Math.round(width));
    canvas.height = Math.max(1,Math.round(height));
    // The background is made from this picture. Kept in ordinary memory, reading it back takes no time.
    return canvas.getContext('2d',{willReadFrequently:true});
  }
  const make = (tag, text) => {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    return item;
  };
  // Messages go where the person is looking: the open clip, or the list.
  function report(text,bad=false) {
    const line = viewer.open ? notice : status;
    // Searching or sorting has nothing to say, so the last change stays on show with its Undo.
    if (!text && !viewer.open && undo.length) { status.textContent=undo.at(-1).text;status.classList.remove('isBad');undoButton.hidden=false;return; }
    line.textContent = text;
    line.classList.toggle('isBad',bad);
    if (!viewer.open) undoButton.hidden = true;
  }
  // Steps back, newest first: the button beside the message, or Ctrl+Z.
  const undo = [];
  function undoable(text,run) { report(text); undo.push({text,run});if (undo.length>30) undo.shift();undoButton.hidden = false; }
  async function stepBack() {
    if (!undo.length || pending || folders.busy) return;
    const {run} = undo.pop();undoButton.hidden = true;
    if (document.activeElement === document.body || document.activeElement === undoButton) search.focus({preventScroll:true});
    await run();
    // What was undone before this can go too, so it says what that is.
    const next=undo.at(-1);
    if (!next || !dialog.open || status.classList.contains('isBad')) return;
    status.textContent+=' Before that: '+next.text;undoButton.hidden=false;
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
  const clock = ms => {
    const s = Math.max(1,Math.round(ms/1000)), h = Math.floor(s/3600);
    return (h ? h+':'+pad(Math.floor(s/60)%60) : Math.floor(s/60))+':'+pad(s%60);
  };
  const timeOf = row => row.kind==='picture' ? '' : clock(row.durationMs);
  const verb = row => row.kind==='picture' ? 'View' : 'Play';
  const folders = clipFolders({
    rail:$('shelfFolders'),tools:$('shelfBulk'),grid:list,notify:report,undoable,
    marked:()=>{ room.settle(80);dayLabels(); },
    // Only what is here gets a line. One kind on its own would only say the same as Library.
    lists() {
      const tally = key => Map.groupBy(rows.filter(key),key), kinds = tally(row=>row.kind), sites = tally(row=>row.site);
      return [
        {title:'By kind',items:kinds.size < 2 ? [] : KINDS.filter(([kind])=>kinds.has(kind)).map(([kind,name])=>({id:'kind:'+kind,name,count:kinds.get(kind).length,kind}))},
        {title:'By site',items:[...sites].sort((a,b)=>b[1].length-a[1].length || names.compare(a[0],b[0])).map(([site,some])=>({id:'site:'+site,name:site,count:some.length,kind:'site'}))},
      ];
    },
    listed:(list,id)=>rows.some(row=>row.id===id && inList(list,row)),
    // A missing file shows no length on its card, and a picture has none.
    total:ids => {
      const ready = rows.filter(row=>row.status==='ready'&&row.durationMs&&ids.includes(row.id));
      return ready.length ? clock(ready.reduce((ms,row)=>ms+row.durationMs,0)) : '';
    },
    bulk:ids => {
      const chosen = rows.filter(row=>ids.includes(row.id)), ready = chosen.filter(row=>row.status==='ready');
      const starred = chosen.every(row=>row.favorite);
      return [
        ...(ready.length ? [{title:ready.length===1?'Copy file':'Copy files',run:()=>action(()=>copyFiles(ready.map(row=>row.id),chosen.length-ready.length))}] : []),
        {title:starred?'Remove favorites':'Favorite',run:()=>action(()=>favorite(ids,!starred))},
        {title:'Remove from library',run:()=>action(()=>forget(ids))},
      ];
    },
    incoming:{takes:e=>takesFiles()&&carries(e,'Files'),drop:(e,folder)=>takeFiles(e.dataTransfer.files,folder)},
    refresh(changed) {
      if (!dialog.open) return;
      if (changed) count=pageSize;
      render();
    },
    save(previous,next) {
      if (!dialog.open || pending || samples) throw Error('Wait for the library to finish, then try again.');
      return invoke('library_organize',{previous,next});
    }
  });
  const room = clipRoom(dialog,list,$('shelfBar'),()=>folders.last);
  // Counts follow the open folder.
  const typeMenu = pickMenu(type,[['',['','favorite']],['Kind',['video','picture','gif','sound']],['Shape',['portrait','landscape','square']],['Length and size',['short','large']],['',['offline']]],
    'Filter clips',value=>rows.filter(row=>(samples || folders.contains(row.id)) && fits(row,value)).length);
  const orderMenu = pickMenu(order,[['',['date','name','length','size']]],'Sort clips');
  async function action(run) {
    if (pending || folders.busy || !dialog.open) return;
    const session = visit;
    pending = true;
    dialog.setAttribute('aria-busy','true');
    try { await run(); }
    catch (err) { if (session === visit) report(String(err),true); }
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
          const bitmap = await decode(row,data);
          try {
            if (!canDraw(canvas,revision)) continue;
            const scale = Math.min(1,540/bitmap.width,800/bitmap.height), w = bitmap.width*scale, h = bitmap.height*scale;
            preparePoster(canvas,w,h).drawImage(bitmap,0,0,canvas.width,canvas.height);
          } finally { bitmap.close(); }
          canvas.dataset.ready = '1';
          canvas.removeAttribute('title');
          room.settle(80);
        } catch { releasePoster(canvas); canvas.title = 'Preview unavailable'; }
      }
    } finally { drawing = false; }
  }

  const decode = (row,data) => createImageBitmap(new Blob([data],{type:row.credit?'image/webp':row.kind==='gif'?'image/gif':'image/png'}));
  // Saved lately on the start screen keeps one 16:9 frame. A tall or wide clip sits over a soft
  // copy of itself there, so its shape still reads and the row stays even.
  window.paintPoster = async (canvas,row,data) => {
    const bitmap = await decode(row,data), ctx = preparePoster(canvas);
    try {
      const put = scale => { const w = bitmap.width*scale, h = bitmap.height*scale;ctx.drawImage(bitmap,160-w/2,90-h/2,w,h); };
      const across = 320/bitmap.width, down = 180/bitmap.height, fit = Math.min(across,down);
      if (bitmap.width*fit > 312 && bitmap.height*fit > 172) return put(Math.max(across,down));
      ctx.filter = 'blur(12px) brightness(.55)';
      put(Math.max(across,down)*1.15);
      ctx.filter = 'none';
      put(fit);
    } finally { bitmap.close(); }
  };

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

  const KINDS = [['video','Videos'],['gif','GIFs'],['picture','Pictures'],['sound','Sounds']];
  const inList = (list,row) => { const at = list.indexOf(':');return row[list.slice(0,at)]===list.slice(at+1); };
  const fits = (r,filter) => !filter || (filter === 'favorite' ? r.favorite :
    filter === 'offline' ? r.status !== 'ready' :
    filter === 'large' ? r.status === 'ready' && r.sizeBytes > LARGE : r.labels.includes(filter));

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
    // A list that fills itself goes when its last clip does.
    if (folders.current.includes(':') && !rows.some(row=>inList(folders.current,row))) folders.leave();
    // Words in any order, in the name or in the folders it is filed under.
    const words = key.split(/\s+/), asked = samples ? null : readSearch(key), hits = r => {
      const text = (samples ? [r.filename,r.title,r.tags,r.category,r.credit] : [r.filename,...folders.over(r.id)]).join(' ').toLocaleLowerCase();
      return (asked ? asked.hits(r,text) : words.every(word=>text.includes(word))) && fits(r,filter);
    };
    const matches = found = rows.filter(r => (samples || folders.contains(r.id,!!key)) && hits(r));
    if (order.value === 'name') matches.sort((a,b) => names.compare(a.filename,b.filename));
    if (order.value === 'length') matches.sort((a,b) => (a.durationMs||1e15)-(b.durationMs||1e15));  // Pictures last.
    if (order.value === 'size') matches.sort((a,b) => b.sizeBytes-a.sizeBytes);
    $('shelfTools').hidden = rows.length === 0;
    $('shelfKeys').hidden = samples || !matches.length;
    shown = matches.filter(r => r.status === 'ready');
    report('');
    lastDay = undefined;
    hints(asked?.chips || []);
    $('shelfCount').textContent = !matches.length ? '' : matches.length+(matches.length===1?' file':' files')+
      ' · '+sizeText(matches.reduce((n,r)=>n+r.sizeBytes,0));
    $('shelfEmpty').hidden = matches.length > 0;
    if (!rows.length) empty('No clips yet', $('shelfAuto').checked ?
        'What you save in Momentsnip Desktop shows up here. You can also drop videos, pictures and sound anywhere in this window, or send some from your phone.' :
        'Drop videos, pictures and sound anywhere in this window, send some from your phone, or choose Add to library after a save.','Add files…',addFiles);
    else if (!matches.length && folders.current && !key && !filter) {
      if (folders.name) empty('This folder is empty','Drag clips onto its name from Library, or drop files here. You can also select clips and choose Add to folder.');
      else empty('Everything has a folder','New clips wait here until you file them.');
    } else if (!matches.length) {
      const others = samples || !folders.current ? 0 : rows.filter(hits).length;
      if (others) empty('Nothing here matches',(others===1 ? 'One file' : others+' files')+' elsewhere in your library '+(others===1 ? 'does.' : 'do.'),'Search all files',()=>folders.show(''));
      else empty('No matches','Try a different name or filter.','Clear search',clearSearch);
    }
    if (!samples) folders.mount(rows.map(row=>row.id),matches.map(row=>row.id));
    if (focusId) while (count < matches.length && matches.findIndex(row=>row.id===focusId) >= count) count += pageSize;
    grow();
    room.redrawn();
    typeMenu.refresh();orderMenu.refresh();
    if (focusId) (cardFor(focusId)?.querySelector('[data-pick]') || search).focus({preventScroll:true});
  }
  let drawn = new Map(), lastDay;
  const cards = () => [...list.querySelectorAll('li[data-id]')];
  // A line over each day. It is only as many words as it takes, and one button.
  function dayLine(day) {
    const li = make('li'), some = found.filter(row=>dayOf(row.addedMs)===day), pick = make('button');
    li.className = 'shelfDay';
    li.day = {key:'day:'+day,ids:some.map(row=>row.id)};
    pick.type = 'button';pick.className = 'text';
    // One clip has a box of its own.
    pick.hidden = some.length===1;
    pick.onclick = () => folders.choose(li.day.ids,!li.day.all);
    li.append(make('h3',dayName(day)),make('small',some.length+(some.length===1?' file':' files')),pick);
    return li;
  }
  function dayLabels() {
    const picked = new Set(folders.picked);
    for (const li of list.querySelectorAll('.shelfDay')) {
      li.day.all = li.day.ids.every(id=>picked.has(id));
      const button = li.querySelector('button'), says = li.day.all ? 'Clear this day' : 'Select this day';
      if (button.textContent !== says) button.textContent = says;
      button.setAttribute('aria-label',says+', '+li.querySelector('h3').textContent);
    }
  }
  // Add cards up to the current count. Everything already in the list stays where it is.
  function grow() {
    const days = !samples && order.value === 'date';
    for (const row of found.slice(cards().length,count)) {
      if (days && dayOf(row.addedMs) !== lastDay) list.append(dayLine(lastDay = dayOf(row.addedMs)));
      list.append(card(row));
    }
    wall();
    $('shelfMore').hidden = found.length <= count;
    if (!samples) folders.mark();
    // Watching again reports the end once more, even if it never left the view.
    ends.unobserve($('shelfMore'));ends.observe($('shelfMore'));
  }
  // Columns of clips, each as tall as its own shape needs. The next clip goes to the shortest column.
  // A clip that is on the wall already glides to its new place. One that wasn't fades in there.
  let placed = new Map();
  function wall(still) {
    if (!dialog.open) return;
    const style = getComputedStyle(list), columns = style.gridTemplateColumns.split(' '), gap = parseFloat(style.columnGap);
    const width = parseFloat(columns[0]), tall = columns.map(() => 0), before = placed, near = [];
    placed = new Map();
    const seen = dialog.scrollTop-300, end = seen+innerHeight+900;
    let first = 0, span = columns.length, row = 0;   // the columns this day has, and where its row starts
    for (const li of list.children) {
      if (li.day) {
        // Short days share a row, each no narrower than its own line. A full one starts every column again.
        const needs = Math.min(columns.length,Math.max(li.day.ids.length,Math.ceil((260+gap)/(width+gap))));
        if (first+span+needs <= columns.length) first += span;
        else { first = 0;row = Math.max(...tall);tall.fill(row); }
        span = needs;
        const top = row, height = 32, to = {x:first*(width+gap),y:top,w:width}, from = before.get(li.day.key);
        Object.assign(li.style,{gridColumn:`${first+1} / span ${span}`,top:top+'px',height:height+'px'});
        tall.fill(top+height+10,first,first+span);
        placed.set(li.day.key,to);
        if (!still && before.size && top < end && top+height > seen) near.push([li,from,to]);
        continue;
      }
      // A missing file also says what to do, so its card needs room for that.
      const least = li.classList.contains('isGone') && list.dataset.size !== 'small' ? 122 : 68;
      const mine = tall.slice(first,first+span), column = first+mine.indexOf(Math.min(...mine)), top = tall[column], height = Math.max(least,Math.round(width/li.spot.shape));
      Object.assign(li.spot,{column,top,height});
      Object.assign(li.style,{gridColumn:`${column+1} / ${column+2}`,top:top+'px',height:height+'px'});
      tall[column] += height+gap;
      const to = {x:column*(width+gap),y:top,w:width}, from = before.get(li.dataset.id);
      placed.set(li.dataset.id,to);
      // Only what is near the window moves, so a long library costs no more than a short one.
      if (!still && before.size && (top < end && top+height > seen || from && from.y < end && from.y > seen)) near.push([li,from,to]);
    }
    list.style.height = Math.max(0,...tall.map(end => end-gap))+'px';
    let fresh = 0;
    for (const [li,from,to] of near) from ? motion.glide(li,from,to) : motion.appear(li,fresh++);
  }
  let across = 0;
  new ResizeObserver(([{contentRect}]) => { if (contentRect.width !== across) { across = contentRect.width;wall(true); } }).observe(list);
  // The clip an arrow key moves to: the one you can see in that direction.
  function beside(li,key) {
    const all = cards(), at = all.indexOf(li), {column,top,height} = li.spot, middle = top+height/2;
    const near = (some,far) => some.sort((a,b) => far(a.spot)-far(b.spot))[0];
    if (key === 'arrowup' || key === 'arrowdown') {
      const down = key === 'arrowdown', past = all.filter(one => down ? one.spot.top > top : one.spot.top < top);
      // Down from the end of a short column still reaches the clips below it.
      return near(past.filter(one => one.spot.column === column),spot => Math.abs(spot.top-top)) ||
        (down ? near(past.filter(one => one.spot.top+one.spot.height > top+height),spot => Math.abs(spot.column-column)*1e6+spot.top) : undefined);
    }
    const by = key === 'arrowright' ? 1 : -1;
    // Past either side of the wall, carry on through the list.
    return near(all.filter(one => one.spot.column === column+by),spot => Math.abs(spot.top+spot.height/2-middle)) || all[at+by];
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
    li.classList.toggle('isSound',row.kind==='sound');li.classList.toggle('isGone',!ready);li.classList.toggle('isPicture',row.kind==='picture');
    // A very long or very wide clip is cropped on the wall, and a phone screenshot sooner: they fill it. It opens whole.
    li.spot = {shape:ready && row.kind!=='sound' && row.width && row.height ? Math.max(row.kind==='picture' ? .7 : .45,Math.min(2.4,row.width/row.height)) : 16/9};
    info.className='shelfInfo';
    const detail = ready ? (row.kind==='sound' ? kindOf(row) : row.width+' × '+row.height)+' · '+sizeText(row.sizeBytes) :
      row.status==='missing' ? (row.folder ? 'File missing. It was in “'+row.folder+'”.' : 'File missing.') : 'This file was edited after you added it.';
    info.append(title,make('small',detail));
    info.lastChild.className='shelfDetail';
    if (samples) {
      const credit=make('small',row.category+' · '+row.credit);
      credit.title=row.source;
      info.append(credit);
    }
    const canvas=make('canvas');canvas.width=canvas.height=0;canvas.dataset.id=id;
    canvas.setAttribute('aria-hidden','true');
    const poster = drawn.get(id);
    if (ready && poster && poster.dataset.version === String(row.addedMs)) {
      preparePoster(canvas,poster.width,poster.height).drawImage(poster,0,0);
      canvas.dataset.ready='1';
    }
    canvas.dataset.version=String(row.addedMs);
    // The picture is the play button. A missing file keeps its place.
    const play=make(ready?'button':'div');
    play.className='shelfPlay';
    // The name shows two lines. The rest is one pause away.
    play.addEventListener('pointerenter',()=>{ play.title=title.scrollHeight>title.clientHeight+1 || title.scrollWidth>title.clientWidth+1 ? row.filename : ''; });
    play.append(canvas);
    if (ready) {
      play.type='button';
      play.setAttribute('aria-label',verb(row)+' '+nameOf(row));
      if (timeOf(row)) {
        const badge=make('span');badge.className='shelfTime';
        badge.append(glyph('play'),row.kind==='gif'?'GIF '+timeOf(row):timeOf(row));
        play.append(badge);
      }
      if (!samples) folders.decorate(li,id,row.filename,play);
      play.addEventListener('click',()=>openViewer(rowOf(id)));
      if (row.kind === 'video') {
        play.addEventListener('pointerenter',e=>{ if (e.pointerType === 'mouse') peek(row,play); });
        play.addEventListener('pointerleave',peekEnd);
        li.addEventListener('ms-lift',peekEnd);
      }
    } else {
      play.append(goneMark());
      if (!samples) folders.decorate(li,id,row.filename,play);
    }
    const tick=li.querySelector('.ms-check');
    tick?.replaceChildren(ticketMark());
    const shot=make('div');
    shot.className='shelfShot';
    // The checkbox rises with the picture, so it stays level with the time beside it.
    if (tick) shot.append(tick);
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
      const quick=make('button',samples ? 'Add to library' : 'Copy file');
      quick.className='shelfQuick';
      quick.setAttribute('aria-label',quick.textContent+' · '+nameOf(row));
      quick.onclick=()=>action(()=>samples ? add('starter_add',{id}) : copyFiles([id]));
      shot.append(quick);
    }
    if (!ready && !samples) {
      const gone=row.status==='missing', seek=make('button',gone ? 'Find…' : 'Use as it is now');
      seek.className='shelfFind outline';
      seek.setAttribute('aria-label',gone ? 'Find '+nameOf(row) : 'Use '+nameOf(row)+' as it is now');
      seek.onclick=()=>action(()=>gone ? find(id) : accept(id));
      shot.append(seek);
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
  // gone: how many of the clips asked for aren’t where they were.
  async function copyFiles(ids,gone=0) {
    await invoke('library_copy',{ids});
    const files=ids.map(rowOf), big=files.filter(row=>row.sizeBytes>CHAT), one=files.length===1;
    for (const id of ids) copiedMark(id);
    report((one ? 'File copied.' : files.length+' files copied.')+(!gone ? '' : gone===1 ? ' 1 is missing and wasn’t copied.' : ' '+gone+' are missing and weren’t copied.')+' Paste into a chat, a folder or any app that takes files.'+(!big.length ? '' :
      (one ? ' It’s' : big.length===1 ? ' “'+big[0].filename+'” is' : ' '+big.length+' of them are')+' over 20 MB, the most Discord takes without Nitro.'+
      (big.some(row=>row.kind==='video') && !samples ? ' Trim can save a smaller one.' : '')));
  }
  // A stamp on the picture, where the eye already is. The words go to the line above.
  function copiedMark(id) {
    const shot=[...list.children].find(li=>li.dataset.id===id)?.querySelector('.shelfShot');
    if (!shot) return;
    shot.querySelector('.shelfCopied')?.remove();
    const mark=make('span','Copied');
    mark.className='shelfCopied';mark.setAttribute('aria-hidden','true');
    shot.append(mark);
    setTimeout(()=>mark.remove(),1400);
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
  async function find(id) {
    const entry=await invoke('library_find',{id});
    if (!entry) return report('Nothing changed.');
    Object.assign(rowOf(id),{folder:null},entry);
    if (dialog.open) render(id);
    window.dispatchEvent(new Event('library-changed'));
    report('Found “'+entry.filename+'”.');
  }
  // Edited where it is, by the person or their editor. It keeps its star and folders.
  async function accept(id) {
    Object.assign(rowOf(id),await invoke('library_accept',{id}));
    if (dialog.open) render(id);
    window.dispatchEvent(new Event('library-changed'));
    report('“'+rowOf(id).filename+'” is up to date.');
  }
  async function change(id,name) {
    const entry=await invoke('library_rename',{id,name});
    Object.assign(rowOf(id),entry);
    if (dialog.open) render(id);
    window.dispatchEvent(new Event('library-changed'));
  }
  // Asked before the library closes, so Keep this clip leaves you where you were.
  async function trimClip(row) {
    const large = row.sizeBytes > LARGE;
    if (!(await mayReplace())) return;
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
    const put=(icon,text,keys,run)=>{
      const b=make('button'), words=make('span',text);
      b.type='button';b.setAttribute('role','menuitem');b.tabIndex=-1;
      b.append(glyph(icon),words);
      if (keys) { const k=make('kbd',keys);k.setAttribute('aria-hidden','true');b.append(k);b.setAttribute('aria-keyshortcuts',keys.replace('Ctrl','Control').replace('Del','Delete').replace(' ','+')); }
      b.onclick=()=>{ menu.hidePopover();void action(run); };
      menu.append(b);
    };
    const rule=()=>{ if (menu.lastElementChild) { const hr=make('hr');menu.append(hr); } };
    if (many) {
      const usable=many.filter(id=>rowOf(id).status==='ready'), starred=many.every(id=>rowOf(id).favorite);
      menu.setAttribute('aria-label',many.length+' selected clips');
      if (usable.length) put('copy','Copy '+usable.length+(usable.length===1?' file':' files'),'Ctrl C',()=>copyFiles(usable,many.length-usable.length));
      put('folder','Add to folder…','M',()=>later(()=>folders.file(many)));
      put('star',starred?'Remove favorites':'Favorite','F',()=>favorite(many,!starred));
      rule();
      put('minus','Remove from library','Del',()=>forget(many));
    } else {
      menu.setAttribute('aria-label','Actions for '+nameOf(row));
      if (ready) put('play',verb(row),'P',()=>later(()=>openViewer(row)));
      if (ready && video) { put('spark','Edit in Tiltup','E',()=>editClip(id));menu.lastElementChild.className='toTiltup'; }
      if (ready && video && !samples) put('cut',row.sizeBytes>LARGE?'Trim smaller':'Trim','T',()=>trimClip(row));
      rule();
      if (ready) put('copy','Copy file','Ctrl C',()=>copyFiles([id]));
      if (samples) put('plus','Add to library','',()=>add('starter_add',{id}));
      else {
        if (ready) {
          put('out','Show in folder','',()=>showFile(id));
          put('edit','Rename…','F2',()=>later(()=>rename(id)));
        } else if (row.status==='missing') put('folder','Find the file…','',()=>find(id));
        else put('ok','Use as it is now','',()=>accept(id));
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
    let left=Math.max(8,Math.min(atEnd?x-w:x,right-w-8)), top=y;
    if (y+h>innerHeight-8) {
      const over=y-h-(atEnd?from.offsetHeight+8:0);
      top=Math.max(8,over);
      // No room under or over the button: beside it, so a second click never lands on a step.
      if (atEnd && over<8) {
        const r=from.getBoundingClientRect();
        top=Math.max(8,innerHeight-h-8);
        left=r.left-w-4>=8 ? r.left-w-4 : Math.min(r.right+4,right-w-8);
      }
    }
    menu.style.left=left+'px'; menu.style.top=top+'px';
    if (from?.classList.contains('shelfDots')) from.setAttribute('aria-expanded','true');
    cardFor(id)?.classList.add('is-open');
    menu.firstElementChild.focus({preventScroll:true});
  }
  // Runs once this action has let go of the library, for steps that open something of their own.
  const later = run => { setTimeout(run); };
  // The second half of a double click belongs to where the first one landed. It never starts an edit, and it does
  // nothing in a viewer that the first half opened.
  let openedAt = 0;
  for (const place of [dialog,viewer]) place.addEventListener('click',event=>{
    if (event.detail>1 && (event.target.closest('.toTiltup') || place===viewer && Date.now()-openedAt<700)) event.stopImmediatePropagation();
  },true);
  menu.addEventListener('toggle',event=>{
    if (event.newState==='open') return;
    closed={by:opener,at:Date.now()};
    if (opener?.classList.contains('shelfDots')) opener.setAttribute('aria-expanded','false');
    for (const li of list.querySelectorAll('.is-open')) li.classList.remove('is-open');
    opener=null;
  });
  const named = event => {
    const key=event.key==='Delete' ? 'Del' : event.key.length===1 ? event.key.toUpperCase() : event.key;
    const word=(event.ctrlKey || event.metaKey ? 'Ctrl ' : '')+key;
    return !event.altKey && !event.shiftKey && [...menu.querySelectorAll('kbd')].some(k=>k.textContent===word) && word;
  };
  menu.addEventListener('keydown',event=>{
    const items=[...menu.querySelectorAll('button')], at=items.indexOf(document.activeElement), key=event.key;
    const to={ArrowDown:at+1,ArrowUp:at-1,Home:0,End:items.length-1}[key];
    if (to!==undefined) { event.preventDefault();event.stopPropagation();items.at(to%items.length).focus(); }
    else if (key==='Tab' || key==='Escape') { event.preventDefault();menu.hidePopover(); }
    // The keys printed beside the steps do what they say here too, and the menu goes.
    else if (named(event)) { event.preventDefault();event.stopPropagation();if (!event.repeat) items.find(b=>b.querySelector('kbd')?.textContent===named(event)).click(); }
    else if (key.length===1 && key!==' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const ring=[...items.slice(at+1),...items.slice(0,at+1)];
      ring.find(b=>b.querySelector('span').textContent.toLowerCase().startsWith(key.toLowerCase()))?.focus();
    }
  });
  list.addEventListener('contextmenu',event=>{
    if (event.target.closest('input')) return;
    const li=event.target.closest('li[data-id]');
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
  // Chrome sizes its player controls from where the video was before a layout, so they can stop partway
  // across. One more layout once it is in place gets them right.
  new ResizeObserver(()=>requestAnimationFrame(()=>{
    film.style.paddingRight = '1px';
    requestAnimationFrame(()=>{ film.style.paddingRight = ''; });
  })).observe(film,{box:'border-box'});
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
  // Until a film has loaded, Chrome reads the empty player out as “Unable to play media”. So it only
  // becomes a player, and only takes the focus, once there is something to play.
  viewer.tabIndex = -1;
  function playable(on) {
    if (!on && document.activeElement === film) viewer.focus({preventScroll:true});
    film.controls = on;
    if (on) film.removeAttribute('aria-hidden'); else film.setAttribute('aria-hidden','true');
    if (on && document.activeElement === viewer) film.focus({preventScroll:true});
  }
  playable(false);
  function unload() {
    playable(false);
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
      row.addedMs && !samples ? 'added '+dates.format(row.addedMs) : '',
      shown.length>1 && at>=0 ? (at+1)+' of '+shown.length : ''].filter(Boolean).join(' · ');
    const first = at < 1, last = at < 0 || at >= shown.length-1, held = document.activeElement;
    // Focus moves before its arrow turns off, so the keyboard stays in the viewer.
    if (held === $('viewerPrev') && first) $(last ? 'viewerClose' : 'viewerNext').focus();
    if (held === $('viewerNext') && last) $(first ? 'viewerClose' : 'viewerPrev').focus();
    $('viewerPrev').disabled = first;
    $('viewerNext').disabled = last;
    film.hidden = row.kind === 'gif' || row.kind === 'picture';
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
    const bar = $('viewerActions');
    bar.replaceChildren();
    const put = (label,run,cls='outline') => {
      const b = make('button',label);
      b.className = cls;
      b.onclick = () => action(()=>run(b));
      bar.append(b);
    };
    const video = row.kind === 'video';
    if (video) put('Edit in Tiltup',()=>{film.pause();return editClip(row.id);},'shelfPaper toTiltup');
    if (video && !samples) put(row.sizeBytes > LARGE ? 'Trim smaller' : 'Trim',()=>trimClip(row));
    put('Copy file',()=>copyFiles([row.id]));
    put('Show in folder',()=>showFile(row.id));
    if (samples) put('Add to library',async()=>{ viewer.close(); await add('starter_add',{id:row.id}); });
  }
  async function load(row) {
    const mine = ++turn;
    unload();
    notice.textContent = '';
    try {
      if (film.hidden) {
        const data = await invoke(row.kind === 'gif' ? 'library_thumbnail' : 'library_picture',{id:row.id});
        if (mine !== turn || !viewer.open) return;
        const type = row.kind === 'gif' ? row.credit ? 'webp' : 'gif' : row.filename.split('.').pop().toLowerCase().replace('jpg','jpeg');
        gif.src = URL.createObjectURL(new Blob([data],{type:'image/'+type}));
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
      viewer.showModal();openedAt=Date.now();
      (film.hidden ? $('viewerClose') : film.controls ? film : viewer).focus({preventScroll:true});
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
    else if (key==='Escape') { event.preventDefault();event.stopPropagation(); shut(); }
    else if (playing && !samples && !pending && !event.repeat && !event.shiftKey && /^[fm]$/i.test(key)) {
      event.preventDefault();const {id,favorite:on}=playing;
      if (/m/i.test(key)) folders.file([id]); else void action(()=>favorite([id],!on));
    }
    else if (key===' ' && event.target===viewer && !film.hidden) { event.preventDefault(); if (film.controls) film.paused ? film.play().catch(()=>{}) : film.pause(); }
  });
  // Name what this window can't play, and the way to a clip that does. `film.error` and the size are
  // the film's own word, so a slow start is never called a fault.
  async function explain() {
    const mine = turn, row = playing;
    if (!row || !film.hasAttribute('src')) return;
    const broken = !!film.error, blind = broken || row.kind==='video' && !film.videoWidth;
    if (row.kind!=='video' && !broken) return;
    const fit = row.kind==='video' && !samples ? await invoke('library_fit',{id:row.id}).catch(()=>null) : null;
    if (mine !== turn || !viewer.open || broken && !film.error) return;
    if (blind && fit?.picture) notice.textContent = 'This window can’t show '+fit.picture+' video. Choose Trim to save it as an MP4 that plays here.';
    else if (blind) notice.textContent = 'This file can’t play here. Show in folder opens it in your own player.';
    else if (fit?.sound) notice.textContent = 'Its '+fit.sound+' sound doesn’t play here. Choose Trim to save an MP4 with sound that does.';
  }
  film.addEventListener('error',()=>{ if (film.hasAttribute('src')) { playable(false);void explain(); } });
  film.addEventListener('loadedmetadata',()=>{ notice.textContent='';playable(true);void explain(); });
  viewer.addEventListener('close',()=>{
    turn++;unload();
    void invoke('library_stop').catch(()=>{});
    const row = playing, opener = returnTo;
    playing = returnTo = null;
    if (opener) { dialog.close(); if (opener.isConnected) focusEl(opener); return; }
    if (dialog.open && row) (cardOf(row)?.closest('button') || search).focus({preventScroll:true});
  });

  dialog.addEventListener('keydown',event=>{
    if (event.key.toLowerCase()!=='z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.target.matches('input[type=text]') || event.target===search && search.value) return;
    if (undo.length && !folders.open) { event.preventDefault();stepBack(); }
  });
  // Ctrl+C as in File Explorer: what is selected, else the clip pointed at or reached by the keyboard, whichever was last.
  let byKey=false;
  list.addEventListener('pointermove',()=>{ byKey=false; });
  list.addEventListener('focusin',event=>{ byKey=event.target.matches(':focus-visible'); });
  // It listens on the page, because a press on an empty spot leaves the keyboard nowhere in the library.
  function toCopy() {
    if (viewer.open) return playing ? [playing.id] : [];
    if (!samples && folders.picked.length) return folders.picked;
    const keyed=list.querySelector('li[data-id]:has(:focus-visible)'), under=list.querySelector('li[data-id]:hover');
    const li=(byKey ? keyed || under : under || keyed) || document.activeElement?.closest?.('#shelfFiles li[data-id]');
    return li ? [li.dataset.id] : [];
  }
  document.addEventListener('keydown',event=>{
    if (event.key.toLowerCase()!=='c' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.repeat || event.defaultPrevented) return;
    if (!dialog.open || pending || folders.busy || folders.open || document.querySelector('dialog[open]:not(#shelf,#viewer)')) return;
    // Selected words are copied as ever. A field with nothing selected in it has nothing to copy.
    if (event.target.selectionStart !== event.target.selectionEnd || String(getSelection())) return;
    if (menu.matches(':popover-open')) { event.preventDefault();[...menu.children].find(b=>b.getAttribute('aria-keyshortcuts')==='Control+C')?.click();return; }
    const wanted=toCopy(), files=wanted.filter(id=>rowOf(id)?.status==='ready');
    if (!wanted.length) return report('Point at a clip or select some, then press Ctrl+C.');
    event.preventDefault();
    if (files.length) void action(()=>copyFiles(files,wanted.length-files.length));
    else report(wanted.length===1 ? 'That file isn’t where it was, so it can’t be copied.' : 'Those files aren’t where they were, so they can’t be copied.');
  });
  list.addEventListener('keydown',event=>{
    if (pending || folders.busy || event.altKey || event.isComposing || event.defaultPrevented) return;
    const li=event.target.closest('li');
    if (!li) return;
    // On a day's own line there is no clip: the keys for many work on what is selected, and the arrows step onto its clips.
    const key=event.key.toLowerCase(), id=li.dataset.id, row=rowOf(id), ready=row?.status==='ready';
    const chosen=samples ? [] : folders.picked, ids=row && !chosen.includes(id) ? [id] : chosen;
    const act=run=>{ event.preventDefault();if (!event.repeat) run(); };
    if (event.ctrlKey || event.metaKey) {
      if (key==='a' && !samples) act(()=>{ folders.reach(found[0].id,found[0].id);folders.reach(found.at(-1).id,found[0].id); });
      return;
    }
    if (/^arrow(up|down|left|right)$/.test(key) && !samples) {
      event.preventDefault();
      const to=(row ? beside(li,key) : list.querySelector(`li[data-id="${CSS.escape(li.day.ids[0])}"]`))?.querySelector('[data-pick]');
      if (!to) return;
      if (event.shiftKey && row) folders.reach(to.dataset.pick,id);
      to.focus();
      return;
    }
    if (event.shiftKey || !ids.length) return;
    if (key==='p' && ready) act(()=>openViewer(row));
    else if (key==='e' && ready && row.kind==='video') act(()=>void action(()=>editClip(id)));
    else if (samples) return;
    else if (key==='t' && ready && row.kind==='video') act(()=>void action(()=>trimClip(row)));
    else if (key==='f') act(()=>void action(()=>favorite(ids,!ids.every(id=>rowOf(id).favorite))));
    else if (key==='m') act(()=>folders.file(ids));
    else if (key==='f2' && row) act(()=>rename(id));
    else if (key==='delete') act(()=>void action(()=>forget(ids)));
  });
  function reset() { count=pageSize; render(); }
  // What the search was read as. While it is empty and in use: a few searches that find something here.
  const tips = $('shelfTips');
  function hints(chips = []) {
    const typing = document.activeElement===search || tips.contains(document.activeElement);
    const ideas = !samples && !search.value.trim() && typing && rows.length > 5 ? searchIdeas(rows.filter(row=>folders.contains(row.id))) : [];
    const key = JSON.stringify([chips,ideas]);
    if (tips.dataset.key === key) return;
    tips.dataset.key = key;
    tips.hidden = !chips.length && !ideas.length;
    tips.replaceChildren(...chips.map(chip=>{ const one = make('span',chip);one.className = 'shelfChip';return one; }));
    if (ideas.length) tips.append(make('span','Try'),...ideas.map(idea=>{
      const one = make('button',idea);
      one.type = 'button';one.className = 'shelfChip';
      one.onclick = () => { search.value = idea;reset();search.focus(); };
      return one;
    }));
    tips.toggleAttribute('data-read',!!chips.length);
  }
  search.addEventListener('focus',()=>{ if (!search.value.trim()) hints(); });
  // Pressing a chip takes the focus from the box first. The chips stay for that press.
  tips.addEventListener('pointerdown',event=>event.preventDefault());
  for (const el of [search,tips]) el.addEventListener('focusout',()=>setTimeout(()=>{ if (!search.value.trim()) hints(); }));
  function showSamples(enabled) {
    samples=enabled;
    $('shelfAutoLabel').hidden=enabled;
    $('shelfChromeLabel').hidden=enabled;
    folders.leave();
    $('shelfFolders').hidden=enabled;
    $('shelfBulk').hidden=true;
    dialog.classList.toggle('samples',enabled);
    $('shelfTitle').textContent=samples?'Sample clips':'Clip library';
    $('shelfAdd').hidden=$('shelfPhone').hidden=samples;
    samplesButton.textContent=samples?'Your clips':'Samples';
    $('localNote').textContent=samples?
      'Only samples you add will appear in your library.':myNote;
    $('shelfLabel').textContent=search.placeholder=samples?'Search samples':'Find by name, day, kind or site';
    list.setAttribute('aria-label',samples?'Sample clips':'Saved clips');
    for (const option of type.options) {
      if (['favorite','offline','large'].includes(option.value)) option.hidden=samples;
    }
    order.options[0].textContent=samples?'Featured':'Newest first';
    search.value='';type.value='';order.value=enabled ? 'date' : sorted();
  }
  // Kept beside the library itself, because the clip is added before this page has any part in it.
  // It is read when the library opens, like the rest of it: hidden clips stay unread until then.
  const fromChrome = $('shelfChrome');
  const chromeChoice=()=>void invoke('library_chrome').then(on=>{ fromChrome.checked=on; }).catch(()=>{});
  fromChrome.onchange=async()=>{
    const keep=fromChrome.checked;
    try {
      fromChrome.checked=await invoke('library_chrome',{keep});
      report(keep ? 'What you save in Chrome will appear here. Files stay in their folders.' :
        'What you save in Chrome stays out of the library. Existing entries stay in it.');
    } catch (err) { fromChrome.checked=!keep;report(String(err),true); }
  };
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
    const added = answer?.entries || (answer ? [answer] : []), missed = leftOut(answer?.skipped || []);
    if (session !== visit || !dialog.open) return;
    if (!added.length) { if (missed || args?.dropped) report(missed);return; }
    closeOffer();
    const [refreshed,groups] = await Promise.all([invoke('library_entries'),invoke('library_folders')]);
    if (session !== visit || !dialog.open) return;
    rows = refreshed;folders.reset(groups);
    showSamples(false);
    count=pageSize;render(added.at(-1).id);
    const what=added.length === 1 ? 'Added “'+added[0].filename+'”' : 'Added '+added.length+' files';
    if (folder) await folders.put(added.map(entry=>entry.id),folder,name=>what+' to '+name+'.'+(missed && ' '+missed));
    else report(what+(added.length === 1 ? '. The original stays in its folder.' : '. The originals stay in their folders.')+(missed && ' '+missed));
  }
  // Say which files were left out and why. Files with the same reason share one sentence.
  function leftOut(skipped) {
    const why = new Map();
    for (const {name,reason} of skipped) why.set(reason,[...why.get(reason) || [],'“'+name+'”']);
    return [...why].map(([reason,names])=>{
      const more = names.length > 3 ? names.length-2 : 0, said = more ? [...names.slice(0,2),more+' more'] : names;
      return (said.length>1 ? said.slice(0,-1).join(', ')+' and '+said.at(-1) : said[0])+(names.length>1 ? ' weren’t added. ' : ' wasn’t added. ')+reason;
    }).join(' ');
  }
  /* ---------- Files dropped from File Explorer ---------- */
  const takesFiles = () => dialog.open && !viewer.open && !folders.open && !folders.busy && !folders.dragging && !samples && !pending && !active &&
    $('shelfEmptyTitle').textContent !== 'Your library list can’t be read' && !document.querySelector('dialog[open]:not(#shelf)');
  function takeFiles(files,folder) {
    window.dropHint(false);
    const into = folder ?? (folders.name ? folders.current : '');
    return action(async()=>{
      report('Adding your files…');
      const short=await window.handOver(files);
      await add('library_add',{dropped:true},into);
      if (short) status.textContent+=' '+(short===1 ? 'One file' : short+' files')+' didn’t arrive. Drop '+(short===1 ? 'it' : 'the rest')+' again.';
    });
  }
  window.shelfFiles = {
    ready:takesFiles,
    get text(){ return folders.name ? 'Drop to add to '+folders.name : 'Drop to add to your library'; },
    take:takeFiles,
    async open(files) { await $('shelfOpen').onclick();if (takesFiles()) await takeFiles(files); },
  };
  $('shelfAdd').onclick=addFiles;

  /* ---------- Pictures from a phone ---------- */
  // The card shows a code, then what comes in. Rust listens for that one phone while the card is open.
  const phone = $('phone'), side = 4;
  let call = 0, tried = 0, sent = [], refused = [];
  // What was refused stays on the card while the rest come in.
  function phoneSays(text,why = leftOut(refused)) {
    $('phoneSaid').textContent = text;
    if ($('phoneWhy').textContent !== why) $('phoneWhy').textContent = why;
    $('phoneWhy').hidden = !why;
    $('phoneMeter').hidden = true;
  }
  // The tile holds one thing at a time: the code, the newest arrival or the mascot.
  function phoneShows(what) {
    for (const id of ['phoneCode','phoneLast','phoneMark']) $(id).toggleAttribute('hidden',id !== what);
    $('phoneTile').classList.toggle('isCode',what === 'phoneCode');
    $('phoneSteps').hidden = what !== 'phoneCode';
    $('phoneHelp').hidden = what !== 'phoneCode';
  }
  async function phoneStart() {
    const mine = ++call, news = new Channel();
    news.onmessage = said => {
      if (mine === call && phone.open) phoneNews(said);
      // It was already being checked when the card closed.
      else if (said.what === 'added') { window.dispatchEvent(new Event('library-changed'));void refresh(); }
    };
    $('phoneAgain').hidden = true;
    phoneShows('phoneMark');
    phoneSays('Making a code…');
    try {
      const code = await invoke('phone_open',{turn:tried,news});
      if (mine !== call || !phone.open) return;
      $('phoneCode').setAttribute('viewBox',[-side,-side,code.size+2*side,code.size+2*side].join(' '));
      $('phoneCode').firstElementChild.setAttribute('d',code.path);
      $('phoneOther').hidden = !code.more;
      phoneShows('phoneCode');
      phoneSays('Waiting for your phone. Both need the same Wi-Fi.');
    } catch (err) {
      if (mine !== call || !phone.open) return;
      phoneSays('',String(err));
      $('phoneAgain').textContent = 'Try again';
      $('phoneAgain').hidden = false;
    }
  }
  const tally = () => sent.length + (sent.length === 1 ? ' file' : ' files') + ' added.';
  function phoneNews(said) {
    const again = $('phoneAgain');
    if (said.what === 'visited') {
      if ($('phoneCode').hasAttribute('hidden')) return;
      phoneShows('phoneMark');
      phoneSays('Your phone is connected. Choose photos or videos on it.');
    } else if (said.what === 'receiving') {
      // Sent again, so the last refusal no longer counts.
      if (!said.percent) refused = refused.filter(one=>one.name !== said.name);
      phoneSays('Receiving “' + said.name + '”');
      $('phoneMeter').hidden = false;
      $('phoneMeter').value = said.percent;
    } else if (said.what === 'added') {
      sent.push(said.id);
      phoneSays(tally());
      $('phoneDone').hidden = false;
      window.dispatchEvent(new Event('library-changed'));
      void refresh().then(() => phoneLast(said.id));
    } else if (said.what === 'failed') {
      refused = [...refused.filter(one=>one.name !== said.name),{name:said.name,reason:said.reason}];
      phoneSays(sent.length ? tally() : '');
    } else {
      phoneShows(sent.length ? 'phoneLast' : 'phoneMark');
      phoneSays((sent.length ? tally() + ' ' : '') + 'This code has run out.');
      again.textContent = 'Show a new code';
      again.hidden = false;
    }
  }
  async function phoneLast(id) {
    const row = rowOf(id), canvas = $('phoneLast'), mine = call;
    if (!row || row.kind === 'sound') return;
    try {
      const bitmap = await decode(row,await invoke('library_thumbnail',{id}));
      if (mine === call && phone.open && sent.at(-1) === id) {
        canvas.width = bitmap.width;canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap,0,0);
        phoneShows('phoneLast');
        if (!calm()) canvas.animate([{opacity:0,transform:'translateY(18px) scale(.92)'},{opacity:1,transform:'none'}],{duration:320,easing:'cubic-bezier(.3,1.3,.5,1)'});
      }
      bitmap.close();
    } catch {}
  }
  $('shelfPhone').onclick = () => {
    if (pending || folders.busy || phone.open) return;
    if (active || selected) return report('Finish the current offer before adding from your phone.');
    sent = [];refused = [];tried = 0;
    $('phoneDone').hidden = true;
    $('phoneHelp').open = false;
    phone.showModal();
    void phoneStart();
  };
  $('phoneAgain').onclick = () => void phoneStart();
  $('phoneOther').onclick = () => { tried++;void phoneStart(); };
  $('phoneClose').onclick = $('phoneDone').onclick = () => phone.close();
  phone.addEventListener('close',async () => {
    call++;
    void invoke('phone_close').catch(() => {});
    if (!sent.length || !dialog.open) return;
    if (late || !sent.every(rowOf)) await refresh();
    const ids = sent.filter(rowOf);
    sent = [];
    if (!ids.length || !dialog.open) return;
    // Show them, in the open folder if there is one, and select them, so Ctrl+C is all that’s left.
    search.value='';type.value='';
    const into = folders.name ? folders.current : '', where = name => (ids.length === 1 ? 'Added 1 file' : 'Added ' + ids.length + ' files') + ' from your phone' + (name ? ' to ' + name : '') + '.';
    if (into) await folders.put(ids,into,where);
    else { folders.leave();render(); }
    if (!dialog.open) return;
    render(ids.at(-1));
    folders.pick(ids);
    report(where(into && folders.name) + ' Press Ctrl+C to copy ' + (ids.length === 1 ? 'it.' : 'them.'));
  });
  const sorted = () => [...order.options].some(o=>o.value===recall('shelf-sort')) ? recall('shelf-sort') : 'date';
  search.oninput=reset;type.onchange=reset;
  // Down goes from the search to what it found.
  search.addEventListener('keydown',event=>{
    const first=event.key==='ArrowDown' && list.querySelector('[data-pick]');
    if (first) { event.preventDefault();first.focus(); }
  });
  order.onchange=()=>{ if (!samples) keep('shelf-sort',order.value);reset(); };
  $('shelfMore').onclick=()=>{const from=cards().length;count+=pageSize;grow();cards()[from]?.querySelector('button')?.focus();};
  for (const size of document.getElementsByName('shelfSize')) {
    if (size.value===recall('shelf-size')) size.checked=true;
    size.onchange=()=>{ keep('shelf-size',size.value);sizes(); };
  }
  const sizes = () => { list.dataset.size=document.querySelector('[name=shelfSize]:checked').value;wall(); };
  // The folder pill closes the way any menu does: Esc, or a press somewhere else.
  const rail = document.querySelector('.shelfRail'), tree = $('shelfFolders').querySelector('.ms-tree'), pill = tree.querySelector('.ms-picker');
  const foldersOpen = () => tree.classList.contains('expanded') && pill.offsetWidth > 0;
  rail.addEventListener('keydown',e=>{ if (e.key!=='Escape' || !foldersOpen()) return;e.preventDefault();e.stopPropagation();pill.click();pill.focus(); });
  dialog.addEventListener('pointerdown',e=>{
    if (!foldersOpen() || rail.contains(e.target)) return;
    if (!e.target.closest('[data-drag]')) return pill.click();
    // A press on a clip may be the start of a drag to one of these folders. They close only if it turns out to be a click.
    const wait=new AbortController(), {signal}=wait;
    for (const end of ['ms-lift','pointercancel']) addEventListener(end,()=>wait.abort(),{signal});
    addEventListener('pointerup',()=>{ wait.abort();if (foldersOpen()) pill.click(); },{signal});
  });
  sizes();
  $('shelfOpen').onclick=async () => {
    if (busy || pending || dialog.open || $('helpSheet').open) return;
    samplesButton.hidden=true;
    $('shelfEmpty').hidden=true;
    showSamples(false);chromeChoice();dialog.showModal();dialog.scrollTop=0;
    report('Reading this computer’s library…');
    visit++;
    await fill();
  };
  // Opening the library deals the first clips onto the wall.
  function arrive() {
    if (calm()) return;
    [...list.children].slice(0,pageSize).forEach((li,i)=>li.animate([{opacity:.35,transform:'translateY(14px)'},{opacity:1,transform:'none'}],
      {duration:320,delay:i*18,easing:'cubic-bezier(.16,1,.3,1)',fill:'backwards'}));
  }
  async function fill() {
    const session=visit;
    await action(async () => {
      const [items,pack,groups]=await Promise.all([invoke('library_entries'),invoke('starter_available').catch(()=>false),invoke('library_folders')])
        .catch(err=>{ if (session === visit && String(err).startsWith('Couldn’t read the local clip library')) unreadable(); throw err; });
      if(session !== visit) return;
      samplesButton.hidden=pack!==true;
      folders.reset(groups);rows=items;reset();arrive();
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
    peekEnd();undoButton.hidden=true;if (menu.matches(':popover-open')) menu.hidePopover();
    visit++;generation++;closeOffer();observer?.disconnect();observer=null;thumbnails.clear();recent.clear();
    placed.clear();list.replaceChildren();$('shelfKeys').hidden=true;$('shelfEmpty').hidden=true;$('shelfCount').textContent='';shown=[];$('shelfTools').hidden=true;$('shelfMore').hidden=true;
    folders.reset([]);rows=[];search.value='';report('');room.clear();focusEl($('shelfOpen'));
  });
  window.addEventListener('pagehide',closeOffer);
  // A video finished in Tiltup, or a clip opened from Chrome, joins the library while this window is open.
  // The list redraws in place; an open clip, an offer or typed text is left alone.
  const arrived = new Channel();
  let late = false;
  async function refresh() {
    if (!dialog.open || samples) return;
    if (pending || active || selected || viewer.open || folders.dragging || list.querySelector('.shelfRename')) { late = true; return; }
    late = false;
    const session = visit, held = focused();
    const [items,groups] = await Promise.all([invoke('library_entries'),invoke('library_folders')]).catch(() => []);
    if (!items || session !== visit || !dialog.open || pending || viewer.open) return;
    const fresh = items.filter(item => !rows.some(row => row.id === item.id));
    rows = items;folders.sync(groups);
    render(held);
    if (fresh.length) report(fresh.length === 1 ? 'Added “' + fresh[0].filename + '”.' : 'Added ' + fresh.length + ' files.');
  }
  arrived.onmessage = () => { window.dispatchEvent(new Event('library-changed')); void refresh(); };
  viewer.addEventListener('close',() => { if (late) void refresh(); });
  void invoke('watch_library',{changed:arrived}).catch(() => {});
})();
