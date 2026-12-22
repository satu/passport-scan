import Tesseract from './vendor/tesseract.esm.min.js';
import { COUNTRIES } from './countries.js';
import { flatten, locate, toGrey } from './imaging.js';
import { readFrame, Reader } from './mrz.js';
import { key, seal } from './seal.js';

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const app = file => new URL(`/app/vendor/${file}`, location.href).href;
const video = $('video'), form = document.forms[0];
const LETTER = 28; // pixels from one letter to the next when the lines are handed over for reading

// --- Screens -----------------------------------------------------------------------------------
function show(id) {
  for (const s of ['start', 'camera', 'problem', 'check', 'sent']) $(s).hidden = s !== id;
  $(id).focus({ preventScroll: true }); // so screen readers announce the new screen
  scrollTo(0, 0);
}
function problem(what, fix, { photo = 'Take a photo instead', retry = true, type = true } = {}) {
  $('what').textContent = what;
  $('fix').textContent = fix;
  $('snap').firstChild.data = photo;
  $('snap').hidden = !photo;
  $('retry').hidden = !retry;
  $('type2').hidden = !type;
  show('problem');
}
const NONE = { photo: '', retry: false, type: false };
const noReader = () => problem('The passport reader didn’t load', 'Check your connection and reload the page, or type the details in.', { photo: '', retry: false });

// --- Reading -----------------------------------------------------------------------------------
// The reader runs entirely on this phone. It starts loading while the first screen is being read.
const engine = (async () => {
  const worker = await Tesseract.createWorker('mrz', 1, {
    workerPath: app('worker.min.js'), corePath: app('').replace(/\/$/, ''), langPath: app('').replace(/\/$/, ''),
    gzip: false, cacheMethod: 'none', workerBlobURL: false,
  });
  await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<' });
  return worker;
})();
engine.catch(() => {}); // reported when it is first needed

const pen = (options) => document.createElement('canvas').getContext('2d', options);
const half = pen(), small = pen({ willReadFrequently: true }), strip = pen({ willReadFrequently: true }), clean = pen();
function size(ctx, w, h) { // sets the size and gives a blank grey sheet
  w = Math.round(w); h = Math.round(h);
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) { ctx.canvas.width = w; ctx.canvas.height = h; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
}

// Finds the two lines in part of a picture. Everything returned is in that picture's own pixels.
function find(source, area) {
  const w = 540, h = Math.round((w * area.h) / area.w), k = area.w / w;
  size(half, w * 2, h * 2); // shrink in two steps, or fine print breaks up
  half.drawImage(source, area.x, area.y, area.w, area.h, 0, 0, w * 2, h * 2);
  size(small, w, h);
  small.drawImage(half.canvas, 0, 0, w, h);
  return locate(toGrey(small.getImageData(0, 0, w, h).data, w, h), w, h).map(c => {
    const middle = (c.from + c.to) / 2;
    return { x: area.x + middle * k, y: area.y + (c.y + (middle - w / 2) * c.slope) * k, width: (c.to - c.from) * k, gap: c.gap * k, angle: Math.atan(c.slope) };
  });
}

// Cuts the two lines out, level and at a fixed size, and reads them
async function read(source, spot, letter = LETTER) {
  const zoom = (44 * letter) / spot.width, w = Math.round((spot.width + spot.gap) * zoom), h = Math.round(spot.gap * 2.6 * zoom);
  size(strip, w, h);
  strip.translate(w / 2, h / 2);
  strip.scale(zoom, zoom);
  strip.rotate(-spot.angle);
  strip.translate(-spot.x, -spot.y);
  strip.drawImage(source, 0, 0);

  const picture = strip.getImageData(0, 0, w, h), flat = flatten(toGrey(picture.data, w, h), w, h);
  for (let i = 0, j = 0; i < flat.length; i++, j += 4) {
    picture.data[j] = picture.data[j + 1] = picture.data[j + 2] = flat[i];
    picture.data[j + 3] = 255;
  }
  size(clean, w, h);
  clean.putImageData(picture, 0, 0);
  const { data } = await (await engine).recognize(clean.canvas, {}, { text: false, blocks: true });
  const lines = (data.blocks ?? []).flatMap(b => b.paragraphs).flatMap(p => p.lines)
    .map(l => l.words.flatMap(word => word.symbols).map(s => ({ text: s.text, confidence: s.confidence, ...s.bbox })));
  return readFrame(lines);
}

// Keeps a copy of the cut-out so the person can compare it with what was read
let shot = null;
const boxes = s => !!s?.nameBox + !!s?.numberBox;
function keepShot(result) {
  if (!boxes(result) || boxes(shot) > boxes(result)) return;
  const copy = pen();
  size(copy, strip.canvas.width, strip.canvas.height);
  copy.drawImage(strip.canvas, 0, 0);
  shot = { image: copy.canvas, nameBox: result.nameBox, numberBox: result.numberBox };
}

