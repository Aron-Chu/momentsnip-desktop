'use strict';
// The library's own pieces: the room behind the clips, the ticket checkbox and the two menus.
(() => {
  const make = (tag, cls, text) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = text;
    return item;
  };
  // Only the fixed drawings in this file go through here.
  function drawing(paths, cls, box = 20) {
    const holder = document.createElement('template');
    holder.innerHTML = `<svg class="${cls}" viewBox="0 0 ${box} ${box}" aria-hidden="true">${paths}</svg>`;
    return holder.content.firstChild;
  }

  /* ---------- Checkbox: a ticket that gets punched ---------- */
  window.ticketMark = () => drawing(
    '<path class="punchBody" d="M6.4 2.4h13.2a4 4 0 0 1 4 4v4.7a1.95 1.95 0 0 0 0 3.8v4.7a4 4 0 0 1-4 4H6.4a4 4 0 0 1-4-4v-4.7a1.95 1.95 0 0 0 0-3.8V6.4a4 4 0 0 1 4-4Z"/>' +
    '<path class="punchTick" pathLength="1" d="M8 13.3l3.4 3.4 6.8-7.3"/>', 'punch', 26);
  // A real checkbox stays in the page for the keyboard and screen readers. The ticket is its picture.
  for (const box of document.querySelectorAll('.stubbox')) box.after(ticketMark());

  /* ---------- The room ---------- */
  // Plain dark at rest. The highlighted clip's own picture fills it, and the other clips step back.
  // `picked` names the clip selected last, or nothing.
  window.clipRoom = (dialog, list, bar, picked) => {
    const room = make('div', 'room'), films = [make('canvas'), make('canvas')];
    room.setAttribute('aria-hidden', 'true');
    room.append(...films);
    dialog.prepend(room);
    let over = '', lit = '', front = 0, wait = 0, moved = -1e3;
    const cardOf = id => id && [...list.children].find(li => li.dataset.id === id);
    const picture = li => li && !li.classList.contains('isSound') && li.querySelector('canvas[data-ready]');
    const linear = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    // A small, soft copy. Its brightest part is held low enough for the words on top to stay readable.
    function soften(film, from) {
      const w = film.width = 320, h = film.height = 200, pen = film.getContext('2d', {willReadFrequently:true});
      const zoom = Math.max(w / from.width, h / from.height) * 1.12, across = from.width * zoom, down = from.height * zoom;
      pen.filter = 'blur(2.6px) saturate(1.12)';
      pen.drawImage(from, (w - across) / 2, (h - down) / 2, across, down);
      pen.filter = 'none';
      const image = pen.getImageData(0, 0, w, h), px = image.data;
      let top = 0;
      for (let i = 0; i < px.length; i += 4) top = Math.max(top, .2126 * linear(px[i]) + .7152 * linear(px[i + 1]) + .0722 * linear(px[i + 2]));
      const dim = Math.min(1, (.07 / top) ** (1 / 2.3));
      for (let i = 0; i < px.length; i += 4) { px[i] *= dim; px[i + 1] *= dim; px[i + 2] *= dim; }
      pen.putImageData(image, 0, 0);
    }
    // Highlighted means under the pointer, else under the keyboard, else the clip selected last.
    function light() {
      const focused = list.querySelector('li:has(:focus-visible)')?.dataset.id;
      const li = [over, focused, picked()].map(cardOf).find(Boolean), from = picture(li), id = from ? li.dataset.id : '';
      list.classList.toggle('lit', !!id);
      for (const one of list.children) one.classList.toggle('isLit', !!id && one === li);
      if (id === lit) return;
      lit = id;
      films[front].classList.remove('on');
      if (!id) return;
      front = 1 - front;
      soften(films[front], from);
      films[front].classList.add('on');
    }
    // The light waits for a moving wall to stop.
    const settle = ms => { clearTimeout(wait); wait = setTimeout(() => performance.now() - moved < 140 ? settle(150) : light(), ms); };
    // A short wait, so crossing the wall doesn't flash through every clip.
    list.addEventListener('pointerover', event => {
      const id = event.pointerType === 'touch' ? '' : event.target.closest('li')?.dataset.id || '';
      if (id !== over) { over = id; settle(id ? 130 : 260); }
    });
    list.addEventListener('pointerleave', () => { over = ''; settle(260); });
    for (const kind of ['focusin', 'focusout']) list.addEventListener(kind, () => settle(80));
    // Clips fade out under the search row, so no band has to sit on top of the room.
    function cut() {
      const end = bar.getBoundingClientRect().bottom;
      dialog.classList.toggle('moved', dialog.scrollTop > 8);
      for (const under of [list, bar.nextElementSibling]) under.style.setProperty('--cut', Math.round(end - under.getBoundingClientRect().top) + 'px');
    }
    dialog.addEventListener('scroll', () => { moved = performance.now(); cut(); }, {passive:true});
    const sizes = new ResizeObserver(cut);
    sizes.observe(bar);
    sizes.observe(list);
    return {
      settle,
      // The clips were drawn again. Keep the light where it was, without a flicker.
      redrawn() { clearTimeout(wait); if (cardOf(lit) && !picture(cardOf(lit))) return; light(); },
      clear() { over = ''; clearTimeout(wait); light(); },
    };
  };

  /* ---------- Menus: a button and a list that drive a real select ---------- */
  const frame = (w, h) => `<rect x="${10 - w / 2}" y="${10 - h / 2}" width="${w}" height="${h}" rx="2"/>`;
  const ICONS = {
    '':'<rect x="3" y="3.5" width="6" height="8" rx="1.5"/><rect x="11" y="3.5" width="6" height="4.5" rx="1.5"/><rect x="3" y="14" width="6" height="2.8" rx="1.2"/><rect x="11" y="10.6" width="6" height="6.2" rx="1.5"/>',
    favorite:'<path d="M10 3l2.1 4.5 4.9.6-3.6 3.4.9 4.9L10 14l-4.3 2.4.9-4.9L3 8.1l4.9-.6Z"/>',
    video:'<rect x="2.5" y="4.5" width="15" height="11" rx="2.4"/><path d="M8.6 7.7v4.6l3.8-2.3Z" fill="currentColor"/>',
    gif:'<path d="M15.8 7.2A6.6 6.6 0 0 0 4 8.6M4.2 12.8A6.6 6.6 0 0 0 16 11.4M16 3.6v3.7h-3.7M4 16.4v-3.7h3.7"/>',
    sound:'<path d="M4 8.2v3.6M7 5.6v8.8M10 3.4v13.2M13 6.6v6.8M16 8.6v2.8"/>',
    picture:'<rect x="3" y="4" width="14" height="12" rx="2.4"/><path d="M4 14.4l3.8-4 2.8 2.8 1.9-1.8 3.6 3.4M12.7 7.6h.1"/>',
    portrait:frame(8, 14), landscape:frame(15, 8.6), square:frame(11.4, 11.4),
    short:'<circle cx="10" cy="10.6" r="6.4"/><path d="M10 7v3.8l2.4 1.5M8.2 2.4h3.6"/>',
    large:'<path d="M3.4 12.2l1.7-6.4a2 2 0 0 1 1.9-1.5h6a2 2 0 0 1 1.9 1.5l1.7 6.4v2.4a1.9 1.9 0 0 1-1.9 1.9H5.3a1.9 1.9 0 0 1-1.9-1.9ZM3.6 12h12.8M13.4 14.3h.1"/>',
    offline:'<path d="M8.6 5.4l1-1a3.4 3.4 0 0 1 4.9 4.9l-1 1M11.4 14.6l-1 1a3.4 3.4 0 0 1-4.9-4.9l1-1M3.4 3.4l13.2 13.2"/>',
    date:'<rect x="3" y="4.4" width="14" height="12.2" rx="2.4"/><path d="M3 8.4h14M6.8 2.8v3M13.2 2.8v3"/>',
    name:'<path d="M3 13.6l3-8 3 8M4 11.2h4M11.6 5.8h5l-5 7.8h5"/>',
    length:'<path d="M3.5 5.4h4M3.5 10h8M3.5 14.6h13"/>',
    size:'<path d="M3.5 5.4h13M3.5 10h8M3.5 14.6h4"/>',
  };
  // A clip whose file is gone has no picture, so it says so with the same mark as the menu.
  window.goneMark = () => drawing(ICONS.offline, 'goneMark');
  // `groups` is a list of [heading, values]. `count(value)` adds how many clips each choice would show.
  window.pickMenu = (select, groups, title, count) => {
    const button = make('button', 'pick'), box = make('div', 'pickList'), scroller = select.closest('dialog');
    const wordsFor = value => [...select.options].find(option => option.value === value).textContent;
    let choices = [], at = 0, typed = '', forget = 0;
    select.labels[0].hidden = select.hidden = true;
    select.after(button, box);
    button.type = 'button';
    button.id = select.id + 'Button';
    box.id = select.id + 'List';
    for (const [name, value] of Object.entries({role:'combobox', 'aria-haspopup':'listbox', 'aria-expanded':'false', 'aria-controls':box.id, 'aria-label':title})) button.setAttribute(name, value);
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', title);
    box.popover = 'manual';
    const isOpen = () => box.matches(':popover-open');
    function refresh() {
      button.replaceChildren(drawing(ICONS[select.value], 'pickIcon'), make('span', 'pickText', wordsFor(select.value)), drawing('<path d="M6 8.2l4 4 4-4"/>', 'pickIcon pickArrow'));
      button.toggleAttribute('data-set', !!count && select.value !== '');
    }
    function fill() {
      box.replaceChildren();
      choices = [];
      groups.forEach(([heading, values], n) => {
        const group = make('div', 'pickGroup'), usable = values.filter(value => ![...select.options].find(option => option.value === value).hidden);
        if (!usable.length) return;
        group.setAttribute('role', 'group');
        if (heading) {
          const head = make('div', 'pickHead', heading);
          head.id = box.id + n;
          group.setAttribute('aria-labelledby', head.id);
          group.append(head);
        }
        for (const value of usable) {
          const one = make('div', 'pickOne');
          one.id = box.id + '-' + (value || 'all');
          one.dataset.value = value;
          one.setAttribute('role', 'option');
          one.setAttribute('aria-selected', String(value === select.value));
          one.append(drawing(ICONS[value], 'pickIcon'), make('span', 'pickText', wordsFor(value)));
          if (count) {
            const total = count(value), tally = make('span', 'pickCount', String(total));
            tally.setAttribute('aria-label', total === 1 ? '1 clip' : total + ' clips');
            one.append(tally);
          }
          one.append(drawing('<path d="M4.6 10.6l3.6 3.6 7.2-8"/>', 'pickIcon pickTick'));
          one.onpointermove = () => { if (choices[at] !== one) go(choices.indexOf(one), false); };
          one.onclick = () => choose(one);
          one.style.setProperty('--n', choices.length);
          group.append(one);
          choices.push(one);
        }
        box.append(group);
      });
    }
    function go(to, scroll = true) {
      choices[at]?.classList.remove('at');
      at = Math.max(0, Math.min(choices.length - 1, to));
      choices[at].classList.add('at');
      button.setAttribute('aria-activedescendant', choices[at].id);
      if (scroll) choices[at].scrollIntoView({block:'nearest'});
    }
    function place() {
      if (!isOpen()) return;
      const edge = button.getBoundingClientRect(), width = box.offsetWidth;
      box.style.setProperty('--from', Math.round(edge.width) + 'px');
      box.style.left = Math.max(8, Math.min(edge.left, scroller.clientWidth - width - 8)) + 'px';
      // Below the button, or above it when there is clearly more room there.
      const under = innerHeight - edge.bottom - 14, above = edge.top - 14, up = under < 200 && above > under;
      box.style.maxHeight = Math.max(80, up ? above : under) + 'px';
      box.style.top = (up ? Math.max(8, edge.top - 6 - box.offsetHeight) : edge.bottom + 6) + 'px';
    }
    function show() {
      if (isOpen()) return;
      fill();
      button.setAttribute('aria-expanded', 'true');
      box.showPopover();
      place();
      go(choices.findIndex(one => one.dataset.value === select.value));
    }
    function hide() {
      if (!isOpen()) return;
      button.setAttribute('aria-expanded', 'false');
      button.removeAttribute('aria-activedescendant');
      box.hidePopover();
    }
    function choose(one) {
      hide();
      if (one.dataset.value !== select.value) {
        select.value = one.dataset.value;
        select.dispatchEvent(new Event('change', {bubbles:true}));
      }
      refresh();
      button.focus({preventScroll:true});
    }
    function find(key) {
      clearTimeout(forget);
      typed += key.toLowerCase();
      forget = setTimeout(() => { typed = ''; }, 600);
      const from = typed.length === 1 ? at + 1 : at;
      const hit = [...choices.keys()].map(i => (i + from) % choices.length).find(i => wordsFor(choices[i].dataset.value).toLowerCase().startsWith(typed));
      if (hit !== undefined) go(hit);
    }
    button.onclick = () => isOpen() ? hide() : show();
    button.onblur = hide;
    // Pressing a choice must not take focus from the button, which would close the list first.
    box.onpointerdown = event => event.preventDefault();
    button.onkeydown = event => {
      const key = event.key, plain = key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
      const step = {ArrowDown:at + 1, ArrowUp:at - 1, Home:0, End:choices.length - 1, PageDown:at + 5, PageUp:at - 5}[key];
      if (!isOpen()) {
        if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) show();
        else if (plain) { show(); find(key); }
        else return;
      } else if (step !== undefined) go(step);
      else if (key === 'Enter' || key === ' ') choose(choices[at]);
      else if (key === 'Escape') hide();
      else if (key === 'Tab') { choose(choices[at]); return; }
      else if (plain) find(key);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    scroller.addEventListener('scroll', place, {passive:true});
    addEventListener('resize', place);
    scroller.addEventListener('close', hide);
    refresh();
    return {refresh};
  };
})();
