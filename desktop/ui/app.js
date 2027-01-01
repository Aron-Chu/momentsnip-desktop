'use strict';
const {invoke, Channel} = window.__TAURI__.core;
const $ = id => document.getElementById(id);
const TIME_ERROR = 'Type a time inside the video, with the start before the end.';
const ORDER_ERROR = 'The start must come before the end.';
const LINK_RANGE_ERROR = 'Choose a section from 1 to 60 seconds long. Use times like 1:35 or 95.5.';
const BUSY_NOTE = 'Tiltup already has a clip open. Close that Tiltup window, then choose Edit in Tiltup again.';
const READ_NOTE = 'Tiltup couldn’t read the saved clip. Your clip is saved.';
const OPEN_NOTE = 'Tiltup didn’t open. Your clip is saved. Try Edit in Tiltup again.';
const LINK_INVALID = /^(That link can.t be used|That page isn.t one video|Paste a full HTTPS link)/;
const LINK_TOO_BIG = /section is over 128/;

let source = null, start = 0, end = 0, playhead = 0, busy = false, cancelling = false;
let setup = null;      // last setup_status answer, or null when unknown
let saved = null;      // {name, bytes}
let waitingForEditor = null;
let badField = null;   // the Start or End field holding an invalid typed time
let lengthTimer = 0, linkOpener = null, linkFrom = 'start', unread = false, helpOpener = null, checking = false;

const picked = name => document.querySelector(`[name=${name}]:checked`).value;
const format = () => picked('format');            // video, gif, sound or picture
const compact = () => format() === 'video' && picked('mode') === 'compact';
const precise = () => format() === 'video' && picked('mode') !== 'copy';
const isGif = () => format() === 'gif';
// Once one part is saved, the next goes beside it without asking. A label ends in … when the Windows box will open.
let placed = '';  // the name of the last part
let placedKind = '';  // what it was: the first GIF after a video isn’t the next GIF
let pictureAt = 0;  // the frame the last picture was of
const saveLabel = () => placed ? (placedKind === format() ? 'Save next ' : 'Save ') + ({video:placedKind === 'video' ? 'part' : 'clip', gif:'GIF'}[format()] || format())
  : ({video:'Save clip…', gif:'Save GIF…', sound:'Save sound…', picture:'Save picture…'})[format()];
const clamp = (n, lo, hi) => Math.min(hi, Math.max(n, lo));
const pad = n => String(n).padStart(2,'0');
function stamp(ms) {
  const h = Math.floor(ms / 3600000);
  return (h ? h+':' : '') + pad(Math.floor(ms/60000)%60)+':'+pad(Math.floor(ms/1000)%60)+'.'+String(ms%1000).padStart(3,'0');
}
function parse(s) {
  const parts = s.trim().split(':');
  if (parts.length > 3 || !/^\d+(?:\.\d{1,3})?$/.test(parts.at(-1))
     || parts.slice(0,-1).some(p => !/^\d+$/.test(p))
     || parts.slice(1).some(p => Number(p) >= 60)) return NaN;
  return Math.round(parts.reduce((t,p) => t*60+Number(p),0)*1000);
}
// Parsing a timestamp never requests the URL. Only a lookup or a save sends a link to Rust.
function linkTime(text) {
  if (text.length > 2048 || /[\s\\]/.test(text)) return NaN;
  let url;
  try { url = new URL(text); } catch { return NaN; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return NaN;
  const host = url.hostname.replace(/^www\./,'');
  const youtube = (host === 'youtu.be' && /^\/[\w-]{11}$/.test(url.pathname)) ||
    (['youtube.com','m.youtube.com','music.youtube.com'].includes(host) && url.pathname === '/watch' &&
     url.searchParams.getAll('v').length === 1 && /^[\w-]{11}$/.test(url.searchParams.get('v')));
  const twitch = ['twitch.tv','m.twitch.tv'].includes(host) && /^\/videos\/\d+$/.test(url.pathname);
  if ((!youtube && !twitch) || url.searchParams.getAll('t').length !== 1) return NaN;
  const t = url.searchParams.get('t');
  if (/^\d+$/.test(t)) return Number(t)*1000;
  const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!parts || !t) return NaN;
  return (Number(parts[1]||0)*3600 + Number(parts[2]||0)*60 + Number(parts[3]||0))*1000;
}
// Spoken form for sliders and announcements: "1 minute 15.4 seconds".
function spoken(ms) {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = ms % 60000 / 1000;
  const parts = [];
  if (h) parts.push(h + (h === 1 ? ' hour' : ' hours'));
  if (m) parts.push(m + (m === 1 ? ' minute' : ' minutes'));
  if (s || !parts.length) parts.push(Number(s.toFixed(3)) + (s === 1 ? ' second' : ' seconds'));
  return parts.join(' ');
}
const seconds = ms => (ms / 1000) + (ms === 1000 ? ' second' : ' seconds');
function sizeText(bytes) {
  const mb = bytes / 1048576;
  if (mb >= 1000) return (mb / 1024).toFixed(1) + ' GB';
  return (mb < 0.1 ? 'under 0.1' : mb < 100 ? mb.toFixed(1) : String(Math.round(mb))) + ' MB';
}

/* ---------- Messages: one polite status, one alert per screen, inline field errors ---------- */
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
function fill(el, tone, text) {
  const span = document.createElement('span');
  span.textContent = text;
  el.replaceChildren(icon(tone), span);
}
function focusEl(el) {
  if (!el || !el.isConnected) return;
  el.classList.add('fv');
  el.addEventListener('blur', () => el.classList.remove('fv'), {once:true});
  el.focus();
}
// A pointer press on the timeline hides the times' keyboard ring until the next key press,
// as :focus-visible does when focus moves; here focus stays on the time, so do it by hand.
function pointerFocus() { $('rail').classList.add('pointer'); }
document.addEventListener('keydown', () => $('rail').classList.remove('pointer'), true);
function say(text, tone = null) {
  const status = $('status');
  if (status.textContent === text) status.textContent = '';
  status.textContent = text;
  status.title = text;
  const mark = $('statusIcon');
  mark.hidden = !tone;
  if (tone) {
    mark.setAttribute('class', 'icon ' + tone);
    mark.firstElementChild.setAttribute('href', '#i-' + tone);
  }
}
const regions = {start:'startAlert', editor:'editorAlert', link:'linkAlert'};
function showAlert(screen, text, {tone = 'danger', quiet = false} = {}) {
  const el = $(regions[screen]);
  el.className = 'alert notice ' + tone + (quiet ? ' sr' : '');
  fill(el, tone, text);
  if (!quiet) el.scrollIntoView({block:'nearest'});
}
function clearAlert(screen) {
  const el = $(regions[screen]);
  if (!el.firstChild) return;
  el.replaceChildren();
  el.className = 'alert';
  if (el.nextElementSibling === $('linkNext')) { offerNext(''); refuse(false); }
}
const fieldInfo = {start:['rangeError','timeHelp'], end:['rangeError','timeHelp'], url:['urlError','linkSupport'], from:['linkRangeError'], to:['linkRangeError']};
function markField(input, text) {
  const [error, help] = fieldInfo[input.id];
  fill($(error), 'danger', text);
  $(error).hidden = false;
  $(error).scrollIntoView({block:'nearest'});  // never left under the compact action bar
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', [error, help].filter(Boolean).join(' '));
}
function unmarkField(input) {
  const [, help] = fieldInfo[input.id];
  input.removeAttribute('aria-invalid');
  if (help) input.setAttribute('aria-describedby', help);
  else input.removeAttribute('aria-describedby');
}
function clearFieldError(errorId, ...inputs) {
  $(errorId).hidden = true;
  $(errorId).replaceChildren();
  for (const input of inputs) unmarkField(input);
}

// A failed link comes back with what can help. Everything else is one sentence.
const why = err => typeof err?.message === 'string' ? err.message : String(err);

/* ---------- Screens and setup ---------- */
function screenNow() {
  return !$('online').hidden ? 'link' : !$('editor').hidden ? 'editor' : 'start';
}
function showScreen(name) {
  cancelRetry();
  document.body.dataset.screen = name;
  $('welcome').hidden = name !== 'start';
  $('online').hidden = name !== 'link';
  $('editor').hidden = name !== 'editor';
  $('linkMode').hidden = $('open').hidden = name !== 'editor';
  $('home').hidden = name === 'start';
  $('resume').hidden = !source;
  $('resumeName').textContent = source?.name || '';
  if (name === 'editor') { drawRuler(); redrawFilm(); }
  else if (source) { closePlay(); void invoke('rest_source').catch(() => {}); }
}
// probe also runs yt-dlp --version, which can take a few seconds. Never at startup.
async function checkSetup(probe = false) {
  try {
    const answer = await (probe ? invoke('setup_status', {probe: true}) : invoke('setup_status'));
    setup = answer && typeof answer === 'object' ? answer : null;
    if (typeof setup?.version === 'string') $('version').textContent = setup.version;
  } catch { setup = null; }
  return setup;
}
const ffmpegMissing = () => setup?.ffmpeg === false;
// Rust's own words for an FFmpeg that is here but can’t be used, such as an old one.
const badFfmpeg = () => typeof setup?.ffmpeg_found === 'string' && setup.ffmpeg_found !== 'Not found' ? setup.ffmpeg_found : '';
const linkToolsMissing = () => !!setup && setup.ffmpeg !== false &&
  (setup.link_helper === false || (typeof setup.node === 'string' && setup.node !== 'ok'));
// One block of tool rows and one Set up button, shown on whichever card needs it.
function renderTools(card) {
  if ($('tools').parentElement !== card) card.append($('tools'));
  toolRow('ffmpegRow', 'ffmpegState', setup.ffmpeg !== false, setup.ffmpeg !== false ? 'Ready' : badFfmpeg() || 'Not found');
  const ytdlp = setup.link_helper !== false ? 'ok' : setup.ytdlp;
  toolRow('ytdlpRow', 'ytdlpState', ytdlp === 'ok', ytdlp === 'ok' ? 'Ready' : ytdlp === 'old'
    ? (typeof setup.ytdlp_version === 'string' ? `Version ${setup.ytdlp_version} found. Needs 2026.12.12 or later.` : 'Needs 2026.12.12 or later.')
    : ytdlp === 'silent' ? 'Didn’t report a version' : 'Not found');
  const node = setup.node;
  toolRow('nodeRow', 'nodeState', node === 'ok', node === 'ok' ? 'Ready' : node === 'old'
    ? (Number.isInteger(setup.node_major) ? `Version ${setup.node_major} found. Needs 22 or later.` : 'Couldn’t check the version. Needs 22 or later.')
    : 'Not found');
  // The start screen gets FFmpeg alone. The link screen gets what links need too.
  const alone = card.id === 'setup';
  for (const id of ['ytdlpRow', 'nodeRow', 'handYtdlp', 'handNode', 'revealTools']) $(id).hidden = alone;
  const bytes = (Array.isArray(setup.wanted) ? setup.wanted : []).reduce((sum, [id, n]) => alone && id !== 'ffmpeg' ? sum : sum + n, 0);
  const size = bytes ? 'about ' + sizeText(bytes) : 'what’s missing';
  $('toolsFine').textContent = alone
    ? `Downloads ${size} from FFmpeg’s Windows page on GitHub, which sees your IP address. Momentsnip checks the file before using it.`
    : `Downloads ${size} from the tools’ own pages on GitHub and nodejs.org, which see your IP address. Momentsnip checks every file before using it.`;
}
function renderStart() {
  const missing = ffmpegMissing();
  $('setup').hidden = !missing;
  $('startForm').hidden = $('browse').hidden = $('startFine').hidden = missing;
  if (missing) renderTools($('setup'));
}
function toolRow(row, state, ok, text) {
  $(row).className = ok ? 'ok' : 'warn';
  $(row).querySelector('use').setAttribute('href', ok ? '#i-ok' : '#i-warn');
  $(state).textContent = text;
}
function renderLinkSetup() {
  const missing = linkToolsMissing();
  const save = $('linkSave');
  $('linkSetup').hidden = !missing;
  if (missing) {
    renderTools($('linkSetup'));
    save.setAttribute('aria-describedby', 'linkPrivacy linkSetupTitle');
    save.setAttribute('aria-disabled', 'true');
  } else {
    save.setAttribute('aria-describedby', 'linkPrivacy');
    if (!busy) save.removeAttribute('aria-disabled');
  }
}
const FFMPEG_READY = 'FFmpeg is ready. Open a video to trim it. Links need two more tools.';
async function getTools() {
  if (busy) return;
  const card = $('tools').parentElement, stop = $('stopTools');
  // Everything else on the screen waits. The rows and Cancel stay in reach.
  const still = [$('hactions'), $('launchEditor'), ...$('linkForm').children].filter(el => el !== card);
  busy = true;
  cancelling = false;
  $('toolsError').hidden = true;
  stop.hidden = $('toolsStep').hidden = false;
  stop.textContent = 'Cancel';
  stop.removeAttribute('aria-disabled');
  $('toolsStep').textContent = 'Starting…';
  $('toolsMeter').value = 0;
  $('toolsMeter').hidden = false;
  focusEl(stop);
  $('getTools').hidden = true;
  $('tools').querySelector('details').hidden = true;
  for (const el of still) el.inert = true;
  let last = '', getting = '', error = null;
  const updates = new Channel();
  updates.onmessage = ({tool, phase, done, total}) => {
    if (cancelling) return;
    const what = phase === 'downloading' ? `Downloading ${tool}…` : `Checking ${tool}…`;
    $('toolsStep').textContent = `${what} ${sizeText(done)} of ${sizeText(total)}`;
    $('toolsMeter').value = total ? done / total : 0;
    if (what !== last) { last = what; say(what); }
    if (getting && getting !== tool) {
      const row = {FFmpeg: 'ffmpeg', 'yt-dlp': 'ytdlp', 'Node.js': 'node'}[getting];
      toolRow(row + 'Row', row + 'State', true, 'Downloaded');
    }
    getting = tool;
  };
  try { await invoke('set_up_tools', {links:card.id !== 'setup', updates}); }
  catch (err) { error = String(err); }
  updates.onmessage = () => {};
  await checkSetup();
  busy = false;
  for (const el of still) el.inert = false;
  $('getTools').hidden = $('tools').querySelector('details').hidden = false;
  $('toolsStep').hidden = $('toolsMeter').hidden = true;
  renderStart();
  if (screenNow() === 'link') renderLinkSetup();
  if (error === null && card.hidden) {
    say(linkToolsMissing() ? FFMPEG_READY : 'Everything is set up.', 'ok');
    focusEl(card.id !== 'setup' ? $('url') : linkToolsMissing() ? $('browse') : $('startUrl'));
  } else {
    if (error && error !== 'Cancelled') { fill($('toolsError'), 'danger', error); $('toolsError').hidden = false; }
    say(error === 'Cancelled' ? 'Setup cancelled. Tools that were ready are kept.' : '');
    focusEl(card.hidden ? $('startUrl') : $('getTools'));
  }
  stop.hidden = true;
}
$('getTools').onclick = getTools;

