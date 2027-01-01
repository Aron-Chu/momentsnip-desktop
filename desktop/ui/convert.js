'use strict';
// The trim screen's player, and everything a GIF needs before it is saved.

/* ---------- Play the selection ---------- */
const clipFilm = $('film2');
let playing = false, playFrame = 0, playTurn = 0;
// Where this run stops, and whether it goes round again, as a GIF does.
let stopAt = 0, looping = false;
// What the player holds now. The window can't play every format, so those come in parts.
const PART = 60_000;
let part = null, readying = false;
// The foil behind the trim holds still while a video plays. This tells it when that changes.
function playLabel() {
  $('play').querySelector('use').setAttribute('href', playing || readying ? '#i-pause' : '#i-play');
  playWords();
  $('mute').hidden = !source?.audio;
  $('mute').textContent = clipFilm.muted ? 'Unmute' : 'Mute';
}
// Away from the clip, Play carries on from the white line. In it, or at its end, it plays the clip.
const roaming = () => !!source && (playhead < start || playhead > end && playhead < source.duration - 50);
function playWords() {
  const words = readying ? 'Getting ready…' : playing ? 'Pause' : roaming() ? 'Play from here' : 'Play clip';
  const span = $('play').querySelector('span');
  if (span.textContent !== words) span.textContent = words;
}
// Stop where it is. The still frame underneath belongs to an earlier moment until seek asks for a new one.
function endPlay() {
  playTurn++;
  if (readying) { readying = false; say(''); playLabel(); }
  if (!playing) return;
  playing = false;
  cancelAnimationFrame(playFrame);
  clipFilm.pause();
  clipFilm.hidden = true;
  playLabel();
}
// Work that stops the clip also shows the moment it stopped at.
const restPlay = () => playing ? seek(playhead) : endPlay();
function closePlay() {
  endPlay();
  part = null;
  clipFilm.removeAttribute('src');
  clipFilm.load();
  $('play').removeAttribute('aria-disabled');
  playLabel();
}
function followPlay() {
  if (!playing) return;
  playhead = clamp(Math.round(clipFilm.currentTime * 1000) + part.from, 0, source.duration);
  const over = playhead >= part.to - 20 || clipFilm.ended;
  if (over && part.to < stopAt - 50) {
    // On to the next part. The still frame holds the place while it's made.
    seek(part.to);
    void togglePlay();
    return;
  }
  if (playhead >= stopAt || over) {
    if (!looping) { seek(stopAt); return; }
    if (start < part.from) { seek(start); void togglePlay(); return; }
    clipFilm.currentTime = (start - part.from) / 1000;
    if (clipFilm.ended) void clipFilm.play().catch(cannotPlay);
  }
  positionNeedle();
  showTime();
  playFrame = requestAnimationFrame(followPlay);
}
function cannotPlay() {
  if (!playing) return;
  endPlay();
  seek(playhead);
  $('play').setAttribute('aria-disabled', 'true');
  say('This video can’t play here. The preview still shows each frame.', 'warn');
}
async function togglePlay() {
  if (busy || !source || $('play').getAttribute('aria-disabled') === 'true') return;
  if (playing) { seek(playhead); return; }
  if (readying) { endPlay(); return; }
  dropGif();
  const mine = ++playTurn, away = roaming(), from = away || playhead >= start && playhead < end - 50 ? playhead : start;
  stopAt = away && playhead > end ? source.duration : end;
  looping = isGif() && !away;
  try {
    if (!part || from < part.from || from >= part.to - 50 && part.to < stopAt - 50) {
      // A short clip comes whole, so playing it again is instant. A long one starts with less.
      const whole = !away && end - start <= PART, first = whole ? start : from;
      if (source.plays === false) {
        readying = true;
        playLabel();
        say('Getting this part ready to play…');
      }
      const next = await invoke('play_source', {from: first, to: whole || stopAt - from < PART ? stopAt : from + PART / 2});
      if (mine !== playTurn) return;
      if (readying) { readying = false; say(''); }
      part = next;
      clipFilm.src = 'http://clip.localhost/' + part.key;
    }
    playing = true;
    playLabel();
    clipFilm.playbackRate = looping ? $('gifSpeed').value / 100 : 1;
    clipFilm.currentTime = (from - part.from) / 1000;
    await clipFilm.play();
    if (mine !== playTurn) return;
    clipFilm.hidden = false;
    followPlay();
  } catch (err) { if (mine === playTurn) { readying = false; playing = true; cannotPlay(); } }
}
$('play').onclick = () => void togglePlay();
$('mute').onclick = () => {
  clipFilm.muted = !clipFilm.muted;
  $('mute').setAttribute('aria-pressed', clipFilm.muted);
  playLabel();
};
clipFilm.addEventListener('error', () => { if (clipFilm.hasAttribute('src')) cannotPlay(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && playing) seek(playhead); });