// --- Camera ------------------------------------------------------------------------------------
let stream = null;
function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = video.srcObject = null;
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) return problem('The camera can’t open in this app', 'Take a photo with your phone’s own camera and it’s read the same way.', { photo: 'Take a photo', retry: false });
  show('camera');
  say('Starting the camera…');
  $('found').className = '';
  $('photo').classList.remove('nudge');
  stopCamera();
  let mine;
  try {
    mine = stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
    if ($('camera').hidden) return stopCamera(); // closed while it was starting
    video.srcObject = stream;
    await video.play();
  } catch (error) {
    stopCamera();
    if (error.name === 'AbortError') return;
    return problem(error.name === 'NotAllowedError' ? 'The camera is blocked' : 'The camera didn’t start', error.name === 'NotAllowedError' ? 'Allow the camera for this page and try again, or take a photo with your phone’s own camera.' : 'Close other apps that use the camera and try again, or take a photo instead.');
  }
  const track = stream.getVideoTracks()[0], can = track.getCapabilities?.() ?? {};
  if (can.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  $('light').hidden = !can.torch;
  $('light').ariaPressed = 'false';
  $('light').onclick = () => {
    const on = $('light').ariaPressed !== 'true';
    track.applyConstraints({ advanced: [{ torch: on }] }).then(() => { $('light').ariaPressed = String(on); }, () => {});
  };
  scan(() => stream === mine && !$('camera').hidden);
}

// What part of the video is on screen, and how big one of its pixels looks. Sharp cameras are
// shown zoomed in, so people hold the phone further back, where it can focus.
function view() {
  const vw = video.videoWidth, vh = video.videoHeight, zoom = Math.min(1.5, Math.max(1, Math.min(vw, vh) / 1200));
  video.style.transform = `scale(${zoom})`;
  const k = Math.max(innerWidth / vw, innerHeight / vh) * zoom;
  const h = Math.min(vh, innerHeight / k), w = Math.min(vw, innerWidth / k, h * 1.35);
  return { k, x: (vw - w) / 2, y: (vh - h) / 2, w, h };
}
function mark(spot, k) {
  const box = $('found');
  box.classList.toggle('on', !!spot);
  if (!spot) return;
  box.style.width = `${(spot.width + spot.gap) * k}px`;
  box.style.height = `${spot.gap * 2.2 * k}px`;
  box.style.transform = `translate(${(spot.x - video.videoWidth / 2) * k + innerWidth / 2}px, ${(spot.y - video.videoHeight / 2) * k + innerHeight / 2}px) translate(-50%, -50%) rotate(${spot.angle}rad)`;
}
const say = text => { if ($('status').textContent !== text) $('status').textContent = text; };

async function scan(running) {
  const reader = new Reader(), full = pen(), began = Date.now();
  let seen = 0;
  say('Getting the reader ready…');
  try { await engine; } catch { if (running()) { stopCamera(); noReader(); } return; }

  const look = () => {
    size(full, video.videoWidth, video.videoHeight);
    full.drawImage(video, 0, 0);
    const area = view(), [spot] = find(full.canvas, area);
    mark(spot, area.k);
    return spot;
  };
  for (let n = 0; running(); n++) {
    if (!video.videoWidth) { await sleep(50); continue; }
    const spot = look();
    if (Date.now() - began > 12000) $('photo').classList.add('nudge');
    if (!spot) {
      say('Fit the photo page in the frame');
      await sleep(40);
      continue;
    }
    seen++;
    say(seen < 8 ? 'Hold still…' : seen < 20 ? 'Move closer or find more light' : 'Tilt it to lose the glare, or take a photo');
    // A slightly different size each time, so two matching readings really are two opinions
    let reading = true;
    const job = read(full.canvas, spot, [28, 24, 32][n % 3]).catch(() => ({})).finally(() => { reading = false; });
    while (reading) { // keep the marker on the lines meanwhile
      await Promise.race([job, sleep(80)]);
      if (reading && running()) look();
    }
    const result = await job;
    if (!running()) return;
    reader.add(result);
    keepShot(result);
    const answer = reader.best(2) ?? (seen > 14 ? reader.best(1) : null) ?? (seen > 30 ? reader.best(1, true) : null);
    if (answer) {
      $('found').className = 'done';
      say('Got it');
      navigator.vibrate?.(60);
      await sleep(500);
      stopCamera();
      return fill(answer);
    }
  }
}

