'use strict';
{
const OW = 600, OH = 800;
const $ = id => document.getElementById(id);
const view = $('view'), photo = $('photo'), ctx = view.getContext('2d', { willReadFrequently: true });
const MAX_SRC = 2400; // taille max gardée en mémoire (le tirage fait 600x800)
let img = null, src = null, rot = 0, zoom = 1, cx = 0, cy = 0, ev = -0.7, contrast = 0.1, testStrips = null, bw = false, busy = false, printerOk = false;

function buildSrc() {
  const c = document.createElement('canvas');
  const q = ((rot % 4) + 4) % 4, f = Math.min(1, MAX_SRC / Math.max(img.naturalWidth, img.naturalHeight));
  const sw = Math.round(img.naturalWidth * f), sh = Math.round(img.naturalHeight * f);
  c.width = q % 2 ? sh : sw; c.height = q % 2 ? sw : sh;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.translate(c.width / 2, c.height / 2); x.rotate(q * Math.PI / 2);
  x.drawImage(img, -sw / 2, -sh / 2, sw, sh);
  src = c;
}
const cover = () => Math.max(OW / src.width, OH / src.height);
const scale = () => cover() * zoom;

function clamp() {
  const s = scale(), vw = OW / s, vh = OH / s;
  cx = Math.min(Math.max(cx, vw / 2), src.width - vw / 2);
  cy = Math.min(Math.max(cy, vh / 2), src.height - vh / 2);
}

// Courbe de tons : exposition en EV (en lumière linéaire) puis contraste autour du gris moyen
const lutCache = new Map();
function makeLut(evValue, k) {
  const key = evValue + '|' + k;
  if (lutCache.has(key)) return lutCache.get(key);
  const lut = new Uint8ClampedArray(256), gain = 2 ** evValue;
  for (let v = 0; v < 256; v++) {
    const sv = v / 255;
    let lin = sv <= 0.04045 ? sv / 12.92 : ((sv + 0.055) / 1.055) ** 2.4;
    lin = Math.min(1, lin * gain);
    let out = lin <= 0.0031308 ? lin * 12.92 : 1.055 * lin ** (1 / 2.4) - 0.055;
    out = (out - 0.5) * (1 + k) + 0.5;
    lut[v] = Math.round(out * 255);
  }
  if (lutCache.size > 50) lutCache.clear();
  lutCache.set(key, lut);
  return lut;
}
function applyLut(x, x0, w, h, lut) {
  if (w <= 0 || h <= 0) return;
  const d = x.getImageData(x0, 0, w, h), a = d.data;
  if (bw) {
    for (let i = 0; i < a.length; i += 4) {
      const y = lut[Math.round(0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2])];
      a[i] = a[i + 1] = a[i + 2] = y;
    }
  } else {
    for (let i = 0; i < a.length; i += 4) { a[i] = lut[a[i]]; a[i + 1] = lut[a[i + 1]]; a[i + 2] = lut[a[i + 2]]; }
  }
  x.putImageData(d, x0, 0);
}
const fmtEv = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',');