/* The program that reads links. It changes only when the person asks. */
async function showDownloader() {
  let now = null;
  try { now = await invoke('downloader'); } catch { /* the block stays out of the way */ }
  const known = !!now && (typeof now.version === 'string' || now.kept);
  $('downloader').hidden = !known;
  if (!known) return;
  $('dlState').textContent = now.version ? `Links are read by yt-dlp ${now.version}.` : 'yt-dlp didn’t start.';
  $('dlBack').hidden = !now.kept && now.tested;
  $('dlBack').textContent = now.kept ? 'Go back to the earlier one' : 'Use the tested version';
}
let swapping = false;
async function changeDownloader(back) {
  if (busy) return;
  const block = $('downloader'), stop = $('dlStop'), inHelp = $('helpSheet').contains(block);
  const still = inHelp ? [] : [$('hactions'), ...$('linkForm').children].filter(el => !el.contains(block));
  busy = swapping = true;
  cancelling = false;
  stop.hidden = $('dlStep').hidden = false;
  stop.textContent = 'Cancel';
  stop.removeAttribute('aria-disabled');
  $('dlStep').textContent = back ? 'Putting it back…' : 'Asking GitHub for the newest version…';
  $('dlResult').className = '';
  $('dlResult').replaceChildren();
  focusEl(stop);
  $('dlCheck').hidden = $('dlBack').hidden = $('nextFile').hidden = true;
  for (const el of still) el.inert = true;
  const updates = new Channel();
  updates.onmessage = ({phase, done, total}) => {
    if (cancelling) return;
    $('dlStep').textContent = phase === 'checking' ? 'Checking it against the published fingerprint…'
      : !done ? 'Starting the download…' : `Downloading… ${sizeText(done)}${total > done ? ' of ' + sizeText(total) : ''}`;
    $('dlMeter').hidden = !(phase === 'downloading' && total > 0);
    if (total) $('dlMeter').value = done / total;
  };
  let answer = null, error = null;
  try { answer = await invoke('change_downloader', {back, updates}); }
  catch (err) { error = why(err); }
  updates.onmessage = () => {};
  busy = swapping = false;
  for (const el of still) el.inert = false;
  stop.hidden = $('dlStep').hidden = $('dlMeter').hidden = true;
  $('dlCheck').hidden = false;
  fitNext();
  await showDownloader();
  if (error === 'Cancelled') fill($('dlResult'), 'warn', 'Cancelled. The yt-dlp you had is unchanged.');
  else if (error) fill($('dlResult'), 'danger', error);
  else if (!answer.changed) fill($('dlResult'), 'ok', `You already have the newest official version, ${answer.version}. The site may have changed since. Try again another day, or open a saved copy.`);
  else fill($('dlResult'), 'ok', back ? `Now using yt-dlp ${answer.version} again.` : `Now using yt-dlp ${answer.version}. The earlier one is kept.`);
  $('dlResult').className = 'notice ' + (error && error !== 'Cancelled' ? 'danger' : error ? 'warn' : 'ok');
  if (inHelp || !answer?.changed) { if (block.checkVisibility()) focusEl($('dlCheck')); return; }
  // The link that failed gets another try with the new one.
  say(`Now using yt-dlp ${answer.version}.`, 'ok');
  focusEl($('linkSave'));
  if (want() !== 'part') { foundFor = ''; void look(); }
}
$('dlCheck').onclick = () => void changeDownloader(false);
$('dlBack').onclick = () => void changeDownloader(true);
function stopSwap() {
  if (!swapping || cancelling) return;
  cancelling = true;
  $('dlStop').setAttribute('aria-disabled', 'true');
  $('dlStop').textContent = 'Cancelling…';
  void invoke('cancel').catch(() => {});
}
$('dlStop').onclick = stopSwap;
// `next` comes from Rust: "copy", "refresh" or nothing. It sits under the reason.
let nextHelp = '';
function offerNext(next, reason) {
  nextHelp = next;
  fitNext();
  if (!next) return;
  reason.after($('linkNext'));
  if (next === 'refresh') {
    $('dlResult').className = '';
    $('dlResult').replaceChildren();
    $('linkNext').append($('downloader'));
    void showDownloader();
  } else $('downloader').hidden = true;
}
// A section already has its own button for a saved copy, which keeps the times.
function fitNext() {
  const part = want() === 'part';
  $('nextFile').hidden = part;
  $('linkNext').hidden = !nextHelp || part && nextHelp === 'copy';
}
$('nextFile').onclick = () => { if (!busy) void choose(null, $('nextFile')); };
$('stopTools').onclick = async () => {
  const stop = $('stopTools');
  if (!busy || stop.getAttribute('aria-disabled') === 'true') return;
  cancelling = true;
  stop.setAttribute('aria-disabled', 'true');
  stop.textContent = 'Cancelling…';
  try { await invoke('cancel'); } catch { /* setup reports its own outcome */ }
};
// The cut stays open behind the setup card. Resume trim brings it back.
function showFfmpegSetup() {
  showScreen('start');
  renderStart();
  showAlert('start', badFfmpeg() ? 'FFmpeg needs replacing. Choose Set up.' : 'FFmpeg isn’t set up yet.');
  focusEl($('setupTitle'));
}
// After an error, check again: a missing tool gets its setup card instead of the alert.
async function recheckAfterError() {
  await checkSetup();
  if (ffmpegMissing()) { showFfmpegSetup(); return true; }
  if (screenNow() === 'link') renderLinkSetup();
  return false;
}

/* ---------- Preview: no veil, one request in flight, newest position next ---------- */
let token = 0, inflight = false, wanted = null, staleTimer = 0;
function setNote(text, tone) {
  const note = $('frameNote');
  note.className = 'chip' + (tone ? ' ' + tone : '');
  if (!text) note.replaceChildren();
  else if (tone) fill(note, tone, text);
  else note.textContent = text;
}
function caughtUp() {
  clearTimeout(staleTimer);
  staleTimer = 0;
  $('frame').removeAttribute('aria-busy');
}
function requestFrame() {
  wanted = playhead;
  $('frame').setAttribute('aria-busy', 'true');
  if (!staleTimer) staleTimer = setTimeout(() => {
    staleTimer = 0;
    if (inflight || wanted !== null) setNote('Loading frame');
  }, 300);
  if (!inflight) fetchFrame();
}
async function fetchFrame() {
  if (!source || wanted === null) return;
  const mine = token, at = Math.min(wanted, Math.max(0, source.duration - 80));
  wanted = null;
  inflight = true;
  try {
    const data = new Uint8Array(await invoke('preview', {at}));
    // A seek may have jumped several hours during this decode. Don't paint
    // the old frame at the new time, or show its error instead of the new one.
    if (mine !== token || wanted !== null) return;
    paintRgb(scratch, data);
    showFrame();
    $('frame').setAttribute('aria-label', 'Frame at ' + spoken(at));
    offerTile(at, scratch);
    caughtUp();
    setNote('');
  } catch {
    if (mine !== token || wanted !== null) return;
    caughtUp();
    setNote('Couldn’t show this frame.', 'danger');
    if (!checking) {
      checking = true;
      recheckAfterError().finally(() => { checking = false; });
    }
  } finally {
    inflight = false;
    if (wanted !== null && source) fetchFrame();
    else pumpFilm();
  }
}
// The engine sends every frame inside this box. Keep only the picture.
const WIDE = 1280, TALL = 720;
function inBox() {
  const r = source.width > 0 && source.height > 0 ? source.width / source.height : WIDE / TALL;
  const w = Math.max(1, Math.round(r >= WIDE / TALL ? WIDE : TALL * r)), h = Math.max(1, Math.round(r >= WIDE / TALL ? WIDE / r : TALL));
  return [(WIDE - w) / 2, (TALL - h) / 2, w, h];
}
function showFrame() {
  const [x, y, w, h] = inBox();
  $('frame').getContext('2d').drawImage(scratch, x, y, w, h, 0, 0, w, h);
  if (ticketOpen()) paintKinds();
}
function paintRgb(canvas, data) {
  if (data.length !== WIDE*TALL*3) throw Error('Unexpected preview size.');
  const ctx = canvas.getContext('2d');
  const frame = ctx.createImageData(WIDE,TALL);
  for (let i=0,j=0; i<data.length; i+=3,j+=4) {
    frame.data[j]=data[i]; frame.data[j+1]=data[i+1]; frame.data[j+2]=data[i+2]; frame.data[j+3]=255;
  }
  ctx.putImageData(frame,0,0);
}

/* ---------- Filmstrip: one real frame per cell, from the same decoder as the preview ----------
   A cell decodes only while no frame you asked for is waiting, one at a time, so the strip never
   slows the preview down. Frames you look at fill their cell too. Nothing is kept after closing. */
const MAX_TILES = 48, scratch = document.createElement('canvas');
scratch.width = WIDE;
scratch.height = TALL;
let tiles = new Map(), used = new Set(), missed = new Set(), filmQueue = [];
function filmColumns(width) {
  const most = source && Math.min(source.width, source.height) >= 2160 ? 5 : 10;
  return Math.min(most, Math.max(3, Math.round(width / 88)));
}
function filmCells() {
  const n = filmColumns($('film').clientWidth);
  return Array.from({length: n}, (_, i) => {
    const lo = origin + i * span / n, hi = lo + span / n;
    return {i, n, lo, hi, mid: Math.round((lo + hi) / 2)};
  });
}
function tileIn(lo, hi, mid) {
  let best = null, distance = Infinity;
  for (const [at, tile] of tiles) {
    if (at >= lo && at < hi && Math.abs(at - mid) < distance) { best = tile; distance = Math.abs(at - mid); }
  }
  return best;
}
function keepTile(at, image) {
  const [x, y, cw, ch] = inBox();
  const k = Math.min(240 / cw, 240 / ch, 1), tile = document.createElement('canvas');
  tile.width = Math.max(1, Math.round(cw * k));
  tile.height = Math.max(1, Math.round(ch * k));
  tile.getContext('2d').drawImage(image, x, y, cw, ch, 0, 0, tile.width, tile.height);
  tiles.set(at, tile);
  if (tiles.size > MAX_TILES) {
    const spare = [...tiles.keys()].find(key => !used.has(key));
    if (spare !== undefined) tiles.delete(spare);
  }
  redrawFilm();
}
function offerTile(at, image) {
  if (!source || at < origin || at >= origin + span) return;
  const cell = filmCells().find(c => at >= c.lo && at < c.hi);
  if (cell && !tileIn(cell.lo, cell.hi, cell.mid)) keepTile(at, image);
}
async function pumpFilm() {
  while (filmQueue.length && tileIn(filmQueue[0].lo, filmQueue[0].hi, filmQueue[0].mid)) filmQueue.shift();
  if (inflight || wanted !== null || !source || !filmQueue.length || $('editor').hidden) return;
  const job = filmQueue.shift(), mine = token;
  inflight = true;
  try {
    const data = new Uint8Array(await invoke('preview', {at: job.at}));
    if (mine === token) {
      paintRgb(scratch, data);
      keepTile(job.at, scratch);
    }
  } catch {
    // A cell that can't decode keeps its time label. The preview reports its own errors.
    if (mine === token) missed.add(job.mid);
  } finally {
    inflight = false;
    if (wanted !== null && source) fetchFrame();
    else pumpFilm();
  }
}
function resetFilm() {
  tiles = new Map();
  used = new Set();
  missed = new Set();
  filmQueue = [];
}
function cover(ctx, image, x, y, w, h) {
  const k = Math.max(w / image.width, h / image.height), sw = w / k, sh = h / k;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}
function drawFilm() {
  const canvas = $('film');
  if (!source || $('editor').hidden) return;
  const w = canvas.clientWidth, h = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
  if (!w || !h) return;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const forced = matchMedia('(forced-colors: active)').matches;
  ctx.fillStyle = forced ? systemColor('Canvas') : css('--ms-raised');
  ctx.fillRect(0, 0, w, h);
  ctx.font = '500 11px ' + css('--ui');
  ctx.textAlign = 'center';
  used = new Set();
  filmQueue = [];
  const cells = filmCells(), cw = w / cells.length;
  // Fill the far end first, so the span reads at once (as in the extension).
  for (const c of [cells.at(-1), ...cells.slice(0, -1)]) {
    const x = c.i * cw, tile = forced ? null : tileIn(c.lo, c.hi, c.mid);
    if (tile) {
      for (const [at, t] of tiles) if (t === tile) used.add(at);
      cover(ctx, tile, x, 0, cw - 1, h);
      continue;
    }
    ctx.fillStyle = forced ? systemColor('Canvas') : 'rgb(255 255 255 / .12)';
    ctx.fillRect(x, 0, cw - 1, h);
    ctx.fillStyle = forced ? systemColor('CanvasText') : css('--ms-text');
    ctx.fillText(rulerLabel(c.lo), x + cw / 2, h / 2 + 4, cw - 4);
    if (!forced && !missed.has(c.mid)) filmQueue.push({...c, at: Math.min(c.mid, Math.max(0, source.duration - 80))});
  }
  pumpFilm();
}
let filmFrame = 0;
const redrawFilm = () => { cancelAnimationFrame(filmFrame); filmFrame = requestAnimationFrame(drawFilm); };