/* ---------- Video choices ---------- */
// Fast copy keeps the video as it is, so only its sound can go.
const clipUnder = () => precise() ? +$('clipUnder').value : 0;
const clipWebm = () => precise() && $('clipType').value === 'webm';
const clipFinish = () => ({under: clipUnder(), webm: clipWebm(), silent: !!source.audio && !$('clipSound').checked});
// Match engine::Budget, so the hint says what will be made.
function fitPlan() {
  const {under, silent} = clipFinish();
  if (!under) return null;
  const quiet = silent || !source.audio, bits = under * 7.6e6;
  const total = Math.floor(bits / (end - start + 1000));
  const video = total - (quiet ? 0 : total >= 1200 ? 128 : total >= 500 ? 96 : 64);
  const most = Math.floor(bits / (quiet ? 120 : 184) / 1000) - 1;
  return {under, most, fits: video >= 120, edge: video >= 5000 ? Infinity : video >= 2500 ? 1080 : video >= 1100 ? 720 : video >= 500 ? 480 : 360};
}
function fitProblem() {
  const plan = fitPlan();
  if (!plan || plan.fits) return '';
  const most = plan.most >= 120 ? Math.floor(plan.most / 60) + ' minutes' : plan.most + ' seconds';
  return `Choose up to ${most} to stay under ${plan.under} MB, or a bigger file size.`;
}
function fitHint() {
  const plan = fitPlan();
  if (!plan) return '';
  const edge = Math.min(plan.edge, compact() ? 720 : Infinity), own = Math.min(source.width, source.height);
  return `Stays under ${plan.under} MB. ` + (edge >= own ? 'Keeps the original dimensions.' : `The picture will be up to ${edge}p at this length.`);
}

/* ---------- GIF settings ---------- */
const gifLook = () => ({size: +$('gifSize').value, fps: +$('gifFps').value, quality: $('gifQuality').value,
  speed: +$('gifSpeed').value, repeat: $('gifRepeat').value, fit: +$('gifFit').value});
// Match engine::gif::Look::once_ms.
const gifOnce = () => Math.floor((end - start) * 100 / $('gifSpeed').value);
const gifMost = () => $('gifRepeat').value === 'bounce' ? 10 : 30;
const short = ms => `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s`;
function gifProblem() {
  const once = gifOnce(), most = gifMost();
  if (once >= 100 && once <= most * 1000) return '';
  const longest = most * $('gifSpeed').value / 100;
  return once < 100 ? 'Choose a longer section for this GIF.' : `Choose up to ${longest} seconds for this GIF.`;
}
function gifHint() {
  const once = gifOnce(), both = $('gifRepeat').value === 'bounce';
  return `Plays for ${short(both ? once * 2 : once)}. No sound. Preview it to see the real look and file size.`;
}
let gifUrl = '';
function dropGif() {
  if (!gifUrl) return;
  URL.revokeObjectURL(gifUrl);
  gifUrl = '';
  $('gifShot').hidden = true;
  $('gifShot').removeAttribute('src');
  setNote('');
  if (isGif()) updateHint();
}
$('gifPreview').onclick = async () => {
  if (busy || !source) return;
  if (gifProblem()) { showAlert('editor', gifProblem()); focusEl($('end')); return; }
  closeTicket();  // the preview plays where the picture is
  busy = true;
  cancelling = false;
  dropGif();
  clearAlert('editor');
  editorBusy(true, 'Making preview…');
  say('Making a preview of the GIF…');
  const updates = new Channel();
  updates.onmessage = part => { if (busy && !cancelling) $('progress').value = clamp(Number(part) || 0, 0, 1); };
  let data = null, error = null;
  try { data = new Uint8Array(await invoke('preview_gif', {start, end, look: gifLook(), updates})); }
  catch (err) { error = String(err); }
  updates.onmessage = () => {};
  busy = false;
  editorBusy(false);
  blockSave(false);
  focusEl($('what'));
  $('stop').hidden = true;
  if (error !== null) {
    say(error === 'Cancelled' ? 'Preview cancelled.' : '');
    if (error !== 'Cancelled' && !(await recheckAfterError())) showAlert('editor', error);
    return;
  }
  gifUrl = URL.createObjectURL(new Blob([data], {type:'image/gif'}));
  const shape = `${data[6] | data[7] << 8} × ${data[8] | data[9] << 8}`, size = sizeText(data.length);
  $('gifShot').src = gifUrl;
  $('gifShot').alt = `GIF preview, ${shape}, ${size}`;
  $('gifShot').hidden = false;
  setNote(`GIF preview · ${shape} · ${size}`);
  $('hint').className = 'hint';
  $('hint').textContent = `This GIF is ${shape} and ${size}. Saving makes this same file.`;
  say(`Preview ready. ${shape}, ${size}.`, 'ok');
};
playLabel();