// --- A photo from the phone's own camera ---------------------------------------------------------
async function readPhoto(file) {
  stopCamera();
  $('gallery').hidden = false;
  problem('Reading your photo…', 'This takes a few seconds.', NONE);
  try { await engine; } catch { return noReader(); }
  const url = URL.createObjectURL(file), image = new Image();
  try {
    image.src = url;
    await image.decode();
    const reader = new Reader(), page = pen(), k = Math.min(1, 3200 / Math.max(image.naturalWidth, image.naturalHeight));
    const w = image.naturalWidth * k, h = image.naturalHeight * k;
    for (const turn of [0, 1, 3, 2]) { // upright first, then sideways, then upside down
      size(page, turn % 2 ? h : w, turn % 2 ? w : h);
      page.translate(page.canvas.width / 2, page.canvas.height / 2);
      page.rotate((turn * Math.PI) / 2);
      page.drawImage(image, -w / 2, -h / 2, w, h);
      for (const spot of find(page.canvas, { x: 0, y: 0, w: page.canvas.width, h: page.canvas.height })) {
        for (const letter of [28, 24, 32]) {
          const result = await read(page.canvas, spot, letter);
          reader.add(result);
          keepShot(result);
          if (reader.best(2) || (!result.one && !result.two)) break; // sure of it, or not the passport lines at all
        }
        const answer = reader.best(2) ?? reader.best(1);
        if (answer) return fill(answer);
      }
    }
    const partial = reader.best(1, true); // the names were unreadable: fill in the rest
    if (partial) return fill(partial);
    problem('That photo couldn’t be read', 'Lay the passport flat in good light, fill the picture with the photo page, and keep the two lines at the bottom sharp.', { photo: 'Take another photo' });
  } catch {
    problem('That photo couldn’t be opened', 'Try taking it again, or type the details in.', { photo: 'Take another photo' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// --- Checking and sending ------------------------------------------------------------------------
for (const select of [form.nationality, form.issuer]) {
  for (const [code, name] of Object.entries(COUNTRIES).sort((a, b) => a[1].localeCompare(b[1]))) select.add(new Option(name, code));
}

// Shows the letters as the camera saw them
function snippet(canvas, box) {
  canvas.hidden = !box;
  if (!box) return;
  const w = box.x1 - box.x0 + 8, h = box.y1 - box.y0 + 18, ctx = canvas.getContext('2d');
  size(ctx, w * 2, h * 2);
  ctx.drawImage(shot.image, box.x0 - 4, box.y0 - 9, w, h, 0, 0, w * 2, h * 2);
}

function fill(details = {}) {
  form.reset();
  for (const [name, value] of Object.entries(details)) {
    const field = form.elements[name];
    if (field.options && ![...field.options].some(o => o.value === value)) field.add(new Option(value, value));
    field.value = value;
  }
  snippet($('numberShot'), shot?.numberBox);
  snippet($('nameShot'), shot?.nameBox);
  $('strips').hidden = !shot;
  $('again').textContent = details.number ? 'Scan again' : 'Use the camera instead';
  $('error').hidden = true;
  show('check');
}

form.onsubmit = async event => {
  event.preventDefault();
  const details = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, /number|surname|given/.test(k) ? v.trim().toUpperCase() : v]));
  $('send').disabled = true;
  try {
    const reply = await fetch(location.pathname, { method: 'POST', body: await seal(details) });
    if (!reply.ok) throw new Error(reply.status);
    forget();
    show('sent');
  } catch {
    $('error').textContent = 'That didn’t send. Check your connection and press Send again. If it keeps failing, the link may have been switched off.';
    $('error').hidden = false;
  }
  $('send').disabled = false;
};

form.number.oninput = () => { form.number.value = form.number.value.replace(/[^a-z0-9]/gi, ''); };

function forget() {
  shot = null;
  form.reset();
  for (const ctx of [half, small, strip, clean]) size(ctx, 1, 1);
}
const startAgain = () => { forget(); openCamera(); };

// --- Buttons -------------------------------------------------------------------------------------
$('open').onclick = $('retry').onclick = $('again').onclick = $('another').onclick = startAgain;
$('type').onclick = $('type2').onclick = () => { forget(); fill(); };
$('close').onclick = () => { stopCamera(); show('start'); };
for (const input of document.querySelectorAll('input[type=file]')) {
  input.onclick = () => { if (!$('camera').hidden) { stopCamera(); show('start'); } }; // free the camera for the phone's own app
  input.onchange = () => { if (input.files[0]) readPhoto(input.files[0]); input.value = ''; };
}
document.addEventListener('visibilitychange', () => { if (document.hidden && !$('camera').hidden) { stopCamera(); show('start'); } });

if (!key) {
  problem('This link is incomplete', 'Part of it was cut off when it was copied. Ask for the full link again.', NONE);
}