/* ---------- Timeline ---------- */
const LONG = 600000, MOMENT = 30000;
let origin = 0, span = 0;
const pct = ms => (clamp((ms - origin) / span, 0, 1) * 100) + '%';
function setView(detail) {
  span = detail ? Math.min(source.duration, Math.max(3000, (end-start)*3)) : source.duration;
  origin = clamp(Math.round((start+end-span)/2), 0, source.duration-span);
  $('scrub').min = origin;
  $('scrub').max = origin+span;
  $('zoomRange').textContent = span < source.duration ? 'Full view' : 'Zoom to clip';
  $('rangeTitle').textContent = span < source.duration ? 'Detail' : 'Clip range';
  redrawRuler();
  redrawFilm();
}
function positionNeedle() {
  $('scrub').value = playhead;
  $('scrub').setAttribute('aria-valuetext', spoken(playhead));
  $('needle').style.left = pct(playhead);
  playWords();
  // Another frame is another picture.
  if (format() === 'picture' && playhead !== pictureAt && $('save').classList.contains('again')) { pictureAt = playhead; invalidate(); }
}
function seek(ms) {
  endPlay();
  if (!badField && !$('rangeError').hidden) clearRangeNotice();
  playhead = clamp(Math.round(ms), 0, source.duration);
  if (playhead < origin || playhead > origin + span) { setView(false); render(); }
  positionNeedle();
  showTime();
  requestFrame();
}
// Times on the strip and lengths read the way people say them: "7.8 s", then "1:35.5".
function lengthText(ms) {
  if (ms < 60000) return Number((ms / 1000).toFixed(3)) + ' s';
  const [clock, part] = stamp(ms).replace(/^0(?=\d:)/, '').split('.');
  return part === '000' ? clock : clock + '.' + part.replace(/0+$/, '');
}
function showTime() {
  $('time').textContent = (playhead > source.duration - 80 ? 'Near end · ' : '') + stamp(playhead);
  if (format() === 'picture') { $('length').textContent = stamp(playhead); placeLength(); }
}
function setSlider(el, now, min, max) {
  el.setAttribute('aria-valuenow', now);
  el.setAttribute('aria-valuemin', min);
  el.setAttribute('aria-valuemax', max);
  el.setAttribute('aria-valuetext', spoken(now));
}
// The start and end times are the handles, as in the extension: lime tags on the clip's two corners.
// The edge under each one can be pulled too. At a tight range the edges part to 16 px, and near the
// ends of the strip a tag moves in, so both stay whole and in reach.
let tagSpots = [0, 0, 0, 0];   // left edge and width of each time, along the strip
function placeHandles() {
  const a = clamp((start - origin) / span, 0, 1), b = clamp((end - origin) / span, 0, 1);
  const push = Math.max(0, (16 - (b - a) * ($('rail').clientWidth || 1)) / 2);
  $('left').style.left = `calc(${a * 100}% - ${push}px)`;
  $('right').style.left = `calc(${b * 100}% + ${push}px)`;
  const from = $('left').firstElementChild, to = $('right').firstElementChild;
  from.textContent = hoverLabel(start);
  to.textContent = hoverLabel(end);
  const w = $('rail').clientWidth, half = $('left').clientWidth / 2, one = from.offsetWidth, two = to.offsetWidth;
  const x = clamp(a * w - one, 0, w - two - TAG_GAP - one), y = clamp(b * w, x + one + TAG_GAP, w - two);
  from.style.left = x - a * w + push + half + 'px';
  to.style.left = y - b * w - push + half + 'px';
  tagSpots = [x, one, y, two];
  // The box for typing a time opens on the time itself.
  const wide = $('start').offsetWidth;
  $('start').style.left = clamp(x + one - wide, 0, w - wide) + 'px';
  $('end').style.left = clamp(y, 0, w - wide) + 'px';
  $('selection').style.left = a * 100 + '%';
  $('selection').style.width = (b - a) * 100 + '%';
  placeLength();
}
// The clip's length sits between its two times, or beside them when they are too close together.
// For a picture it is the moment being saved, under the playhead.
function placeLength() {
  const label = $('lengthSpot'), w = $('rail').clientWidth, own = label.offsetWidth, [x, one, y, two] = tagSpots, gap = 10;
  label.style.left = (format() === 'picture' ? clamp((playhead - origin) / span * w - own / 2, 0, w - own)
    : y - x - one >= own + gap * 2 ? (x + one + y - own) / 2
    : w - y - two >= own + gap ? y + two + gap
    : Math.max(0, x - own - gap)) + 'px';
}
let hoverAt = null;
function setHover(at) {
  if (hoverAt === at) return;
  hoverAt = at;
  $('rail').classList.toggle('hovering', at !== null);
  if (at !== null) $('hoverline').style.left = pct(at);
  redrawRuler();
}
// Closing the window asks first while a cut isn’t saved. The program has to know before that.
let toldCut = false;
function tellCut() {
  if (cutUnsaved() === toldCut) return;
  toldCut = !toldCut;
  void invoke('unsaved_cut', {held:toldCut})?.catch?.(() => {});
}
function render() {
  tellCut();
  $('start').value = stamp(start);
  $('end').value = stamp(end);
  $('length').textContent = format() === 'picture' ? stamp(playhead) : lengthText(end - start);
  placeHandles();
  const whole = start === 0 && end === source.duration;
  if (whole && document.activeElement === $('reset')) focusEl($('left'));
  $('reset').hidden = whole;
  $('zoomRange').hidden = source.duration < LONG || (span === source.duration && (end-start)*3 >= source.duration);
  if (!$('findMoment').hidden) {
    $('overview').max = source.duration - (end-start);
    $('overview').disabled = end-start === source.duration;
    $('overview').value = start;
    $('overview').setAttribute('aria-valuetext', spoken(start));
    if (document.activeElement !== $('jump')) $('jump').value = stamp(start);
  }
  setSlider($('left'), start, 0, Math.max(0, end - 100));
  setSlider($('right'), end, Math.min(start + 100, source.duration), source.duration);
}
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function systemColor(name) {
  const probe = document.createElement('span');
  probe.style.cssText = `display:none;forced-color-adjust:none;color:${name}`;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}
function rulerLabel(ms) {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
// Time labels under the strip, centred on their times, as in the extension. While the pointer is over
// the strip, its time sits in a chip in this row and the labels under it step aside.
function hoverLabel(ms) {
  const t = Math.floor(ms / 100), s = Math.floor(t / 10), h = Math.floor(s / 3600);
  const clock = h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
  return `${clock}.${t % 10}`;
}
function drawRuler() {
  const canvas = $('ruler');
  if (!source || $('editor').hidden) return;
  const w = canvas.clientWidth, h = 24, ratio = window.devicePixelRatio || 1;
  if (!w) return;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const forced = matchMedia('(forced-colors: active)').matches;
  const scale = w / span, y = 17;
  const labelWidth = origin+span >= 3600000 ? 84 : 64;
  let major = [1,2,5,10,15,30,60,120,300,600,900,1800,3600].map(s => s * 1000).find(s => s * scale >= labelWidth);
  if (!major) for (major = 7200000; major * scale < labelWidth;) major *= 2;
  ctx.font = '500 12px ' + css('--ui');
  ctx.textBaseline = 'alphabetic';
  let hx0 = Infinity, hx1 = -Infinity;
  if (hoverAt !== null) {
    const text = hoverLabel(hoverAt), tw = ctx.measureText(text).width + 12;
    hx0 = Math.min(w - tw, Math.max(0, (hoverAt - origin) * scale - tw / 2));
    hx1 = hx0 + tw;
    ctx.fillStyle = forced ? systemColor('Canvas') : css('--ms-raised');
    ctx.beginPath();
    ctx.roundRect(hx0, y - 14, tw, 19, 6);
    ctx.fill();
    if (forced) {
      ctx.strokeStyle = systemColor('CanvasText');
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = forced ? systemColor('CanvasText') : css('--ms-text');
    ctx.fillText(text, hx0 + 6, y);
  }
  ctx.fillStyle = forced ? systemColor('CanvasText') : css('--ms-text-3');
  let lastEnd = -Infinity;
  for (let i = Math.ceil(origin/major); i * major <= origin+span; i++) {
    const text = rulerLabel(i * major), tw = ctx.measureText(text).width;
    const x = Math.min(w - tw - 2, Math.max(2, (i * major - origin) * scale - tw / 2));
    if (x < lastEnd + 8 || (x + tw > hx0 - 4 && x < hx1 + 4)) continue;
    ctx.fillText(text, x, y);
    lastEnd = x + tw;
  }
}
let rulerFrame = 0;
const redrawRuler = () => { cancelAnimationFrame(rulerFrame); rulerFrame = requestAnimationFrame(drawRuler); };
new ResizeObserver(redrawRuler).observe($('ruler'));
new ResizeObserver(() => { redrawFilm(); if (source) placeHandles(); }).observe($('rail'));
matchMedia('(forced-colors: active)').addEventListener('change', () => { redrawRuler(); redrawFilm(); });

/* ---------- Range changes ---------- */
function setAgain(screen, on) {
  const save = $(screen === 'editor' ? 'save' : 'linkSave');
  if (!on && save.dataset.refused) return;
  save.classList.toggle('again', on);
  save.textContent = screen === 'link' ? linkLabel(on) : on ? 'Save again…' : saveLabel();
  if (screen === 'editor') {
    $('saveAs').hidden = on || !placed;
    save.title = on || !placed ? '' : `Goes beside ${placed}, with the next number`;
  }
}
function hideSaved(screen) {
  if (waitingForEditor?.screen === screen) cancelRetry();
  const card = $(screen === 'editor' ? 'result' : 'linkDone');
  if (card.hidden) return;
  if (card.contains(document.activeElement)) focusEl($(screen === 'editor' ? 'save' : 'linkSave'));
  card.hidden = true;
  if (screen === 'editor' && $('drop').classList.contains('done')) closeTicket();
}
function invalidate() {
  dropGif();
  if (!$('result').hidden && $('status').textContent.startsWith('Saved ')) say('');  // it was about the cut before this change
  hideSaved('editor');
  setAgain('editor', false);
  clearAlert('editor');
}
/* Undo for the cut. One drag, one typed time or one run of arrow keys is one step back. */
const CUT_STEPS = 100, KEY_RUN = 800;
let past = [], ahead = [];
let cut = {start:0, end:0};       // the cut as it stands, to tell a change from a redraw
let kept = {start:0, end:0};      // the cut this video opened with, or the one last saved
let gesture = null, drags = 0;    // what is changing the cut, when many small changes are one
const sameCut = (a, b) => a.start === b.start && a.end === b.end;
// The whole video is no clip: opening it again brings it back.
const cutUnsaved = () => !!source && !sameCut(cut, kept) && !sameCut(cut, {start:0, end:source.duration});
function rememberCut() {
  const now = {start, end};
  if (sameCut(cut, now)) return;
  const at = performance.now(), joined = gesture && rememberCut.by === gesture &&
    (gesture.startsWith('drag') || at - rememberCut.at < KEY_RUN);
  if (!joined) {
    past.push({...cut, playhead});
    if (past.length > CUT_STEPS) past.shift();
  }
  rememberCut.by = gesture;
  rememberCut.at = at;
  ahead = [];
  cut = now;
  $('undoCut').hidden = false;
}
function startDrag() { gesture = 'drag' + ++drags; }
function endDrag() {
  if (!gesture?.startsWith('drag')) return;
  // A drag that came back to where it began changed nothing.
  if (rememberCut.by === gesture && past.length && sameCut(past.at(-1), cut)) { past.pop(); renderUndo(); }
  gesture = null;
}
// Many arrow presses in a row are one change.
function byKeys(name, change) {
  gesture = name;
  try { change(); } finally { gesture = null; }
}
function forgetCuts() {
  past = [];
  ahead = [];
  cut = {start, end};
  kept = {start, end};
  gesture = rememberCut.by = null;
  renderUndo();
}
function renderUndo() {
  const button = $('undoCut'), none = !past.length;
  if (none && document.activeElement === button) focusEl($('left'));
  button.hidden = none;
}
function undoCut(redo = false) {
  const from = redo ? ahead : past, to = redo ? past : ahead;
  if (busy || !source || press || gesture) return;
  if (!from.length) { say(redo ? 'Nothing to redo.' : 'Nothing to undo.'); return; }
  const back = from.pop();
  to.push({start, end, playhead});
  start = back.start;
  end = back.end;
  cut = {start, end};
  rememberCut.by = null;
  if (start < origin || end > origin + span) setView(source.duration >= LONG);
  clearRangeError();
  rangeChanged();
  render();
  renderUndo();
  seek(back.playhead);
  clearTimeout(lengthTimer);
  say(`${redo ? 'Change put back' : 'Change undone'}. The clip is ${spoken(end - start)}.`);
}
function rangeChanged() {
  rememberCut();
  invalidate();
  updateHint();
  clearTimeout(lengthTimer);
  lengthTimer = setTimeout(() => { if (!busy && source) say('Clip length ' + spoken(end - start) + '.'); }, 500);
}
function blockSave(on) {
  const save = $('save');
  if (on) {
    save.setAttribute('aria-disabled', 'true');
    save.setAttribute('aria-describedby', 'rangeError');
  } else if (!busy) {
    save.removeAttribute('aria-disabled');
    save.removeAttribute('aria-describedby');
  }
}
function clearRangeError() {
  clearFieldError('rangeError', $('start'), $('end'));
  badField = null;
  blockSave(false);
}
function clearRangeNotice() {
  clearRangeError();
  clearAlert('editor');
}
function showRangeNotice(text) {
  fill($('rangeError'), 'danger', text);
  $('rangeError').hidden = false;
  $('rangeError').scrollIntoView({block:'nearest'});
  showAlert('editor', text, {quiet:true});
}
function update(left, value) {
  // The same shortest clip as a drawn range, so a drag can never squeeze a clip away.
  const least = Math.min(100, source.duration);
  if (left) start = clamp(Math.round(value), 0, Math.max(0, end - least));
  else end = clamp(Math.round(value), Math.min(start + least, source.duration), source.duration);
  if (start < origin || end > origin+span) setView(source.duration >= LONG);
  clearRangeError();
  rangeChanged();
  render();
  seek(left ? start : end);
}
function stepKey(e, current) {
  if (e.ctrlKey || e.metaKey) return null;
  const step = e.shiftKey ? 1000 : e.altKey ? 1 : 100;
  switch (e.key) {
    case 'ArrowLeft': case 'ArrowDown': return current - step;
    case 'ArrowRight': case 'ArrowUp': return current + step;
    case 'PageUp': return current + 10000;
    case 'PageDown': return current - 10000;
    case 'Home': return 0;
    case 'End': return source.duration;
  }
  return null;
}
function fieldValue(left, text) {
  const value = parse(text);
  if (!Number.isSafeInteger(value) || value < 0 || value > source.duration) return null;
  return inside(left, value) || room(left, value) ? value : null;
}
const inside = (left, at) => left ? at < end : at > start;
// How long the clip can be if it moves to start or end here. Too little room is no clip.
function room(left, at) {
  const length = Math.min(end - start, left ? source.duration - at : at);
  return length < Math.min(100, source.duration) ? 0 : length;
}
// A time past the other end moves the whole clip there. It keeps its length.
function moveClip(left, at) {
  const length = room(left, at);
  placeCut(left ? at : at - length, length, source.duration >= LONG);
  if (!left) seek(at);
  clearTimeout(lengthTimer);
  say(`The clip moved here. It is ${spoken(length)}.`);
}
function commit(left, input) {
  if (!source || busy) return;
  if (input.value === stamp(left ? start : end)) {
    if (badField === input) clearRangeError();
    return;
  }
  const value = fieldValue(left, input.value);
  if (value === null) {
    render();
    clearRangeError();
    say('That time wasn’t valid, so the previous time is back.');
    return;
  }
  if (!inside(left, value)) return moveClip(left, value);
  update(left, value);
}

$('scrub').addEventListener('input', e => { if (source) seek(Number(e.target.value)); });
$('scrub').addEventListener('keydown', e => {
  if (!source) return;
  const value = stepKey(e, playhead);
  if (value === null) return;
  e.preventDefault();
  seek(value);
});
// On the strip, as in the extension: a click seeks, a press that moves 5 px draws a new range from
// where it started, and the preview follows the moving edge. Pressing on the playhead scrubs instead,
// since Desktop has no other player bar.
const DRAG_PX = 5, NEEDLE_PX = 8, TAP_PX = 3, TAG_GAP = 6;
let press = null;
function timeAt(clientX) {
  const rail = $('rail').getBoundingClientRect();
  return origin + clamp((clientX - rail.left) / rail.width, 0, 1) * span;
}
function onNeedle(clientX) {
  const rail = $('rail').getBoundingClientRect();
  return Math.abs(clientX - (rail.left + (playhead - origin) / span * rail.width)) <= NEEDLE_PX;
}
function drawRange(from, to) {
  const lo = Math.round(Math.min(from, to)), hi = Math.round(Math.max(from, to));
  end = clamp(Math.max(hi, lo + 100), 100, source.duration);
  start = clamp(Math.min(lo, end - 100), 0, end - 1);
  clearRangeError();
  rangeChanged();
  render();
  seek(to < from ? start : end);
}
$('rail').addEventListener('pointerdown', e => {
  if (!source || e.button !== 0 || e.target.closest('.handle,.typed')) return;
  e.preventDefault();
  pointerFocus();
  // Arrow keys now move what was clicked: the preview, not the clip start.
  $('scrub').focus({preventScroll:true});
  $('rail').setPointerCapture(e.pointerId);
  press = {id: e.pointerId, x: e.clientX, at: timeAt(e.clientX), scrub: onNeedle(e.clientX), drawing: false};
  setHover(null);
  if (press.scrub) seek(press.at);
});
$('rail').addEventListener('pointermove', e => {
  if (press?.id === e.pointerId) {
    if (press.scrub) return seek(timeAt(e.clientX));
    if (!press.drawing) {
      if (busy || Math.abs(e.clientX - press.x) < DRAG_PX) return;
      press.drawing = true;
      startDrag();
      $('rail').classList.add('drawing');
    }
    return drawRange(press.at, timeAt(e.clientX));
  }
  if (!source || e.pointerType === 'touch' || e.buttons || e.target.closest('.handle,.typed')) return setHover(null);
  $('rail').classList.toggle('onneedle', onNeedle(e.clientX));
  setHover(timeAt(e.clientX));
});
function endPress(e, cancelled) {
  if (press?.id !== e.pointerId) return;
  const p = press;
  press = null;
  $('rail').classList.remove('drawing');
  endDrag();
  if (!cancelled && !p.drawing && !p.scrub) seek(p.at);
}
$('rail').addEventListener('pointerup', e => endPress(e, false));
$('rail').addEventListener('pointercancel', e => endPress(e, true));
$('rail').addEventListener('pointerleave', () => { if (!press) setHover(null); });
function placeCut(at, length, detail) {
  start = at;
  end = Math.min(at + length, source.duration);
  setView(detail);
  clearRangeError();
  rangeChanged();
  say('');
  render();
  seek(start);
}
$('undoCut').onclick = () => undoCut();
$('reset').onclick = () => {
  if (busy || !source) return;
  placeCut(0, source.duration, false);
};
$('zoomRange').onclick = () => {
  if (busy || !source) return;
  setView(span === source.duration);
  render();
  if (playhead < origin || playhead > origin+span) seek(start);
  else positionNeedle();
};
$('overview').oninput = () => {
  if (busy || !source) return;
  byKeys('overview', () => placeCut(Number($('overview').value), end-start, true));
};
$('overview').onkeydown = e => {
  if (busy || !source) return;
  const at = stepKey(e, start);
  if (at === null) return;
  e.preventDefault();
  byKeys('overview', () => placeCut(clamp(at,0,source.duration-(end-start)),end-start,true));
};
$('jumpApply').onclick = () => {
  if (busy || !source) return;
  const raw = $('jump').value.trim();
  const at = /^https:/i.test(raw) ? linkTime(raw) : parse(raw);
  if (!Number.isSafeInteger(at) || at < 0 || at >= source.duration) {
    showRangeNotice('Enter a time inside this recording, like 2:14:08.');
    focusEl($('jump'));
    return;
  }
  $('jump').value = stamp(at);
  placeCut(at, MOMENT, true);
  if (end-at < MOMENT) {
    clearTimeout(lengthTimer);
    say('The clip stops at the end of the recording.');
  }
};
$('jump').onkeydown = e => {
  if (e.key === 'Enter') { e.preventDefault(); $('jumpApply').click(); }
  if (e.key === 'Escape') { $('jump').value = stamp(start); clearRangeError(); }
};
for (const left of [true, false]) {
  const handle = $(left ? 'left' : 'right');
  const input = $(left ? 'start' : 'end');
  let grab = 0, from = null;
  handle.addEventListener('pointerdown', e => {
    if (busy || !source || e.button !== 0) return;
    // Measure from the edge itself, not the press, so the end never jumps to the pointer.
    const rail = $('rail').getBoundingClientRect();
    grab = e.clientX - (rail.left + ((left ? start : end) - origin) / span * rail.width);
    from = e.clientX;
    startDrag();
    handle.setPointerCapture(e.pointerId);
    pointerFocus();
    handle.classList.add('dragging');
    setHover(null);
    $('left').classList.toggle('top', left);
    $('right').classList.toggle('top', !left);
  });
  handle.addEventListener('pointermove', e => {
    if (busy || !handle.hasPointerCapture(e.pointerId)) return;
    if (from !== null && Math.abs(e.clientX - from) < TAP_PX) return;
    from = null;
    const rail = $('rail').getBoundingClientRect();
    update(left, origin + clamp((e.clientX - grab - rail.left) / rail.width, 0, 1) * span);
  });
  handle.addEventListener('pointerup', e => {
    // A click on a time, with no drag, is for typing it.
    if (from === null || busy || !document.elementFromPoint(e.clientX, e.clientY)?.matches('.tag')) return;
    focusEl(input);
    input.select();
  });
  handle.addEventListener('lostpointercapture', () => { handle.classList.remove('dragging'); endDrag(); });
  handle.addEventListener('keydown', e => {
    if (busy || !source) return;
    if (e.key === 'Enter') { e.preventDefault(); focusEl(input); input.select(); return; }
    const value = stepKey(e, left ? start : end);
    if (value === null) return;
    e.preventDefault();
    // Home and End look at the far end of the video. They never drag an end across the clip.
    if (e.key === (left ? 'End' : 'Home')) seek(value);
    else byKeys(left ? 'left' : 'right', () => update(left, value));
  });
  input.addEventListener('input', () => {
    if (!source) return;
    if (fieldValue(left, input.value) === null) {
      if (badField && badField !== input) unmarkField(badField);
      markField(input, TIME_ERROR);
      badField = input;
      blockSave(true);
    } else clearRangeError();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); commit(left, input); focusEl(handle); }
    else if (e.key === 'Escape' && source) { render(); clearRangeError(); focusEl(handle); }
  });
  input.addEventListener('blur', () => commit(left, input));
  input.addEventListener('paste', e => {
    const text = e.clipboardData.getData('text/plain').trim();
    if (!/^[a-z][\w+.-]*:/i.test(text)) return;
    e.preventDefault();
    if (busy || !source) return;
    const value = linkTime(text);
    if (left && source.duration >= LONG && Number.isSafeInteger(value) && value >= end && value < source.duration) {
      placeCut(value, Math.min(MOMENT, end-start), true);
      return;
    }
    if (!Number.isSafeInteger(value) || value < 0 || value > source.duration || !inside(left, value) && !room(left, value)) {
      showRangeNotice('That link has no time inside this video.');
      return;
    }
    if (!inside(left, value)) return moveClip(left, value);
    update(left, value);
    clearTimeout(lengthTimer);
    say('Time from the link applied. Check the frame.');
  });
  $(left ? 'markIn' : 'markOut').onclick = () => {
    if (busy || !source) return;
    if (inside(left, playhead)) { update(left, playhead); return; }
    if (!room(left, playhead)) { showRangeNotice(ORDER_ERROR); return; }
    moveClip(left, playhead);
  };
}

