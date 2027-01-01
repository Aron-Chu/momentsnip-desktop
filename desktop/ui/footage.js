'use strict';
// The foil behind the start, link and trim screens, and the Saved lately strip on the start screen.
// Its pictures come from the local library, stay in memory and are never written or sent.
(() => {
  const canvas = $('footage'), ctx = canvas.getContext('2d'), film = $('latelyFilm');
  const calm = matchMedia('(prefers-reduced-motion:reduce)');
  const recall = key => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
  const remember = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* It lasts until the window closes. */ } };
  const NEWEST = 5;
  const cache = new Map();   // library id → {row, canvas}
  let still = recall('footage-still'), secret = recall('footage-private');
  let shots = [], width = 0, height = 0, clock = 0, last = 0, frame = 0, visit = 0;

  const at = () => document.body.dataset.screen;
  const onFront = () => ['start', 'link', 'editor'].includes(at());
  // Fine engraved lines, as on a printed ticket, with a band of light that slides across them.
  let engraved = [], beam = null;
  function engrave(color, ratio) {
    const sheet = document.createElement('canvas'), pen = sheet.getContext('2d');
    sheet.width = canvas.width;
    sheet.height = canvas.height;
    pen.scale(ratio, ratio);
    pen.strokeStyle = color;
    pen.lineWidth = 1.1;
    pen.beginPath();
    for (let k = -24; k * 14 - 70 < height + width * .12; k++) {
      for (let x = 0; x <= width + 8; x += 8) {
        const y = k * 14 + 34 * Math.sin(x / 120 + k * .11) + 18 * Math.sin(x / 47 - k * .19) - x * .12 + 40;
        x ? pen.lineTo(x, y) : pen.moveTo(x, y);
      }
    }
    pen.stroke();
    return sheet;
  }
  function foil(ratio) {
    if (engraved[0]?.width !== canvas.width || engraved[0]?.height !== canvas.height) {
      engraved = [engrave('rgb(255 137 94 / .36)', ratio), engrave('rgb(255 214 194 / .95)', ratio)];
      beam = document.createElement('canvas');
      beam.width = canvas.width;
      beam.height = canvas.height;
    }
    const ground = ctx.createLinearGradient(0, 0, width * .4, height);
    ground.addColorStop(0, '#33262b');
    ground.addColorStop(1, '#181215');
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(engraved[0], 0, 0, width, height);
    const pen = beam.getContext('2d'), x = (.5 - .5 * Math.cos(clock * .42 + .9)) * (width + 160) - 80;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.globalCompositeOperation = 'copy';
    pen.drawImage(engraved[1], 0, 0);
    pen.globalCompositeOperation = 'destination-in';
    pen.scale(ratio, ratio);
    const light = pen.createLinearGradient(x - 230, 0, x + 230, 184);
    light.addColorStop(0, '#0000');
    light.addColorStop(.5, '#000d');
    light.addColorStop(1, '#0000');
    pen.fillStyle = light;
    pen.fillRect(0, 0, width, height);
    ctx.drawImage(beam, 0, 0, width, height);
  }
  const covered = () => !!document.querySelector('dialog[open]');

  function draw() {
    if (!width || !height) return;
    const ratio = canvas.width / width;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    foil(ratio);
    quieten();
  }
  // A calm ground behind the words, which start at the left of the 760 px column. The foil stays clear on both sides.
  // On the trim screen every word has a solid bar of its own.
  function quieten() {
    if (at() === 'editor') return;
    const left = Math.max(0, (width - 760) / 2), quiet = ctx.createLinearGradient(0, 0, width, 0);
    if (left) quiet.addColorStop(0, 'rgb(28 21 25 / 0)');
    quiet.addColorStop(left / width, 'rgb(28 21 25 / .92)');
    quiet.addColorStop(Math.min(1, (left + 420) / width), 'rgb(28 21 25 / .92)');
    if (left + 700 < width) quiet.addColorStop((left + 700) / width, 'rgb(28 21 25 / 0)');
    ctx.fillStyle = quiet;
    ctx.fillRect(0, 0, width, height);
  }
  // It runs only while someone can see it: this window, in front, on one of these screens.
  function tick(now) {
    frame = 0;
    if (!onFront() || covered() || document.hidden) return;
    const moving = !still && !calm.matches && document.hasFocus();
    if (now - last > 30) {
      if (moving) clock += Math.min(.06, (now - last) / 1000);
      last = now;
      draw();
    }
    if (moving) frame = requestAnimationFrame(tick);
  }
  function wake() {
    if (!frame) { last = 0; frame = requestAnimationFrame(tick); }
  }
  new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    wake();
  }).observe(canvas);

  // Ctrl+C on a saved clip copies its file, the way a folder in Windows does.
  const tip = (button, words) => { button.querySelector('.copyTip').textContent = words; };
  window.copyLately = repeat => {
    const button = film.querySelector('button:hover') || film.querySelector('button:focus-visible');
    if (!button || at() !== 'start' || covered() || busy) return false;
    if (repeat) return true;
    const {row} = shots[[...film.children].indexOf(button)];
    clearTimeout(button.tipTimer);
    button.classList.add('told');
    invoke('library_copy', {ids:[row.id]}).then(() => {
      tip(button, 'Copied');
      $('latelySaid').textContent = `Copied ${row.filename}.`;
    }, err => {
      tip(button, 'Not copied');
      $('latelySaid').textContent = String(err);
    }).finally(() => { button.tipTimer = setTimeout(() => { button.classList.remove('told'); tip(button, 'Ctrl C copies'); }, 1800); });
    return true;
  };
  function lately() {
    $('lately').hidden = !shots.length;
    film.replaceChildren(...shots.map(({row, canvas:picture}) => {
      const button = document.createElement('button'), copy = document.createElement('canvas'), time = document.createElement('span'), hint = document.createElement('span');
      button.type = 'button';
      button.setAttribute('aria-label', row.kind === 'picture' ? `View ${row.filename}` : `Play ${row.filename}, ${spoken(Math.round(row.durationMs / 1000) * 1000)}`);
      button.title = row.filename;
      copy.width = 320;
      copy.height = 180;
      copy.getContext('2d').drawImage(picture, 0, 0);
      time.textContent = rulerLabel(row.durationMs);
      hint.className = 'copyTip';
      hint.textContent = 'Ctrl C copies';
      hint.setAttribute('aria-hidden', 'true');
      button.setAttribute('aria-keyshortcuts', 'Control+C');
      button.append(copy, ...(row.kind === 'picture' ? [] : [time]), hint);
      button.onclick = () => { if (!busy) void playSaved(row.id, button); };
      return button;
    }));
  }
  function labels() {
    $('pauseScene').textContent = still ? 'Resume motion' : 'Pause motion';
    $('hideClips').textContent = secret ? 'Show my clips' : 'Hide my clips';
    document.documentElement.classList.toggle('still', still);
    canvas.style.visibility = onFront() ? '' : 'hidden';
    $('pauseScene').hidden = !onFront();
    $('hideClips').hidden = at() !== 'start' || !secret && !shots.length;
  }
  // The newest saves that still have a picture. One is decoded at a time, and an open library goes first.
  async function load() {
    const mine = ++visit;
    if (secret) { shots = []; lately(); labels(); wake(); return; }
    let rows;
    try { rows = await invoke('library_entries'); } catch { rows = null; }
    if (mine !== visit || secret) return;
    const wanted = (Array.isArray(rows) ? rows : []).filter(row => row.status === 'ready' && row.kind !== 'sound').slice(0, NEWEST + 4);
    for (const id of cache.keys()) if (!wanted.some(row => row.id === id)) cache.delete(id);
    for (const row of wanted) {
      if (mine !== visit || [...cache.keys()].filter(id => cache.get(id)).length >= NEWEST) break;
      if (cache.has(row.id) || covered()) continue;
      const picture = document.createElement('canvas');
      try {
        const data = await invoke('library_thumbnail', {id:row.id});
        await paintPoster(picture, row, data);
        cache.set(row.id, {row, canvas:picture});
      } catch { cache.set(row.id, null); }
      if (mine !== visit || secret) return;
      show(wanted);
    }
    if (mine === visit) show(wanted);
  }
  function show(rows) {
    const next = rows.map(row => cache.get(row.id)).filter(Boolean).slice(0, NEWEST);
    if (next.length !== shots.length || next.some((shot, i) => shot !== shots[i])) {
      shots = next;
      lately();
    }
    labels();
    wake();
  }

  $('pauseScene').onclick = () => { still = !still; remember('footage-still', still); labels(); wake(); };
  $('hideClips').onclick = () => { secret = !secret; remember('footage-private', secret); void load(); };
  new MutationObserver(() => { labels(); if (onFront()) { wake(); if (document.body.dataset.screen === 'start') void load(); } })
    .observe(document.body, {attributeFilter:['data-screen']});
  document.addEventListener('close', () => { wake(); if (at() === 'start' && !covered()) void load(); }, true);
  // A video finished in Tiltup reaches Saved lately without a restart.
  window.addEventListener('library-changed', () => { if (at() === 'start' && !covered()) void load(); });
  for (const kind of ['focus', 'blur']) window.addEventListener(kind, wake);
  document.addEventListener('visibilitychange', wake);
  calm.addEventListener('change', wake);
  labels();
  void load();
})();
