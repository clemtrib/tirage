// Pilote « serveur local » : même interface que extension-autonome/printer.js (Web Bluetooth),
// mais l'impression passe par server.py. Servi à la place de printer.js par le serveur Python.
'use strict';
const Printer = (() => {
  class PrinterError extends Error {}
  const HEADERS = { 'X-Instax': '1' };
  const OFFLINE = "Le serveur local ne répond pas. Relance « Tirage » depuis le menu des applications (ou « instax » dans un terminal).";

  async function api(url, opts = {}) {
    let r;
    try {
      r = await fetch(url, { ...opts, headers: { ...HEADERS, ...opts.headers } });
    } catch (e) { throw new PrinterError(OFFLINE); }
    const d = await r.json().catch(() => ({ ok: false, error: 'Réponse invalide du serveur (HTTP ' + r.status + ').' }));
    if (!d.ok) throw new PrinterError(d.error || 'Erreur du serveur.');
    return d;
  }

  // canvas : image 600×800 déjà cadrée et réglée. option : 0 = Rich, 1 = Natural
  async function print(canvas, { real, option = 0, progress } = {}) {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.95));
    // Le serveur ne renvoie sa réponse qu'à la fin : on suit l'avancement à côté
    let done = false;
    const poll = (async () => {
      while (!done) {
        await new Promise(r => setTimeout(r, 500));
        try {
          const p = (await api('/api/progress')).value;
          if (!done && p != null) progress?.(p);
        } catch (e) {}
      }
    })();
    try {
      const d = await api('/api/print?mode=' + (real ? 'real' : 'dry') + '&film=' + (option ? 'natural' : 'rich'),
        { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      return { ...d, sent_in: String(d.sent_in).replace('.', ',') };
    } finally { done = true; await poll; }
  }

  const status = () => api('/api/status');
  const known = async () => true; // l'adresse de l'imprimante est fixée côté serveur
  return { print, status, known, PrinterError, canChoose: false };
})();