/* ---------- Open ---------- */
function openSource(next, range, smaller = false) {
  dropGif();
  source = next;
  placed = '';
  token++;
  resetFilm();
  start = range ? range.start : 0;
  const long = source.duration >= LONG;
  end = range ? range.end : long ? MOMENT : source.duration;
  forgetCuts();
  $('findMoment').hidden = !long;
  $('reset').textContent = long ? 'Select all' : 'Reset range';
  setView(long);
  $('file').textContent = source.name;
  $('file').title = source.name;
  $('meta').textContent = [`${source.width} × ${source.height}`, stamp(source.duration), source.format, source.hdr && 'HDR',
    source.sound ? `${source.sound} sound` : source.mp3_audio ? 'MP3 sound' : !source.audio ? 'No sound' : source.plays === false && !source.copies ? 'With sound' : 'AAC sound']
    .filter(Boolean).join(' · ');
  const copy = document.querySelector('[name=mode][value=copy]');
  copy.disabled = !!source.mp3_audio || source.copies === false;
  $('copyDesc').textContent = source.mp3_audio
    ? 'Not available for MP3 sound. Precise trim converts the sound to AAC.'
    : copy.disabled ? 'Not available for this kind of video. Precise trim makes an MP4 that plays anywhere.'
    : 'Almost instant. Can include a few seconds from before your start.';
  const sound = document.querySelector('[name=format][value=sound]');
  sound.disabled = !source.audio;
  sound.parentElement.querySelector('span').textContent = source.audio ? 'Sound' : 'No sound';
  // Converting several videos keeps the format. A clip from a link or the library starts as video.
  if (smaller || range || format() === 'sound' && !source.audio) document.querySelector('[name=format][value=video]').checked = true;
  if (smaller) document.querySelector('[name=mode][value=compact]').checked = true;
  else if (copy.disabled || range || picked('mode') === 'compact') document.querySelector('[name=mode][value=precise]').checked = true;
  closePlay();
  renderFormat();
  if (range || screenNow() === 'link') $('autoTiltup').checked = $('linkAuto').checked;
  updateHint();
  for (const screen of ['start', 'editor', 'link']) clearAlert(screen);
  clearRangeError();
  $('result').hidden = true;
  closeTicket();
  setAgain('editor', false);
  saved = null;
  clearTimeout(lengthTimer);
  showScreen('editor');
  const [, , w, h] = inBox();
  $('frame').width = w;
  $('frame').height = h;
  $('shot').style.setProperty('--shape', w / h);
  $('frame').setAttribute('aria-label', 'Frame preview');
  setNote('');
  caughtUp();
  render();
  seek(start);
  drawRuler();
  if (range) {
    focusEl($('left'));
    say('Times applied to your file. Check the frame and timing before saving.');
  } else {
    focusEl($('left'));
    say(`Opened ${source.name}. Drag the two times, or press I and O, to set the clip.`);
  }
}
function defaultOpener() {
  return {start: $('browse'), editor: $('open'), link: $('linkFile')}[screenNow()];
}
// Chrome recordings can run a little long. Only preselect a shorter range
// when both filename times match this handoff. Never seek by the post offset.
function recordingRange(name, duration, selection) {
  if (!selection || selection.bad || !/^clip-.*\.webm$/i.test(name)) return null;
  const token = ms => stamp(ms).replace(/^0/, '').replace(/^(\d+):(?=\d+:)/, '$1h')
    .replace(':', 'm').replace(/\.000$/, '') + 's';
  const suffix = `-${token(selection.start)}-${token(selection.end)}`;
  const end = selection.end - selection.start;
  if (duration <= end || duration - end > 500 ||
      !name.replace(/( \(\d+\))?\.webm$/i, '').endsWith(suffix)) return null;
  return {start: 0, end};
}
// A long recording can take a while to prepare. Everything else waits, and Cancel stays in reach.
function opening(on) {
  const stop = $('openStop');
  stop.hidden = !on;
  stop.removeAttribute('aria-disabled');
  stop.textContent = 'Cancel';
  if (on) focusEl(stop);
  document.querySelector('main').inert = $('hactions').inert = on;
}
$('openStop').onclick = async () => {
  const stop = $('openStop');
  if (stop.getAttribute('aria-disabled') === 'true') return;
  stop.setAttribute('aria-disabled', 'true');
  stop.textContent = 'Cancelling…';
  try { await invoke('cancel'); } catch { /* choose reports its own outcome */ }
};
async function choose(range = null, opener = null, libraryId = null, smaller = false, dropped = false, chromeId = null) {
  if (busy) return;
  if (ffmpegMissing()) { say('Set up FFmpeg first. Momentsnip needs it to open a video.'); focusEl($('setupTitle')); return; }
  const active = document.activeElement;
  opener = opener || (active && active !== document.body ? active : defaultOpener());
  const screen = screenNow();
  const recording = opener === $('openRecording') && !$('fromChrome').hidden ? linkRange() : null;
  // A clip from Chrome already asked.
  if (chromeId === null && libraryId === null && !(await mayReplace())) { focusEl(opener); return; }
  busy = true;
  clearAlert(screen);
  say(libraryId || chromeId !== null ? 'Opening your saved clip…' : dropped ? 'Opening your video. A WebM recording can take up to two minutes.' : 'Choose a video.');
  let next = null, error = null;
  const chosen = new Channel();
  chosen.onmessage = () => { if (busy) say('Opening your video. A WebM recording can take up to two minutes.'); };
  opening(true);
  try { next = await invoke('choose', {...(chromeId !== null ? {chromeId} : libraryId ? {libraryId} : dropped ? {dropped} : range ? {selectionEnd: range.end} : {}), chosen}); }
  catch (err) { error = String(err); }
  busy = false;
  opening(false);
  if (error === 'Cancelled') { say('Opening cancelled.'); focusEl(opener); return; }
  if (error !== null) {
    say('');
    if (await recheckAfterError()) return;
    showAlert(screen, error);
    focusEl(opener);
    return;
  }
  if (!next) { say('No video opened.'); focusEl(opener); return; }
  const trim = recordingRange(next.name, next.duration, recording);
  if (chromeId !== null) document.querySelector('[name=format][value=video]').checked = true;
  openSource(next, trim || range, smaller);
  if (trim) say('Selected the requested length from the start of the recording. Reset range restores the full file.');
  return true;
}
// One question before a cut that isn’t saved goes. Nothing asks when there is nothing to lose.
let answerReplace = null;
function mayReplace() {
  if (!cutUnsaved()) return true;
  if ($('replace').open) return false;
  $('replaceText').textContent = `You set a clip of ${spoken(end - start)} in “${shortName(source.name)}” and haven’t saved it. Opening another video loses those times.`;
  return new Promise(done => {
    answerReplace = done;
    $('replace').showModal();
    focusEl($('replaceKeep'));
  });
}
$('replaceKeep').onclick = () => $('replace').close();
$('replaceOpen').onclick = () => $('replace').close('open');
$('replace').addEventListener('close', () => {
  const open = $('replace').returnValue === 'open';
  $('replace').returnValue = '';
  answerReplace?.(open);
  answerReplace = null;
});
$('browse').onclick = () => choose(null, $('browse'));
$('home').onclick = () => {
  if (busy) return;
  leaveLink();
  renderStart();
  showScreen('start');
  say('');
  focusEl($('welcomeTitle'));
};
$('resume').onclick = () => {
  if (busy || !source) return;
  showScreen('editor');
  focusEl($('left'));
};
$('openRecording').onclick = () => choose(null, $('openRecording'));
$('open').onclick = () => choose(null, $('open'));

/* ---------- Save as: the ticket that drops from the button beside Save ---------- */
// What Save will make, in a few words.
function whatText() {
  const what = format();
  if (what === 'gif') return `GIF, ${$('gifSize').value} px`;
  if (what === 'sound') return `Sound, ${picked('soundKind').toUpperCase()}`;
  if (what === 'picture') return `Picture, ${picked('pictureKind') === 'webp' ? 'WebP' : picked('pictureKind').toUpperCase()}`;
  const limit = clipUnder() && `under ${clipUnder()} MB`;
  return `${clipWebm() ? 'WebM' : 'Video'}, ` + (!precise() ? 'fast copy'
    : [compact() && (limit ? '720p' : 'up to 720p'), limit].filter(Boolean).join(', ') || 'full size');
}
const ticketOpen = () => !$('drop').hidden;
// The same ticket shows the choices, and then the saved file.
function turnTicket(done) {
  $('drop').classList.toggle('done', done);
  $('dropTitle').textContent = !done ? 'Save options' : saved?.copied ? 'Saved and copied' : 'Saved';
  $('drop').scrollTop = 0;
}
function openTicket(done) {
  turnTicket(done);
  $('drop').hidden = false;
  $('what').setAttribute('aria-expanded', 'true');
  fitTicket();
  paintKinds();
  showWarn();
}
function closeTicket() {
  if (!ticketOpen()) return;
  if ($('drop').contains(document.activeElement)) focusEl($('what'));
  $('drop').hidden = true;
  $('what').setAttribute('aria-expanded', 'false');
  showWarn();
}
// It never runs past the window. What doesn’t fit scrolls inside it.
function fitTicket() {
  if (!ticketOpen() || $('editor').hidden) return;
  const room = document.querySelector('main').getBoundingClientRect().bottom - document.querySelector('.saveline').getBoundingClientRect().bottom - 20;
  $('drop').style.maxHeight = Math.max(200, room) + 'px';
}
addEventListener('resize', fitTicket);
new ResizeObserver(fitTicket).observe(document.querySelector('.saveline'));
// The small pictures are the frame on screen.
function paintKinds() {
  const [x, y, w, h] = inBox();
  for (const canvas of document.querySelectorAll('.pic canvas')) {
    const by = Math.min(w / canvas.width, h / canvas.height), cw = canvas.width * by, ch = canvas.height * by;
    canvas.getContext('2d').drawImage(scratch, x + (w - cw) / 2, y + (h - ch) / 2, cw, ch, 0, 0, canvas.width, canvas.height);
  }
}
// A warning about the choices stays in view while the ticket is closed.
function showWarn() {
  const on = !ticketOpen() && $('hint').classList.contains('warn');
  $('warnLine').hidden = !on;
  if (on) fill($('warnLine'), 'warn', $('hint').textContent);
}
new MutationObserver(showWarn).observe($('hint'), {attributes:true, attributeFilter:['class'], childList:true});
$('what').onclick = () => ticketOpen() ? closeTicket() : openTicket(!$('result').hidden);
$('another').onclick = () => {
  turnTicket(false);
  focusEl(document.querySelector('[name=format]:checked'));
};
$('editor').addEventListener('pointerdown', e => { if (!e.target.closest('.saver')) closeTicket(); });
document.querySelector('.saver').addEventListener('focusout', e => {
  if (e.relatedTarget && $('editor').contains(e.relatedTarget) && !e.relatedTarget.closest('.saver')) closeTicket();
});
document.querySelector('.saver').addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !ticketOpen()) return;
  e.preventDefault();
  closeTicket();
  focusEl($('what'));
});