function drawTo(c, x, w, h) {
  const s = scale(), vw = OW / s, vh = OH / s;
  x.save();
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, cx - vw / 2, cy - vh / 2, vw, vh, 0, 0, w, h);
  x.restore();
  if (!testStrips) return applyLut(x, 0, w, h, makeLut(ev, contrast));
  // Tirage d'essai : une bande verticale par exposition, étiquetée
  const n = testStrips.length;
  testStrips.forEach((e, i) => {
    const x0 = Math.round(i * w / n), x1 = Math.round((i + 1) * w / n);
    applyLut(x, x0, x1 - x0, h, makeLut(e, contrast));
  });
  const fs = Math.round(w / 22);
  x.font = `700 ${fs}px "Hanken Grotesk", sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
  testStrips.forEach((e, i) => {
    const cxs = (i + 0.5) * w / n, y = h - fs * 1.4, label = fmtEv(e);
    const tw = x.measureText(label).width + fs * 0.6;
    x.fillStyle = 'rgba(0,0,0,.72)'; x.fillRect(cxs - tw / 2, y - fs * 0.7, tw, fs * 1.4);
    x.fillStyle = '#fff'; x.fillText(label, cxs, y);
    if (i) { x.fillStyle = '#fff'; x.fillRect(Math.round(i * w / n) - 1, 0, 2, h); }
  });
}

function draw() {
  const r = photo.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
  if (!src) { ctx.clearRect(0, 0, view.width, view.height); return; }
  clamp(); drawTo(view, ctx, view.width, view.height);
}
// Au plus un dessin par image affichée, quel que soit le nombre d'événements (glisser, molette, curseurs)
let frame = 0;
function render() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); }
const ro = new ResizeObserver(render); ro.observe(photo);

function recenter() { zoom = 1; $('zoom').value = 1; cx = src.width / 2; cy = src.height / 2; syncLabels(); render(); }
function syncLabels() {
  $('zoomV').textContent = zoom.toFixed(1).replace('.', ',') + '×';
  $('evV').textContent = fmtEv(ev) + ' EV';
  const p = Math.round(contrast * 100);
  $('contrastV').textContent = (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + ' %';
}
function updateButtons() {
  const has = !!src;
  ['rotL', 'rotR', 'reset', 'zoom', 'ev', 'contrast'].forEach(id => $(id).disabled = !has);
  $('printBtn').disabled = $('dryBtn').disabled = $('testBtn').disabled = !has || busy;
  $('check').disabled = busy;
}

const isHeic = f => /image\/hei[cf]/i.test(f.type) || /\.hei[cf]$/i.test(f.name || '');

// HEIC (iPhone) : Chrome ne sait pas les lire, on les décode avec libheif (lib/, WebAssembly),
// chargé seulement la première fois qu'une photo HEIC est ouverte.
let heifReady = null;
function heif() {
  heifReady ||= (async () => {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'lib/libheif.js'; s.onload = res; s.onerror = () => rej(new Error('décodeur introuvable'));
      document.head.append(s);
    });
    const wasmBinary = await (await fetch('lib/libheif.wasm')).arrayBuffer();
    // libheif complète l'objet d'options qu'on lui passe et le signale prêt, parfois avant même
    // de rendre la main (le .wasm étant fourni) : on résout donc avec cet objet, pas avec son retour.
    return await new Promise((res, rej) => {
      const mod = { wasmBinary, onRuntimeInitialized: () => res(mod), onAbort: e => rej(new Error('décodeur : ' + e)) };
      libheif(mod);
    });
  })().catch(e => { heifReady = null; throw e; });
  return heifReady;
}
async function heicToBlob(file) {
  const m = await heif();
  const images = new m.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()));
  if (!images?.length) throw new Error('aucune image dans le fichier');
  const im = images[0], w = im.get_width(), h = im.get_height();
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'), data = x.createImageData(w, h);
  try {
    await new Promise((res, rej) => im.display(data, d => d ? res() : rej(new Error('décodage impossible'))));
  } finally { images.forEach(i => i.free?.()); }
  x.putImageData(data, 0, 0);
  return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.95));
}

async function load(file, name) {
  if (!file) return;
  name = name || file.name || 'image';
  if (isHeic(file)) {
    say('Conversion de la photo HEIC…');
    try { file = await heicToBlob(file); }
    catch (e) { return say('Impossible de lire cette photo HEIC (' + (e.message || e) + ').', 'err'); }
  }
  if (!file.type.startsWith('image/')) return say('Ce fichier n\'est pas une image.', 'err');
  const url = URL.createObjectURL(file), im = new Image();
  im.onload = () => {
    img = im; rot = 0; buildSrc(); recenter();
    $('empty').hidden = true;
    $('caption').textContent = name;
    updateButtons(); say('');
  };
  im.onerror = () => say('Impossible de lire cette image (format non pris en charge ?).', 'err');
  im.src = url;
}

$('file').addEventListener('change', e => { load(e.target.files[0]); e.target.value = ''; });
$('empty').addEventListener('click', () => $('file').click());
photo.addEventListener('dragover', e => { e.preventDefault(); photo.classList.add('over'); });
photo.addEventListener('dragleave', () => photo.classList.remove('over'));
photo.addEventListener('drop', e => { e.preventDefault(); photo.classList.remove('over'); load(e.dataTransfer.files[0]); });

let drag = null;
photo.addEventListener('pointerdown', e => {
  if (!src) return;
  drag = { x: e.clientX, y: e.clientY, cx, cy };
  photo.setPointerCapture(e.pointerId); photo.classList.add('drag');
});
photo.addEventListener('pointermove', e => {
  if (!drag) return;
  const k = OW / photo.clientWidth / scale();
  cx = drag.cx - (e.clientX - drag.x) * k; cy = drag.cy - (e.clientY - drag.y) * k;
  render();
});
const endDrag = () => { drag = null; photo.classList.remove('drag'); };
photo.addEventListener('pointerup', endDrag); photo.addEventListener('pointercancel', endDrag);
photo.addEventListener('wheel', e => {
  if (!src) return; e.preventDefault();
  zoom = Math.min(4, Math.max(1, zoom * Math.exp(-e.deltaY * 0.0015)));
  $('zoom').value = zoom; syncLabels(); render();
}, { passive: false });

$('zoom').addEventListener('input', e => { zoom = +e.target.value; syncLabels(); render(); });
try {
  const e = parseFloat(localStorage.getItem('instax-ev')); if (e >= -2.5 && e <= 1) { ev = e; $('ev').value = e; }
  const k = parseFloat(localStorage.getItem('instax-contrast')); if (k >= -0.3 && k <= 0.6) { contrast = k; $('contrast').value = k; }
} catch (e) {}
const save = () => { try { localStorage.setItem('instax-ev', ev); localStorage.setItem('instax-contrast', contrast); } catch (e) {} };
$('ev').addEventListener('input', e => { ev = +e.target.value; syncLabels(); render(); save(); });
$('contrast').addEventListener('input', e => { contrast = +e.target.value; syncLabels(); render(); save(); });
$('rotL').addEventListener('click', () => { rot--; buildSrc(); recenter(); });
$('rotR').addEventListener('click', () => { rot++; buildSrc(); recenter(); });
$('reset').addEventListener('click', recenter);

// Barre de progression : pct = null → attente sans durée connue (connexion, impression)
function showBar(text, pct) {
  const b = $('bar'); b.hidden = false; b.classList.toggle('wait', pct == null);
  $('barFill').style.width = (pct || 0) + '%';
  $('barText').textContent = text; $('barPct').textContent = pct == null ? '' : pct + ' %';
  if (pct == null) b.removeAttribute('aria-valuenow'); else b.setAttribute('aria-valuenow', pct);
}
function say(t, kind) { const m = $('msg'); m.textContent = t; m.className = 'msg' + (kind ? ' ' + kind : ''); }
function setStatus(kind, text) { $('dot').className = 'dot ' + kind; $('statusText').textContent = text; }
function showInfo(d) {
  $('sPhotos').textContent = d.photos + '/10';
  $('sBatt').textContent = d.battery + ' %';
  $('sSize').textContent = d.width + '×' + d.height;
}

async function call(fn) {
  busy = true; updateButtons();
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally { busy = false; updateButtons(); }
}

async function check(pick) {
  setStatus('busy', 'Connexion Bluetooth…');
  const d = await call(() => Printer.status({ pick }));
  if (d.ok) {
    printerOk = true; showInfo(d);
    setStatus('ok', d.photos ? 'Prête' : 'Connectée · cartouche vide');
  } else { printerOk = false; setStatus('err', 'Non trouvée'); say(d.error, 'err'); }
  return d;
}
$('check').addEventListener('click', e => { say(''); check(e.shiftKey); }); // Maj+clic : choisir une autre imprimante

function exportCanvas() {
  const c = document.createElement('canvas'); c.width = OW; c.height = OH;
  clamp(); drawTo(c, c.getContext('2d', { willReadFrequently: true }), OW, OH);
  return c;
}

async function send(real, strips) {
  if (!src || busy) return;
  testStrips = strips || null;
  const canvas = exportCanvas();
  testStrips = null;
  setStatus('busy', real ? 'Impression…' : 'Envoi d\'essai…');
  say(real ? 'Envoi de l\'image (environ 1 minute) puis impression… Ne touche pas à l\'imprimante.' : 'Envoi de l\'image sans imprimer (environ 1 minute)…');
  const started = Date.now();
  const progress = p => {
    const pct = Math.round(p * 100);
    if (p >= 1) return showBar(real ? 'Impression en cours…' : 'Finalisation…', null);
    const left = p > 0.05 ? Math.round((Date.now() - started) / 1000 * (1 - p) / p) : null;
    showBar('Envoi de l\'image' + (left != null ? ` · encore ~${left} s` : ''), pct);
    setStatus('busy', (real ? 'Impression… ' : 'Envoi d\'essai… ') + pct + ' %');
  };
  showBar('Connexion à l\'imprimante…', null);
  const d = await call(() => Printer.print(canvas, { real, option: film() === 'natural' ? 1 : 0, progress }));
  $('bar').hidden = true;
  if (d.ok) {
    showInfo(d); setStatus('ok', 'Prête');
    say(!real ? `Essai réussi : image transmise en ${d.sent_in} s, rien n'a été imprimé.`
      : strips ? `Tirage d'essai imprimé ✓ Attends qu'il soit développé (5 à 10 min), puis règle l'exposition sur la bande la plus juste : ${strips.map(fmtEv).join(' / ')} EV.`
      : `Imprimé ✓ (envoi en ${d.sent_in} s). La photo met quelques minutes à se révéler.`, 'ok');
  } else { setStatus('err', 'Erreur'); say(d.error, 'err'); }
}
$('printBtn').addEventListener('click', () => send(true));
$('dryBtn').addEventListener('click', () => send(false));
$('testBtn').addEventListener('click', () => {
  const strips = [0.5, 0, -0.5, -1].map(d => Math.round((ev + d) * 10) / 10);
  send(true, strips);
});