/* ---------- Save panel ---------- */
let leadTimer, leadRequest = 0;
// Match engine::compact_budget. The real file size depends on motion, sound and duration.
function compactHint(duration) {
  const budget = duration * 300 + 600000;
  return 'Allow about ' + sizeText(budget) + ' for the clip. Actual size varies with the footage.';
}
function updateHint() {
  const hint = $('hint');
  clearTimeout(leadTimer);
  const id = ++leadRequest;
  hint.tabIndex = format() !== 'video' || precise() ? -1 : 0;
  $('whatText').textContent = whatText();
  if (isGif()) {
    const problem = gifProblem();
    hint.className = problem ? 'hint warn' : 'hint';
    hint.textContent = problem || gifHint();
  } else if (format() === 'sound') {
    hint.className = 'hint';
    hint.textContent = {
      m4a: 'Saves the sound of your selection with no picture.',
      mp3: 'Saves the sound of your selection for any player, old or new.',
      wav: 'Uncompressed 16-bit sound for editing software. The file is large.',
      flac: 'Loses nothing, at about half the size of a WAV.',
    }[picked('soundKind')];
  } else if (format() === 'picture') {
    hint.className = 'hint';
    hint.textContent = `Saves the frame on screen at ${source.width} × ${source.height}. Move the preview to choose another.`;
  } else if (fitProblem()) {
    hint.className = 'hint warn';
    hint.textContent = fitProblem();
  } else if (clipUnder() || clipWebm()) {
    hint.className = 'hint';
    hint.textContent = [fitHint() || (compact() ? 'Up to 720p with less detail.' : 'Full size.'),
      clipWebm() ? 'WebM takes longer to save, and doesn’t join the library or open in Tiltup.' : ''].filter(Boolean).join(' ');
  } else if (compact()) {
    hint.className = 'hint';
    hint.textContent = 'Up to 720p with less detail. ' + compactHint(end-start);
  } else if (precise()) {
    hint.className = 'hint';
    const estimate = source?.bytes && source.bytes * ((end-start) / source.duration);
    hint.textContent = end-start >= LONG
      ? 'Long selection. ' + (estimate ? 'About ' + sizeText(estimate) + ' at the original quality. ' : '') +
        'Precise trim can be larger. Choose Compact MP4 for a smaller file.'
      : 'Full size. Your original file isn’t changed.';
  } else {
    hint.className = 'hint warn';
    const at = start;
    const warning = 'Some apps show earlier footage. Use Precise trim if it’s private.';
    fill(hint, 'warn', 'Checking how much earlier it starts. ' + warning);
    leadTimer = setTimeout(async () => {
      const lead = await invoke('copy_lead', {at}).catch(() => null);
      if (id !== leadRequest || start !== at || precise()) return;
      const text = !Number.isSafeInteger(lead) || lead < 0 ? 'The earlier footage could not be measured.'
        : lead === 0 ? 'This clip can start right where you chose. Fast copy can still keep extra footage.'
        : 'Fast copy may keep ' + (lead / 1000) + ' s before your start hidden in the file.';
      fill(hint, 'warn', text + ' ' + warning);
    }, 180);
  }
}
function renderFormat() {
  const what = format();
  $('mode').hidden = what !== 'video';
  $('clipMore').hidden = !precise();
  $('soundBox').hidden = what !== 'video' || !source?.audio;
  $('autoBox').hidden = what !== 'video' || clipWebm();
  $('gifMore').hidden = what !== 'gif';
  $('soundKind').hidden = what !== 'sound';
  $('pictureKind').hidden = what !== 'picture';
  $('lengthLabel').textContent = what === 'picture' ? 'Moment' : 'Length';
  $('editor').dataset.kind = what;
  if (source) render();
}
for (const id of ['format', 'mode', 'clipMore', 'soundBox', 'gifMore', 'soundKind', 'pictureKind']) {
  $(id).addEventListener('change', () => { if (['format', 'mode', 'clipMore'].includes(id)) renderFormat(); updateHint(); invalidate(); });
}
const editorLocks = () => [$('hactions'), $('what'), $('drop'), document.querySelector('.timeline')];
function editorBusy(on, label = 'Saving 0%') {
  if (on) restPlay();
  const save = $('save'), stop = $('stop');
  if (on) {
    stop.hidden = false;
    stop.textContent = 'Cancel';
    stop.removeAttribute('aria-disabled');
    focusEl(stop);  // focus moves before anything becomes inert
    for (const el of editorLocks()) el.inert = true;
    save.classList.add('busy');
    save.classList.remove('again');
    save.setAttribute('aria-disabled', 'true');
    save.removeAttribute('aria-describedby');
    save.textContent = label;
    $('progress').value = 0;
    $('progress').hidden = false;
  } else {
    for (const el of editorLocks()) el.inert = false;
    save.classList.remove('busy');
    save.textContent = save.classList.contains('again') ? 'Save again…' : saveLabel();
    $('progress').hidden = true;
  }
}
function savedCard(screen) {
  const ed = screen === 'editor';
  return {
    card: $(ed ? 'result' : 'linkDone'), name: $(ed ? 'savedName' : 'linkSavedName'),
    detail: $(ed ? 'savedDetail' : 'linkSavedDetail'), show: $(ed ? 'show' : 'linkReveal'),
    edit: $(ed ? 'editTiltup' : 'linkEdit'), note: $(ed ? 'handoffNote' : 'linkHandoffNote'),
    line: ed ? 'editLine' : 'linkEditLine', noteId: ed ? 'handoffNote' : 'linkHandoffNote',
  };
}
function handoffNote(screen, tone, text) {
  const {note} = savedCard(screen);
  note.className = 'notice ' + tone;
  fill(note, tone, text);
  note.hidden = false;
  note.scrollIntoView({block:'nearest'});
}
// The native session pins one export. Finish indexing while the save still
// owns that slot. A library failure must never look like a failed export.
const autoIndexKey = 'momentsnip.library.autoIndex';
const autoIndex = $('shelfAuto');
// On unless the person turned it off. It keeps a location, never a copy.
try { autoIndex.checked = localStorage.getItem(autoIndexKey) !== 'no'; }
catch { autoIndex.checked = true; }
autoIndex.onchange = () => {
  try {
    localStorage.setItem(autoIndexKey, autoIndex.checked ? 'yes' : 'no');
    $('shelfStatus').textContent = autoIndex.checked
      ? 'New saves will appear here. Files stay in their folders.'
      : 'Automatic adding is off. Existing entries stay in the library.';
  } catch {
    $('shelfStatus').textContent = 'This preference applies only until you close Desktop. Check it next time.';
  }
};
async function indexSavedClip(result) {
  if (!result || !autoIndex.checked) return '';
  try { await invoke('remember_export'); return 'added'; }
  catch (err) { indexError = String(err); return 'failed'; }
}
let indexError = '';   // why the last save isn’t in the library
// Off until the person turns it on: it replaces whatever they had copied. Both screens show the same choice.
const copyKey = 'momentsnip.copyAfterSave', copyTicks = [$('autoCopy'), $('linkCopy')];
const tickCopy = on => { for (const tick of copyTicks) tick.checked = on; };
try { tickCopy(localStorage.getItem(copyKey) === 'yes'); } catch { tickCopy(false); }
for (const tick of copyTicks) tick.onchange = () => {
  tickCopy(tick.checked);
  try { localStorage.setItem(copyKey, tick.checked ? 'yes' : 'no'); } catch { /* it applies until closing */ }
};
async function copySavedClip(result) {
  if (!result || !$('autoCopy').checked) return {};
  try { await invoke('copy_export'); return {done:true}; }
  catch (err) { return {error:String(err)}; }
}
function markIndexed(remember) {
  if (document.activeElement === remember) focusEl(remember.closest('.row').querySelector('.primary'));
  remember.hidden = true;
}
function showSaved(screen, result, mode, indexed, copied = {}) {
  const parts = savedCard(screen);
  // Tiltup opens the MP4s made here. The library keeps those, sounds, GIFs and pictures.
  const picture = /picture$/.test(mode), webm = /WebM$/.test(mode), silentKind = picture || mode === 'Looping GIF' || /sound$/.test(mode);
  const plain = silentKind || webm;
  parts.edit.hidden = plain;
  $(parts.line).hidden = plain;
  const remember = $(screen === 'editor' ? 'remember' : 'linkRemember');
  remember.hidden = webm;
  remember.textContent = 'Add to library';
  if (indexed === 'added') markIndexed(remember);
  // Copying is the main button until the file is already copied. After that nothing here is: the next step is a paste or another part.
  const copy = $(screen === 'editor' ? 'copyFile' : 'linkCopyFile'), main = copied.done ? null : copy;
  copy.textContent = copied.done ? 'Copy again' : 'Copy file';
  for (const button of [copy, parts.show, remember, parts.edit]) {
    button.className = button === main ? 'paper primary' : 'outline';
    copy.parentElement.append(button);
  }
  if (screen === 'link') $('linkSavedHead').textContent = copied.done ? 'Saved and copied' : 'Saved';
  saved = {name: result.name, silent: result.audio === false, copied: !!copied.done,
    bytes: Number.isFinite(result.bytes) ? result.bytes : null};
  parts.name.textContent = result.name;
  parts.name.title = result.name;
  parts.detail.textContent = [picture ? null : stamp(result.duration), mode, picture || mode === 'Looping GIF' ? `${result.width} × ${result.height}` : null, saved.silent && !silentKind ? 'No sound' : null, saved.bytes === null ? null : sizeText(saved.bytes)]
    .filter(Boolean).join(' · ');
  if (indexed === 'failed') {
    const warning = document.createElement('span');
    warning.className = 'indexWarning';
    warning.textContent = 'Saved outside the library. ' + (/^Library full/.test(indexError) ? indexError : 'Try Add to library again.');
    parts.detail.append(warning);
  }
  if (screen === 'editor') $('savedWarn').hidden = mode !== 'Fast copy';
  parts.note.hidden = true;
  parts.note.replaceChildren();
  parts.edit.removeAttribute('aria-disabled');
  parts.edit.setAttribute('aria-describedby', parts.line);
  parts.card.hidden = false;
  if (screen === 'editor') openTicket(true);
  setAgain(screen, true);
  if (copied.error) handoffNote(screen, 'warn', `Saved, but not copied. ${copied.error}`);
  say(`Saved ${copied.done ? 'and copied ' : ''}${result.name}.${saved.silent && !silentKind ? " No sound." : ""}`, 'ok');
  parts.card.scrollIntoView({block:'nearest'});
  return copy;
}
function cancelRetry() {
  if (!waitingForEditor) return;
  const {screen} = waitingForEditor;
  waitingForEditor = null;
  const {note, edit, line} = savedCard(screen);
  edit.setAttribute('aria-describedby', line);
  note.hidden = true;
  say('Saved. Automatic opening cancelled.');
}
for (const id of ['autoTiltup', 'linkAuto', 'start', 'end', 'jump']) {
  $(id).addEventListener('input', cancelRetry);
}
// Retry the same verified save once. A late callback must never reopen an
// earlier clip, launch on startup or override a later manual action.
async function waitForEditor(screen, receipt) {
  const auto = $(screen === 'editor' ? 'autoTiltup' : 'linkAuto');
  const {card, edit, noteId} = savedCard(screen);
  const ticket = waitingForEditor = {screen};
  const closed = new Channel();
  closed.onmessage = () => {
    if (waitingForEditor !== ticket) return;
    if (busy || saved !== receipt || !auto.checked || card.hidden || screenNow() !== screen ||
        $('helpSheet').open || $('shelf').open) { cancelRetry(); return; }
    waitingForEditor = null;
    void handoff(screen);
  };
  try {
    const occupied = await invoke('watch_editor_close', {closed});
    if (waitingForEditor !== ticket) return;
    if (!occupied) { closed.onmessage(); return; }
    edit.setAttribute('aria-describedby', noteId);
    handoffNote(screen, 'warn', 'Finish your current edit. This clip opens when you close Tiltup. Uncheck Open in Tiltup after saving to cancel.');
    say(`Saved ${receipt.name}. Waiting for Tiltup to close.`, 'warn');
  } catch {
    if (waitingForEditor !== ticket) return;
    waitingForEditor = null;
    handoffNote(screen, 'warn', BUSY_NOTE);
    say(`Saved ${receipt.name}. Tiltup is busy.`, 'warn');
  }
}
async function handoff(screen, automatic = false) {
  if (busy || !saved) return;
  const {edit, card, line} = savedCard(screen);
  if (card.hidden || screenNow() !== screen || edit.getAttribute('aria-disabled') === 'true') return;
  cancelRetry();
  edit.setAttribute('aria-describedby', line);
  busy = true;
  let retry = false;
  const label = edit.textContent;
  edit.setAttribute('aria-busy', 'true');
  edit.textContent = 'Opening Tiltup…';
  say('Clip saved. Opening Tiltup…');
  try {
    await invoke('open_tiltup');
    handoffNote(screen, 'ok', 'Opened in Tiltup.');
    say(`Saved ${saved.name}.${saved.silent ? " No sound." : ""} Opened in Tiltup.`, 'ok');
  } catch (err) {
    const text = String(err);
    if (automatic && /already has a clip/i.test(text) && Channel &&
             $(screen === 'editor' ? 'autoTiltup' : 'linkAuto').checked && !card.hidden) retry = true;
    else {
      const [line, short] = /already has a clip|close the current/i.test(text) ? [BUSY_NOTE, 'Tiltup is busy.']
        : /couldn.t read/i.test(text) ? [READ_NOTE, 'Tiltup couldn’t read it.']
        : [OPEN_NOTE, 'Tiltup didn’t open.'];
      handoffNote(screen, 'warn', line);
      say(`Saved ${saved.name}. ${short}`, 'warn');
    }
  } finally {
    edit.removeAttribute('aria-busy');
    edit.textContent = label;
    busy = false;
  }
  if (retry) await waitForEditor(screen, saved);
}
async function trySave(ask = false) {
  if (busy || !source) return;
  // A changed cut goes beside the last part. The same cut again, or Save as…, opens the Windows box.
  const again = $('save').classList.contains('again'), beside = !!placed && ask !== true && !again;
  if (badField) {
    focusEl(badField);
    showAlert('editor', TIME_ERROR, {quiet:true});
    return;
  }
  const active = document.activeElement;
  if (active === $('start') || active === $('end')) commit(active === $('start'), active);
  if (badField) return;
  clearRangeError();
  closeTicket();
  busy = true;
  cancelling = false;
  clearTimeout(lengthTimer);
  clearAlert('editor');
  const what = format(), gif = what === 'gif', at = Math.min(playhead, Math.max(0, source.duration - 80));
  const mode = gif ? 'Looping GIF' : what === 'sound' ? picked('soundKind').toUpperCase() + ' sound'
    : what === 'picture' ? {png:'PNG', jpg:'JPG', webp:'WebP'}[picked('pictureKind')] + ' picture'
    : clipWebm() ? (compact() ? 'Compact WebM' : 'WebM') : compact() ? 'Compact MP4' : precise() ? 'Precise trim' : 'Fast copy';
  const finish = clipFinish(), problem = gif ? gifProblem() : what === 'video' ? fitProblem() : '';
  if (problem) {
    busy = false;
    showAlert('editor', problem + ' The selection is unchanged.');
    focusEl($('end'));
    return;
  }
  const updates = new Channel();
  let started = false, quarter = 0, checked = false;
  restPlay();
  say(beside ? 'Saving beside the last part…' : 'Choose a name and folder for the new file. Existing files are never replaced.');
  updates.onmessage = value => {
    if (!busy || cancelling) return;
    const fraction = clamp(Number(value) || 0, 0, 1);
    if (!started) { started = true; editorBusy(true); hideSaved('editor'); say('Saving clip…'); }
    $('progress').value = fraction;
    if (fraction >= 1) {
      if (!checked) { checked = true; $('save').textContent = 'Checking…'; say('Checking the new clip…'); }
      return;
    }
    $('save').textContent = 'Saving ' + Math.floor(100 * fraction) + '%';
    const q = Math.floor(fraction * 4);
    if (q > quarter && q < 4) { quarter = q; $('heard').textContent = `${q * 25}% saved.`; }
  };
  let result = null, error = null;
  try {
    result = gif ? await invoke('save_gif', {start, end, look: gifLook(), beside, updates})
      : what === 'sound' ? await invoke('save_sound', {start, end, kind: picked('soundKind'), beside, updates})
      : what === 'picture' ? await invoke('save_picture', {at, kind: picked('pictureKind'), beside})
      : await invoke('save_clip', {start, end, precise: precise(), compact: compact(), finish, beside, updates});
  }
  catch (err) { error = String(err); }
  finally { updates.onmessage = () => {}; }
  const indexed = finish.webm ? '' : await indexSavedClip(result), copied = await copySavedClip(result);
  busy = false;
  $('heard').textContent = '';
  if (result) { placed = result.name; placedKind = what; pictureAt = playhead; }
  editorBusy(false);
  blockSave(false);
  let target = $('save');
  if (error === null && result) {
    // A picture is one frame. The cut it came from is still only here.
    if (what !== 'picture') { kept = {start, end}; tellCut(); }
    target = showSaved('editor', result, mode, indexed, copied);
  } else if (error === null || error === 'Cancelled') {
    say('Save cancelled.');
    setAgain('editor', again);  // nothing was saved, so the button asks what it asked before
    if (!$('result').hidden) openTicket(true);  // the file saved before is still there
  }
  focusEl(target);
  $('stop').hidden = true;
  if (error !== null && error !== 'Cancelled') {
    say('');
    hideSaved('editor');
    setAgain('editor', false);
    if (!(await recheckAfterError())) showAlert('editor', error);
  } else if (result && what === 'video' && !finish.webm && $('autoTiltup').checked) await handoff('editor', true);
}
$('save').addEventListener('mousedown', e => { if ($('save').getAttribute('aria-disabled') === 'true') e.preventDefault(); });
$('save').onclick = () => trySave();
$('saveAs').onclick = () => trySave(true);
$('stop').onclick = async () => {
  const stop = $('stop');
  if (!busy || stop.getAttribute('aria-disabled') === 'true') return;
  cancelling = true;
  stop.setAttribute('aria-disabled', 'true');
  stop.textContent = 'Cancelling…';
  say('Stopping…');
  try { await invoke('cancel'); } catch { /* the save reports its own outcome */ }
};
async function reveal(screen) {
  try { await invoke('reveal'); }
  catch (err) {
    showAlert(screen, String(err));
    focusEl(savedCard(screen).show);
  }
}
$('show').onclick = () => reveal('editor');
$('linkReveal').onclick = () => reveal('link');
$('editTiltup').onclick = () => handoff('editor');
$('linkEdit').onclick = () => handoff('link');

for (const [screen, copy, remember] of [['editor', 'copyFile', 'remember'], ['link', 'linkCopyFile', 'linkRemember']]) {
  for (const button of [copy, remember]) {
    $(button).onclick = async () => {
      if (busy || !saved || $(button).getAttribute('aria-disabled') === 'true') return;
      busy = true;
      try {
        if (button === copy) {
          await invoke('copy_export');
          const note = 'File copied. Paste into a folder or an app that accepts files.';
          say(note, 'ok');
          handoffNote(screen, 'ok', note);
        } else {
          await invoke('remember_export');
          markIndexed($(remember));
          savedCard(screen).detail.querySelector('.indexWarning')?.remove();
          const note = 'Added on this computer. Keep the original file where it is.';
          say(note, 'ok');
          handoffNote(screen, 'ok', note);
        }
      } catch (err) {
        handoffNote(screen, 'warn', String(err));
        say(String(err), 'warn');
      } finally { busy = false; }
    };
  }
}

/* ---------- Download from a link ---------- */
const want = () => document.querySelector('[name=want]:checked').value;
const soundKind = () => document.querySelector('[name=sound]:checked').value;
function linkLabel(again = false) {
  const what = want();
  if (what === 'part') return again ? 'Save again…' : 'Save clip…';
  return again ? 'Download again…' : what === 'sound' ? 'Download sound…' : 'Download video…';
}
function setWant(value) {
  document.querySelector(`[name=want][value=${value}]`).checked = true;
  renderWant();
}
// Only the chosen answer shows its own options.
function renderWant() {
  const what = want(), part = what === 'part';
  $('wholeMore').hidden = what !== 'whole' || !!found && !found.small;
  $('soundMore').hidden = what !== 'sound';
  $('partMore').hidden = $('compactBox').hidden = $('linkFile').hidden = $('linkFileHint').hidden = !part;
  $('linkAutoBox').hidden = what === 'sound';
  if (!part) clearFieldError('linkRangeError', $('from'), $('to'));
  updateLinkSupport();
  setAgain('link', false);
  fitNext();
}

/* What the link holds. A newer link or a save replaces an unfinished lookup. */
let found = null, foundFor = '', lookId = 0, looking = false, asking = false, lookTimer = 0;
const about = offer => [offer?.lines && offer.lines + 'p', offer?.bytes && 'about ' + sizeText(offer.bytes).replace(/\.0 MB$/, ' MB')].filter(Boolean).join(', ');
function renderFound() {
  $('linkFound').hidden = !found && !looking && $('foundNote').hidden;
  $('foundTitle').textContent = found ? found.title : '';
  $('foundTitle').title = found ? found.title : '';
  $('foundTitle').hidden = !found;
  $('foundDetail').hidden = !found && !looking;
  $('linkFound').dataset.state = looking ? 'reading' : found ? 'found' : '';
  $('foundDetail').textContent = looking ? `Reading ${siteOf(foundFor) || 'the link'}…` : !found ? ''
    : found.duration ? spoken(Math.round(found.duration / 1000) * 1000) : 'Length not stated';
  $('wholeSize').textContent = found ? about(found.whole) : '';
  $('soundSize').textContent = found ? (found.sound ? about(found.sound) : 'No sound') : '';
  $('smallNote').textContent = found?.small ? about(found.small).replace(/^./, c => c.toUpperCase()) + '. Less detail, less space.' : 'Up to 720p. Less detail, less space.';
  const mute = !!found && !found.sound, radio = document.querySelector('[name=want][value=sound]');
  if (mute && radio.checked) setWant('whole');
  radio.disabled = mute;
  $('wholeMore').hidden = want() !== 'whole' || !!found && !found.small;
}
function forgetFound() {
  unread = false;
  clearTimeout(lookTimer);
  lookId++;
  if (looking) void invoke('look_stop').catch(() => {});
  looking = false;
  found = null;
  foundFor = '';
  $('foundNote').hidden = true;
  $('foundNote').replaceChildren();
  offerNext('');
  refuse(false);
  renderFound();
}
// No other try can work, so the bright button goes to the one that can.
function refuse(on) {
  const save = $('linkSave');
  if (!on && !save.dataset.refused) return;
  if (on) save.dataset.refused = 'yes'; else delete save.dataset.refused;
  save.classList.toggle('again', on);
  // Nothing here can be saved, so there is nothing to choose, except times for a saved copy.
  $('linkForm').classList.toggle('refused', on);
  save.textContent = on ? 'Try again' : linkLabel();
  $('nextFile').className = $('linkFile').className = on ? 'paper' : 'outline';
}
async function look() {
  const link = $('url').value.trim();
  if (busy || !link || link === foundFor || screenNow() !== 'link' || linkToolsMissing()) return;
  forgetFound();
  const id = lookId;
  foundFor = link;
  looking = true;
  renderFound();
  say(`Reading ${siteOf(link) || 'the link'}…`);
  let answer = null, error = null;
  let next = '';
  try { answer = await invoke('look_up', {link}); }
  catch (err) { error = why(err); next = err?.next || ''; }
  if (id !== lookId) return;
  looking = false;
  if (answer && answer.whole && typeof answer.title === 'string') {
    found = answer;
    renderFound();
    linkRange();
    say(`Found ${answer.title}.`, 'ok');
    return;
  }
  renderFound();
  say('');
  if (!error || error === 'Cancelled') return;
  if (LINK_INVALID.test(error)) {
    markField($('url'), error);
    showAlert('link', error, {quiet:true});
    return;
  }
  await checkSetup();
  if (id !== lookId) return;
  renderLinkSetup();
  if (linkToolsMissing()) return;
  fill($('foundNote'), 'warn', error);
  $('foundNote').hidden = false;
  renderFound();
  offerNext(next, $('linkFound'));
  refuse(next === 'copy');
  say(error, 'warn');
}
function lookSoon() {
  clearTimeout(lookTimer);
  lookTimer = setTimeout(look, 150);
}
for (const radio of document.querySelectorAll('[name=want],[name=sound]')) radio.addEventListener('change', () => {
  hideSaved('link');
  clearAlert('link');
  renderWant();
  if (want() !== 'part') void look();
  else $('partMore').scrollIntoView({block:'nearest'});
});
$('linkSmall').addEventListener('change', () => { hideSaved('link'); setAgain('link', false); });
function linkRange() {
  const from = parse($('from').value), to = parse($('to').value);
  const okFrom = Number.isSafeInteger(from) && from <= 604800000;
  const okTo = Number.isSafeInteger(to) && to <= 604800000;
  $('span').textContent = okFrom && okTo && to > from ? seconds(to - from) : '–';
  $('linkBudget').textContent = $('linkCompact').checked && okFrom && okTo && to-from >= 1000 && to-from <= 60000
    ? 'Up to 720p. ' + compactHint(to-from) : 'Up to 720p. Lower detail for smaller files on busy footage.';
  if (!okFrom) return {bad: $('from')};
  if (!okTo || to - from < 1000 || to - from > 60000) return {bad: $('to')};
  // Sites round the length they state, so allow one second.
  if (found?.duration && to > found.duration + 1000) {
    return {bad: from >= found.duration ? $('from') : $('to'), text: `This video is ${spoken(Math.round(found.duration / 1000) * 1000)} long. Choose times inside it.`};
  }
  return {start: from, end: to};
}
function clearLinkErrors() {
  clearFieldError('urlError', $('url'));
  clearFieldError('linkRangeError', $('from'), $('to'));
}
function linkFieldError(input, text) {
  markField(input, text);
  showAlert('link', text, {quiet:true});
  focusEl(input);
}
const genericSupport = $('linkSupport').textContent;
function updateLinkSupport() {
  const link = $('url').value.trim(), site = /^https:/i.test(link) ? siteOf(link) : '';
  const support = $('linkSupport');
  const youtube = site === 'YouTube';
  const part = want() === 'part';
  $('openRecording').hidden = !part || site !== 'Reddit' && !youtube;
  if (site === 'Twitch') {
    support.textContent = 'Twitch is experimental. If a clip offers Share → Download Landscape Version, you can open that file instead.';
  } else if (site === 'TikTok') {
    support.textContent = 'TikTok is experimental. If the creator allows downloads, right-click the video, choose Download video and open that file instead.';
  } else if (site === 'Reddit') {
    support.textContent = 'Reddit may require sign-in. Try Fast copy on the original post in Chrome, then open the saved clip here.';
  } else if (youtube) {
    support.textContent = 'Use a public video or Short. Live and protected videos are unavailable.' +
      (part ? ' Already saved the section? Open it here to keep its timing.' : '');
  } else if (site) {
    support.textContent = 'Link saving is experimental here. You can also open a matching file.';
  } else support.textContent = genericSupport;
}
function openLink(opener, fromChrome = false) {
  if (busy) return;
  linkOpener = opener || null;
  if (screenNow() !== 'link') linkFrom = screenNow();
  clearAlert('link');
  hideSaved('link');
  setAgain('link', false);
  $('fromChrome').hidden = !fromChrome;
  renderWant();
  showScreen('link');
  $('linkForm').scrollTop = 0;
  renderLinkSetup();
  if (!$('linkSetup').hidden) focusEl($('linkSetupTitle'));
  else if (fromChrome) focusEl($('onlineTitle'));
  else focusEl($('url'));
  say(fromChrome ? 'Selection received. Check the link and times before you save.' : 'Paste a link, then choose what you want from it.');
}
// Leaving stops a lookup. Coming back to the same link starts it again.
function leaveLink() {
  if (!looking) return;
  forgetFound();
  unread = true;
}
function rereadLink() { if (unread && screenNow() === 'link') void look(); }
function back() {
  if (busy) return;
  leaveLink();
  const trim = source && linkFrom === 'editor';
  if (!trim) renderStart();
  showScreen(trim ? 'editor' : 'start');
  say(trim && saved && !$('result').hidden ? `Saved ${saved.name}.` : '');
  const fallback = trim ? $('linkMode') : $('linkStart');
  focusEl(linkOpener && linkOpener.isConnected && linkOpener.checkVisibility() ? linkOpener : fallback);
}
$('linkMode').onclick = () => { openLink($('linkMode')); rereadLink(); };
$('startForm').onsubmit = e => {
  e.preventDefault();
  const text = $('startUrl').value.trim(), link = pickLink(text);
  // Words aren’t a link. An address without https:// still gets its own answer on the next screen.
  if (text && !link && !/^\S+\.\S+$/.test(text)) { showAlert('start', 'That isn’t a link. Paste the web address of the video.', {tone:'warn'}); focusEl($('startUrl')); return; }
  if (text) takeLink(link || text);
  else { openLink($('linkStart')); rereadLink(); }
};
$('linkBack').onclick = back;
$('linkFile').onclick = () => {
  if (busy) return;
  clearLinkErrors();
  const range = linkRange();
  if (range.bad) { linkFieldError(range.bad, range.text || LINK_RANGE_ERROR); return; }
  choose(range, $('linkFile'));
};
for (const id of ['url', 'from', 'to']) $(id).addEventListener('input', () => {
  if (!$('linkDone').hidden || id === 'url') say('');
  hideSaved('link');
  setAgain('link', false);
  clearAlert('link');
  if (id === 'url') clearFieldError('urlError', $('url'));
  else clearFieldError('linkRangeError', $('from'), $('to'));
  linkRange();
});
for (const input of [$('from'), $('to')]) input.addEventListener('blur', () => {
  const time = parse(input.value);
  if (Number.isSafeInteger(time) && time <= 604800000) input.value = stamp(time);
});
$('linkCompact').addEventListener('change', () => {
  setAgain('link', false);
  hideSaved('link');
  linkRange();
});
$('url').addEventListener('change', () => void look());
let timedLink = '';
const chosenTimes = new Map();  // Times set for a link come back when an edit to it is undone.
$('url').addEventListener('input', e => {
  $('fromChrome').hidden = true;
  forgetFound();
  // A pasted or dropped link is complete. A typed one waits for Enter or Tab.
  if (/^insertFrom(Paste|Drop)/.test(e.inputType)) lookSoon();
  updateLinkSupport();
  const time = linkTime($('url').value.trim().replace(/^(https:\/\/(?:www\.)?youtube\.com)\/shorts\/([\w-]{11})\?/,'$1/watch?v=$2&'));
  const from = Number.isSafeInteger(time) && time >= 0 && time < 604800000 ? time : 0;
  if (timedLink) chosenTimes.set(timedLink, [$('from').value, $('to').value]);
  timedLink = $('url').value.trim();
  [$('from').value, $('to').value] = chosenTimes.get(timedLink) || [stamp(from), stamp(from + 10000)];
  linkRange();
});