// Image choisie par clic droit > Imprimer avec Tirage : app.html#src=<adresse>&tone=bw|color
async function takeInbox() {
  const q = new URLSearchParams(location.hash.slice(1)), url = q.get('src'), tone = q.get('tone');
  if (!url) return;
  if (tone) { $(tone === 'bw' ? 'toneBw' : 'toneColor').checked = true; $('toneBw').dispatchEvent(new Event('change')); }
  history.replaceState(null, '', location.pathname);
  try {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    let blob = await r.blob();
    if (!blob.type.startsWith('image/')) blob = new Blob([blob], { type: /\.hei[cf](\?|$)/i.test(url) ? 'image/heic' : 'image/jpeg' });
    load(blob, 'Image du web');
  } catch (e) { say('Impossible de récupérer cette image (' + e.message + '). Enregistre-la puis choisis-la avec « Choisir… ».', 'err'); }
}
addEventListener('hashchange', takeInbox);

// Couleur / noir et blanc, mémorisé
try { if (localStorage.getItem('instax-bw') === '1') { bw = true; $('toneBw').checked = true; } } catch (e) {}
document.querySelectorAll('input[name=tone]').forEach(r => r.addEventListener('change', () => {
  bw = $('toneBw').checked; render();
  try { localStorage.setItem('instax-bw', bw ? '1' : '0'); } catch (e) {}
}));

// Rendu Rich / Natural, mémorisé
const film = () => document.querySelector('input[name=film]:checked').value;
try { const f = localStorage.getItem('instax-film'); if (f === 'natural') $('filmNatural').checked = true; } catch (e) {}
document.querySelectorAll('input[name=film]').forEach(r => r.addEventListener('change', () => { try { localStorage.setItem('instax-film', film()); } catch (e) {} }));

$('pickHint').hidden = !Printer.canChoose; // pas de choix d'imprimante via le serveur Python
syncLabels(); updateButtons(); takeInbox();
Printer.known().then(k => k ? check() : setStatus('', 'Clique sur « Vérifier la connexion » pour choisir l\'imprimante'));
}