/* Getting a link in: paste anywhere, the Paste button, or drag it from the browser. */
const SITES = {'youtube.com':'YouTube', 'm.youtube.com':'YouTube', 'music.youtube.com':'YouTube', 'youtu.be':'YouTube',
  'twitch.tv':'Twitch', 'm.twitch.tv':'Twitch', 'clips.twitch.tv':'Twitch', 'x.com':'X', 'twitter.com':'X', 'mobile.x.com':'X', 'mobile.twitter.com':'X',
  'instagram.com':'Instagram', 'tiktok.com':'TikTok', 'm.tiktok.com':'TikTok', 'vm.tiktok.com':'TikTok', 'vt.tiktok.com':'TikTok',
  'reddit.com':'Reddit', 'old.reddit.com':'Reddit', 'new.reddit.com':'Reddit', 'v.redd.it':'Reddit'};
function siteOf(link) {
  try { return SITES[new URL(link).hostname.replace(/^www\./, '')] || ''; } catch { return ''; }
}
// People copy a link with a sentence around it, or without https:// from the address bar.
// Nothing is requested here, and Rust still decides which links it accepts.
function pickLink(text) {
  const full = /https?:\/\/[^\s<>"'“”]+/i.exec(text)?.[0];
  const bare = full ? null : /(?:^|[\s(<"'])((?:(?:www|m|clips|music|mobile|old|new|vm|vt)\.)?(?:youtube\.com|youtu\.be|twitch\.tv|x\.com|twitter\.com|instagram\.com|tiktok\.com|reddit\.com)\/[^\s<>"'“”]+)/i.exec(text)?.[1];
  const link = (full?.replace(/^https?/i, 'https') || (bare ? 'https://' + bare : '')).replace(/[.,;:!?)\]]+$/, '');
  return link.length <= 2048 && URL.canParse(link) ? link : '';
}
// A file can also land on a trim. Opening it asks first when the clip there isn’t saved.
const takesFiles = () => takesLinks() || screenNow() === 'editor' && !!source && !busy && !document.querySelector('dialog[open]');
const takesLinks = () => ['start', 'link'].includes(screenNow()) && !busy && !ffmpegMissing() && !document.querySelector('dialog[open]');
function takeLink(link) {
  clearAlert('start');
  if (screenNow() !== 'link') openLink($('linkStart'));
  if (screenNow() !== 'link') return;
  $('startUrl').value = '';
  $('url').value = link;
  $('url').dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertFromPaste'}));
  pasteLabels();
}
document.addEventListener('paste', e => {
  const field = [$('url'), $('startUrl')].includes(e.target);
  if (e.defaultPrevented || !takesLinks() || !field && e.target instanceof HTMLInputElement && typing(e.target)) return;
  const link = pickLink(e.clipboardData?.getData('text/plain') || '');
  if (!link) return;
  e.preventDefault();
  takeLink(link);
});
const pasteButtons = document.querySelectorAll('.paste');
function pasteLabels() {
  for (const button of pasteButtons) {
    const full = !!$(button.dataset.for).value;
    button.textContent = full ? 'Clear' : 'Paste';
    button.setAttribute('aria-label', full ? 'Clear link' : 'Paste copied link');
  }
}
for (const button of pasteButtons) {
  const box = $(button.dataset.for);
  box.addEventListener('input', pasteLabels);
  button.onclick = async () => {
    if (busy) return;
    clearAlert(screenNow());
    if (box.value) {
      box.value = '';
      box.dispatchEvent(new InputEvent('input', {bubbles:true}));
      focusEl(box);
      return;
    }
    // Only this press reads the clipboard, and only a link comes back.
    let link = '', why = 'No video link copied yet. Copy its address in your browser, then choose Paste.';
    try { link = pickLink(await invoke('copied_link') || ''); } catch (err) { why = String(err); }
    if (link && takesLinks()) { takeLink(link); return; }
    focusEl(box);
    showAlert(screenNow(), why, {tone:'warn'});
  };
}
pasteLabels();
// A dragged link or file can land anywhere in the window. A dropped file must never replace this page.
const carries = (e, type) => [...e.dataTransfer?.types || []].includes(type);
function dropTarget(on, text = 'Drop the link here') {
  $('dropTicket').hidden = !on;
  if (on) $('dropTicket').querySelector('strong').textContent = text;
}
function dropHint(on) {
  const hint = $('shelfDrop');
  hint.hidden = !on;
  if (on) hint.querySelector('strong').textContent = shelfFiles.text;
  if (!on) dropTarget(false);
}
// The page never learns where a dropped file is. It hands the file itself to Momentsnip,
// which asks Windows. The answer is how many of them didn’t arrive.
// A picture, a GIF or a sound has nothing to trim here, so it goes to the library.
const still = file => /^(image\/(png|jpeg|webp|gif)|audio\/.+)$/.test(file?.type);
const canHand = () => typeof window.chrome?.webview?.postMessageWithAdditionalObjects === 'function';
let landed = null;
if (Channel) {
  const arrivals = new Channel();
  arrivals.onmessage = count => landed?.(count);
  void invoke('watch_drops', {landed: arrivals}).catch(() => {});
}
function handOver(files) {
  return new Promise((done, fail) => {
    const why = 'Windows didn’t hand over that file. Choose it with ' + ($('shelf').open ? 'Add files…' : 'Open a video…') + ' instead.';
    const finish = count => { clearTimeout(wait); landed = null; if (count) done(files.length - count); else fail(why); };
    const wait = setTimeout(finish, 4000, 0);
    landed = finish;
    // The message has to be text. Tauri's own listener comes first and fails on anything else, and then ours never hears it.
    try { window.chrome.webview.postMessageWithAdditionalObjects('dropped', [...files]); }
    catch { finish(0); }
  });
}
async function openDropped(files) {
  clearAlert(screenNow());
  try { await handOver(files); }
  catch (err) { showAlert(screenNow(), String(err), {tone:'warn'}); return; }
  if (takesFiles()) await choose(null, null, null, false, true);
}
for (const kind of ['dragenter', 'dragover']) document.addEventListener(kind, e => {
  if (carries(e, 'Files')) {
    const shelf = canHand() && shelfFiles.ready(), here = canHand() && !shelf && takesFiles();
    e.preventDefault();
    e.dataTransfer.dropEffect = shelf || here ? 'copy' : 'none';
    if (shelf) dropHint(true);
    else if (here) dropTarget(true, e.dataTransfer.items.length > 1 || still(e.dataTransfer.items[0]) ? 'Drop to add to your library' : source && screenNow() === 'editor' ? 'Drop to open this one instead' : 'Drop to trim it');
    return;
  }
  if (!takesLinks() || !carries(e, 'text/uri-list') && !carries(e, 'text/plain')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  dropTarget(true);
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) dropHint(false); });
document.addEventListener('dragend', () => dropHint(false));
document.addEventListener('drop', e => {
  dropHint(false);
  if (carries(e, 'Files')) {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (!files.length || !canHand()) return;
    if (shelfFiles.ready()) void shelfFiles.take(files);
    else if (takesFiles()) void (files.length > 1 || still(files[0]) ? shelfFiles.open(files) : openDropped(files));
    return;
  }
  if (!takesLinks()) return;
  e.preventDefault();
  const link = pickLink(e.dataTransfer.getData('text/uri-list')) || pickLink(e.dataTransfer.getData('text/plain'));
  if (link) takeLink(link);
  else showAlert(screenNow(), 'That wasn’t a video link. Drag the address or the video’s title from your browser.', {tone:'warn'});
});

const linkLocks = () => [$('hactions'), ...$('linkForm').children].filter(el => !el.classList.contains('linkActions')).concat($('linkFile'));
// Tab never hides a control under the sticky action row: the link form's scroll padding follows the
// row's height, which grows when the buttons wrap or the busy line shows. When the row would take
// half of a very short window (200% zoom), it scrolls with the form instead of staying pinned.
const linkBar = document.querySelector('.linkActions');
const linkFit = new ResizeObserver(() => {
  const form = $('linkForm'), h = linkBar.offsetHeight;
  form.style.setProperty('--link-actions', h + 'px');
  form.classList.toggle('flowbar', h > form.clientHeight / 2);
});
linkFit.observe(linkBar, {box: 'border-box'});
linkFit.observe($('linkForm'));
function linkBusy(on) {
  const save = $('linkSave'), stop = $('linkStop');
  if (on) {
    stop.hidden = false;
    stop.textContent = 'Cancel';
    save.setAttribute('aria-busy', 'true');
    $('linkBusy').textContent = 'Checking download tools…';
    stop.removeAttribute('aria-disabled');
    focusEl(stop);  // focus moves before anything becomes inert
    $('linkBack').hidden = true;
    for (const el of linkLocks()) el.inert = true;
    save.classList.add('busy');
    save.classList.remove('again');
    save.setAttribute('aria-disabled', 'true');
    save.textContent = want() === 'part' ? 'Saving…' : 'Downloading…';
    $('linkBusy').hidden = false;
  } else {
    for (const el of linkLocks()) el.inert = false;
    save.removeAttribute('aria-busy');
    save.classList.remove('busy');
    save.textContent = linkLabel();
    save.removeAttribute('aria-disabled');
    save.classList.remove('measured');
    $('linkMeter').hidden = $('linkBusy').hidden = true;
    $('linkBack').hidden = false;
  }
}
function timeLeft(ms) {
  const minutes = Math.round(ms / 60000);
  return ms < 50000 ? 'less than a minute left' : minutes < 90 ? `about ${Math.max(1, minutes)} min left` : `about ${Math.round(minutes / 60)} hours left`;
}
// Show real bytes, and only guess the time left from the last few seconds.
function downloadProgress() {
  const meter = $('linkMeter');
  let marks = [], quarter = 0, last = '';
  const show = (text, part) => {
    $('linkBusy').textContent = text;
    // Without a total, the button shows that work is going on.
    meter.hidden = part === null;
    $('linkSave').classList.toggle('measured', part !== null);
    if (part !== null) meter.value = part;
  };
  return step => {
    if (cancelling || !step) return;
    if (step.phase !== last) {
      last = step.phase;
      say({choose:'Choose a file name and folder in the Save dialog.', downloading:'Downloading…',
        converting:'Converting to H.264, so any player can open it.', checking:'Checking the file…'}[step.phase] || '');
    }
    if (step.phase === 'choose') $('linkBusy').textContent = 'Choose a file name and folder in the Save dialog.';
    else if (step.phase === 'downloading') {
      const now = performance.now(), {done, total} = step;
      if (!done) { show('Starting the download…', null); return; }
      marks.push([now, done]);
      marks = marks.filter(([at]) => now - at < 12000);
      const [at, from] = marks[0], rate = now - at > 3000 ? (done - from) / (now - at) : 0;
      const known = total > done;
      show(known ? `${sizeText(done)} of ${sizeText(total)}${rate > 0 ? ', ' + timeLeft((total - done) / rate) : ''}` : `${sizeText(done)} so far`,
        known ? done / total : null);
      const now4 = known ? Math.floor(done / total * 4) : 0;
      if (now4 > quarter) { quarter = now4; say(`Downloading… ${now4 * 25}%`); }
    } else {
      const part = clamp(step.part || 0, 0, 1);
      show(`${step.phase === 'converting' ? 'Converting to H.264, so any player can open it…' : 'Checking the file…'} ${Math.floor(part * 100)}%`, part);
    }
  };
}
async function linkSave() {
  if (busy) return;
  if (linkToolsMissing()) {
    showAlert('link', 'Links aren’t set up yet. Choose Set up first.');
    focusEl($('linkSetupTitle'));
    return;
  }
  clearLinkErrors();
  clearAlert('link');
  const link = $('url').value.trim();
  if (!link) { linkFieldError($('url'), 'Paste a video link.'); return; }
  const what = want(), part = what === 'part';
  const range = part ? linkRange() : {};
  if (range.bad) { linkFieldError(range.bad, range.text || LINK_RANGE_ERROR); return; }
  // After a refusal, ask the site again before asking where to save the file.
  if (asking) return;
  if (!part && !$('foundNote').hidden) {
    asking = true;
    foundFor = '';
    await look();
    asking = false;
    if (!found || busy || $('url').value.trim() !== link) {
      if (!$('foundNote').hidden) $('linkFound').scrollIntoView({block:'center'});
      return;
    }
  }
  // The save asks the site itself. Rust stops a lookup that’s still running.
  if (looking) forgetFound();
  busy = true;
  cancelling = false;
  hideSaved('link');
  // There's one pinned export in the native session. Never leave an old
  // local save action pointing at a later link export after Resume trim.
  hideSaved('editor');
  setAgain('editor', false);
  saved = null;
  linkBusy(true);
  say($('linkBusy').textContent);
  let result = null, error = null, next = '';
  offerNext('');
  refuse(false);
  const smaller = $('linkCompact').checked;
  const updates = new Channel();
  let timer;
  const progress = downloadProgress();
  updates.onmessage = part ? phase => {
    if (cancelling) return;
    if (phase === 'choose') {
      $('linkBusy').textContent = 'Choose a file name and folder in the Save dialog.';
      say($('linkBusy').textContent);
    } else if (phase === 'saving') {
      const since = performance.now();
      say('Downloading and checking the clip…');
      const tick = () => {
        if (cancelling) return;
        const seconds = Math.floor((performance.now() - since) / 1000);
        $('linkBusy').textContent = `Downloading and checking the clip… ${seconds} s`;
      };
      tick();
      timer = setInterval(tick, 1000);
    }
  } : progress;
  const kind = what === 'sound' ? soundKind() : $('linkSmall').checked && !$('wholeMore').hidden ? 'small' : 'whole';
  try {
    result = part
      ? await invoke('save_online', {link, start: range.start, end: range.end, updates, ...(smaller ? {compact:true} : {})})
      : await invoke('download', {link, want: kind, updates});
  }
  catch (err) { error = why(err); next = err?.next || ''; }
  finally {
    clearInterval(timer);
    updates.onmessage = () => {};
  }
  const indexed = await indexSavedClip(result), copied = await copySavedClip(result);
  busy = false;
  linkBusy(false);
  renderLinkSetup();
  let target = $('linkSave');
  if (error === null && result) {
    const mode = part ? (smaller ? 'Compact MP4' : null)
      : what === 'sound' ? (kind === 'mp3' ? 'MP3 sound' : 'M4A sound')
      : Math.min(result.width, result.height) + 'p';
    $('linkEditLine').textContent = (part ? 'Check the cut in your player. ' : '') + 'Tiltup can reframe it, add captions and export a copy.';
    target = showSaved('link', result, mode, indexed, copied);
  } else if (error === null || error === 'Cancelled') say(part ? 'Save cancelled.' : 'Download cancelled. Nothing was saved.');
  focusEl(target);
  $('linkStop').hidden = true;
  if (error !== null && error !== 'Cancelled') {
    say('');
    if (await recheckAfterError()) return;
    if (LINK_INVALID.test(error)) linkFieldError($('url'), error);
    else if (linkToolsMissing()) { renderLinkSetup(); focusEl($('linkSetupTitle')); }
    else {
      showAlert('link', error);
      offerNext(next, $('linkAlert'));
      refuse(next === 'copy');
      if (LINK_TOO_BIG.test(error)) focusEl($('from'));
    }
  } else if (result && what !== 'sound' && $('linkAuto').checked) await handoff('link', true);
}
$('linkForm').addEventListener('submit', e => {
  e.preventDefault();
  // Enter in the link field finishes the link. The title and sizes come before a download.
  if (looking && want() !== 'part' && document.activeElement === $('url')) return;
  linkSave();
});
$('linkStop').onclick = async () => {
  const stop = $('linkStop');
  if (!busy || stop.getAttribute('aria-disabled') === 'true') return;
  cancelling = true;
  stop.setAttribute('aria-disabled', 'true');
  stop.textContent = 'Cancelling…';
  $('linkBusy').textContent = 'Stopping…';
  say('Stopping…');
  try { await invoke('cancel'); } catch { /* the save reports its own outcome */ }
};
$('revealTools').onclick = async () => {
  try { await invoke('reveal_tools'); }
  catch (err) { showAlert(screenNow(), String(err)); }
};
$('recheck').onclick = async () => {
  say('Checking…');
  await checkSetup(true);
  if (ffmpegMissing()) { renderStart(); say(badFfmpeg() ? `FFmpeg still needs replacing. ${badFfmpeg()}` : 'FFmpeg still isn’t set up.'); return; }
  if (screenNow() === 'start') { renderStart(); say(linkToolsMissing() ? FFMPEG_READY : 'FFmpeg is ready.', 'ok'); focusEl(linkToolsMissing() ? $('browse') : $('startUrl')); return; }
  renderLinkSetup();
  if (setup && !linkToolsMissing()) { say('Links are set up.', 'ok'); focusEl($('url')); }
  else if (setup) say('Links still aren’t set up.');
};

/* ---------- Closing while something is being saved ---------- */
if (Channel) {
  const asked = new Channel();
  let watch;
  asked.onmessage = () => {
    const box = $('closing');
    // Only a save, a setup or a cut nobody saved is worth a question. Reading a file isn’t.
    if (!busy && !cutUnsaved()) { void invoke('close_now').catch(() => {}); return; }
    if (box.open) return;
    $('closingTitle').textContent = busy ? 'Momentsnip is still working' : 'Close without saving this clip?';
    $('closingText').textContent = busy ? 'Closing now stops it. Nothing unfinished is kept.' : `You set a clip of ${spoken(end - start)} in “${shortName(source.name)}”. Closing now loses those times.`;
    $('keepOpen').textContent = busy ? 'Keep working' : 'Keep this clip';
    $('closeNow').textContent = busy ? 'Stop and close' : 'Close anyway';
    box.showModal();
    focusEl($('keepOpen'));
    if (!busy) return;
    // The work can finish while this is open. Then there’s nothing left to ask.
    watch = setInterval(() => { if (!busy) box.close(); }, 200);
  };
  // The program asks once for a cut, so tell it again that there is one.
  $('closing').onclose = () => { clearInterval(watch); toldCut = false; tellCut(); };
  $('keepOpen').onclick = () => $('closing').close();
  $('closeNow').onclick = () => {
    clearInterval(watch);
    cancelling = true;
    $('closingTitle').textContent = 'Closing…';
    $('keepOpen').disabled = $('closeNow').disabled = true;
    void invoke('close_now').catch(() => {});
  };
  void invoke('watch_close', {asked})?.catch?.(() => {});
}

/* ---------- Help sheet ---------- */
function listHelp() {
  const list = $('helpList');
  if (list.firstChild) return;
  for (const h of $('helpSheet').querySelectorAll('h3')) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'text';
    b.textContent = h.textContent;
    h.tabIndex = -1;
    b.onclick = () => { h.scrollIntoView({block:'start'}); h.focus({preventScroll:true}); };
    list.append(b);
  }
}
function openHelp() {
  const sheet = $('helpSheet');
  if (sheet.open) return;
  helpOpener = document.activeElement;
  listHelp();
  sheet.showModal();
  if (busy) return;
  if (!sheet.contains($('downloader'))) {
    $('helpDownloader').after($('downloader'));
    $('linkNext').hidden = true;
  }
  $('dlResult').className = '';
  $('dlResult').replaceChildren();
  void showDownloader();
}
$('help').onclick = $('shelfHelp').onclick = openHelp;
$('helpClose').onclick = () => $('helpSheet').close();
$('helpSheet').addEventListener('close', () => {
  if ($('helpSheet').contains($('downloader'))) stopSwap();
  const back = helpOpener && helpOpener !== document.body && helpOpener.isConnected && helpOpener.checkVisibility() ? helpOpener : null;
  helpOpener = null;
  if (back) focusEl(back);
});

/* ---------- Keyboard ---------- */
const typing = el => el instanceof HTMLInputElement && ['text', 'url', 'search'].includes(el.type) || el instanceof HTMLSelectElement;
document.addEventListener('keydown', e => {
  const key = e.key, ctrl = e.ctrlKey || e.metaKey;
  // A reload would lose the trim.
  if ((key === 'F5' || ctrl && key.toLowerCase() === 'r')) { e.preventDefault(); return; }
  if (document.querySelector('dialog[open]')) {
    if (key === 'F1') { e.preventDefault(); if (!$('viewer').open) openHelp(); }
    return;
  }
  if (key === 'F1') { e.preventDefault(); openHelp(); return; }
  if (ctrl && !e.altKey && !e.shiftKey && key.toLowerCase() === 'o') {
    e.preventDefault();
    if (!busy) choose();
    return;
  }
  if (ctrl && !e.altKey && key.toLowerCase() === 's') {
    e.preventDefault();
    if (screenNow() === 'editor') trySave(e.shiftKey);
    else if (screenNow() === 'link' && !e.shiftKey && !busy && !e.repeat) $('linkSave').click();
    return;
  }
  // After a save, Ctrl+C copies the file, unless words are selected or it is a field that has them.
  if (ctrl && !e.altKey && !e.shiftKey && key.toLowerCase() === 'c' && !String(getSelection())
      // A field with nothing selected in it has nothing to copy. The link box has the keyboard when the app opens.
      && (!typing(e.target) || screenNow() === 'start' && e.target.selectionStart === e.target.selectionEnd)) {
    if (screenNow() === 'start') { if (window.copyLately?.(e.repeat)) e.preventDefault(); return; }
    const copy = $(screenNow() === 'link' ? 'linkCopyFile' : 'copyFile');
    if (['link', 'editor'].includes(screenNow()) && copy.checkVisibility()) { e.preventDefault(); if (!e.repeat) copy.click(); }
    return;
  }
  if (screenNow() === 'link') {
    if (key === 'Escape' && !busy) { e.preventDefault(); back(); }
    return;
  }
  if (screenNow() !== 'editor' || !source || busy || typing(e.target)) return;
  if (ctrl && !e.altKey && ['z', 'y'].includes(key.toLowerCase())) {
    e.preventDefault();
    undoCut(key.toLowerCase() === 'y' || e.shiftKey);
    return;
  }
  if (ctrl || e.altKey) return;
  if (key === ' ' && !e.repeat && !e.target.closest('button:not(.handle),a,select,input:not(#scrub)')) { e.preventDefault(); void togglePlay(); }
  if (key.toLowerCase() === 'i') { e.preventDefault(); $('markIn').click(); }
  if (key.toLowerCase() === 'o') { e.preventDefault(); $('markOut').click(); }
});

// The browser menu offers Reload and Back, which would lose a trim or a running save.
// A text field keeps it, because that is where cut, copy and paste belong.
document.addEventListener('contextmenu', e => { if (!typing(e.target)) e.preventDefault(); });

/* ---------- Launch ---------- */
$('launchEditor').onclick = async () => {
  try { await invoke('launch_editor'); }
  catch { showAlert('start', 'Couldn’t open Tiltup. Try again.', {tone:'warn'}); }
};
for (const id of ['msSite', 'helpSite', 'tuSite']) {
  $(id).onclick = async () => {
    try { await invoke('visit_site', {tiltup:id === 'tuSite'}); }
    catch { showAlert('start', 'Couldn’t open your browser. Type the address on the button.', {tone:'warn'}); }
  };
}
// A clip from Chrome never replaces what is open by itself. It waits here while the person chooses.
let incoming = 0;
// The whole picture, in the middle of a small dark frame.
function paintSmall(canvas, from) {
  const by = Math.min(canvas.width / from.width, canvas.height / from.height), w = from.width * by, h = from.height * by;
  canvas.getContext('2d').drawImage(from, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}
// Two long names often differ only at the end, so the middle is what goes.
function shortName(name) {
  const all = [...name];
  return all.length > 60 ? all.slice(0, 36).join('') + '…' + all.slice(-22).join('') : name;
}
function askIncoming(id, name) {
  // The last question was just closed, and the browser has not said so yet.
  if (incoming && !$('incoming').open) turnDown(incoming);
  incoming = id;
  const before = $('shelf').open ? 'Your clip library' : $('helpSheet').open ? 'Help' : screenNow() === 'link' ? 'The link screen' : 'The first screen';
  $('openName').textContent = source ? shortName(source.name) : before;
  // Always text, and only ever a name. Desktop never tells this window where the file is.
  $('incomingName').textContent = typeof name === 'string' && name ? shortName(name) : 'A clip you saved';
  $('incomingText').textContent = source && (!saved || $('result').hidden)
    ? 'Opening the new clip closes the open one without saving its trim. To save it first, keep it, then send the new clip again.'
    : 'Nothing here changes until you choose. If you don’t open the new clip, it stays in its folder.';
  $('incomingKeep').textContent = source ? 'Keep the open clip' : 'Don’t open it';
  $('openPic').hidden = !source;
  for (const pic of [$('openPic'), $('incomingPic')]) pic.width = pic.width;
  if (source) paintSmall($('openPic'), $('frame'));
  if (!$('incoming').open) $('incoming').showModal();
  focusEl($('incomingKeep'));
  void incomingPicture(id);
}
// The question is already up. A picture that is late, or never comes, leaves the dark frame empty.
async function incomingPicture(id) {
  try {
    const picture = await createImageBitmap(new Blob([await invoke('incoming_picture', {id})], {type:'image/png'}));
    if (incoming === id) paintSmall($('incomingPic'), picture);
    picture.close();
  } catch { /* the name is enough to choose by */ }
}
$('incomingKeep').onclick = () => $('incoming').close();
const turnDown = id => void invoke('selection_result', {id, accepted:false}).catch(() => {});
$('incoming').addEventListener('close', () => {
  // It is up again, for another clip.
  if ($('incoming').open) return;
  const id = incoming;
  incoming = 0;
  if (id) turnDown(id);
});
$('incomingOpen').onclick = () => {
  const id = incoming;
  // The second press of a double click has nothing left to open.
  if (!id) return;
  incoming = 0;
  for (const box of [...document.querySelectorAll('dialog[open]')].reverse()) box.close();
  // Chrome may still be asking. Say so if it never got as far as opening.
  void choose(null, defaultOpener(), null, false, false, id).then(ok => { if (!ok) turnDown(id); });
};
// True when it opened, false when it couldn’t, or why it has to wait.
async function reviewSelection(selection, id = 0) {
  if (!selection || ffmpegMissing()) return false;
  if (busy || checking) return 'busy';
  if (selection.version !== 2 && ($('helpSheet').open || $('shelf').open || $('incoming').open)) return false;
  const reviewing = screenNow() === 'link' && !$('fromChrome').hidden;
  // A retry can acknowledge the visible selection without touching focus or starting a save.
  if (reviewing && want() === 'part' && $('linkDone').hidden && $('url').value === selection.link &&
      $('from').value === stamp(selection.start) && $('to').value === stamp(selection.end)) return true;
  // A completed Chrome save can yield to the next explicit send. Editing a
  // field hides the receipt, so an unsaved range is never replaced.
  const finishedLink = reviewing && saved && !$('linkDone').hidden;
  // A local save remains available through Back. A time field may have
  // pending input before blur commits the edit and hides the receipt.
  // A saved picture is one frame, so its cut can still be unsaved.
  const finishedLocal = screenNow() === 'editor' && source && saved && !$('result').hidden && !cutUnsaved() &&
    !badField && $('start').value === stamp(start) && $('end').value === stamp(end) &&
    ($('findMoment').hidden || $('jump').value === stamp(start));
  if (selection.version === 2) {
    // Chrome sent the clip that is open already. Show it, with its times as they are.
    if (selection.same && source) {
      for (const box of [...document.querySelectorAll('dialog[open]')].reverse()) box.close();
      if (screenNow() !== 'editor') { leaveLink(); showScreen('editor'); focusEl($('left')); }
      say(`“${source.name}” is already open.`);
      return true;
    }
    // A retained trim on Home is still an edit. Only an empty Home or a
    // completed local save can yield its source to an incoming clip.
    const empty = screenNow() === 'start' && !source && !$('startUrl').value.trim();
    if ((!empty && !finishedLocal) || document.querySelector('dialog[open]')) {
      if (!id) return false;
      askIncoming(id, selection.name);
      return 'waiting';
    }
    return !!(await choose(null, null, null, false, false, id));
  }
  if (screenNow() !== 'start' && !finishedLink && !finishedLocal) return false;
  if (finishedLink) saved = null;
  // Nothing contacts the site for a section sent from Chrome until Save.
  forgetFound();
  setWant('part');
  $('url').value = selection.link;
  $('from').value = stamp(selection.start);
  $('to').value = stamp(selection.end);
  clearLinkErrors();
  linkRange();
  openLink($('linkStart'), true);
  return screenNow() === 'link';
}

(async () => {
  showScreen('start');
  await checkSetup();
  renderStart();
  if (ffmpegMissing()) $('setupTitle').focus();
  else $('startUrl').focus();
  // One-time prefill only. Save still requires the user's click and native file picker.
  let selection;
  try { selection = await invoke('take_selection'); }
  catch { selection = false; }
  const valid = selection && (selection.version === 2 || (typeof selection.link === 'string' &&
    Number.isSafeInteger(selection.start) && Number.isSafeInteger(selection.end)));
  if (selection === false || (selection && !valid)) {
    if (busy || source) return;
    showAlert('start', 'Couldn’t read the section sent from Chrome. Paste the link here instead.', {tone:'warn'});
    focusEl($('startUrl'));
    return;
  }
  // Opening a clip needs the window’s other scripts too, and they load after this one.
  if (selection && document.readyState !== 'complete') await new Promise(done => addEventListener('load', done, {once:true}));
  if (selection) await invoke('selection_displayed', {accepted: await reviewSelection(selection).catch(() => false) === true}).catch(() => {});
  if (Channel) {
    const receiver = new Channel();
    receiver.onmessage = async ([id, next]) => {
      const answer = await reviewSelection(next, id).catch(() => false);
      void invoke('selection_result', {id, accepted:answer === true, ...(typeof answer === 'string' && {why:answer})}).catch(() => {});
    };
    await invoke('receive_selections', {receiver}).catch(() => {});
  }
})();
