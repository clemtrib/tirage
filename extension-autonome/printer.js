// Pilote Web Bluetooth de l'Instax Mini Link 3 (portage de server.py + lib/InstaxBLE.py)
'use strict';
const Printer = (() => {
  const SERVICE = '70954782-2d83-473d-9e5f-81e1d02d5273';
  const WRITE = '70954783-2d83-473d-9e5f-81e1d02d5273';
  const NOTIFY = '70954784-2d83-473d-9e5f-81e1d02d5273';

  const EV = {
    INFO: [0, 2],
    DL_START: [16, 0], DL_DATA: [16, 1], DL_END: [16, 2], DL_CANCEL: [16, 3],
    PRINT: [16, 128],
  };
  // Paramètres propres à la Link 3 (d'après le projet InstantLink, voir server.py)
  const LINK3 = {
    w: 600, h: 800,
    maxJpeg: [50000, 42000], // 53 136 o refusé, 52 769 o accepté : on vise 50 000, puis 42 000 en secours
    chunk: 900,
    packetDelay: 75,     // ms entre paquets de données
    prePrintDelay: 1000, // ms entre la fin de l'envoi et l'ordre d'impression
    success: [0, 16],
  };
  const STATUS_ERRORS = {
    178: 'Plus de film dans la cartouche.',
    179: "Le capot de l'imprimante est ouvert.",
    180: 'Batterie trop faible pour imprimer.',
    181: "L'imprimante est occupée (impression en cours ?).",
  };
  const TOO_BIG = 133;

  class PrinterError extends Error {}
  class ImageTooBig extends Error {}

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const withTimeout = (p, ms, msg) => Promise.race([p, sleep(ms).then(() => { throw new PrinterError(msg); })]);
  const NAMES = { '0,2': 'infos', '16,0': 'début', '16,1': 'paquet', '16,2': 'fin du transfert', '16,3': 'annulation', '16,128': 'impression' };
  const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

  function packet([op1, op2], payload = []) {
    const len = 7 + payload.length;
    const p = new Uint8Array(len);
    p.set([0x41, 0x62, len >> 8, len & 255, op1, op2]); // 'Ab' = client vers imprimante
    p.set(payload, 6);
    let sum = 0;
    for (let i = 0; i < len - 1; i++) sum += p[i];
    p[len - 1] = (255 - (sum & 255)) & 255;
    return p;
  }

  let device = null, busy = false;

  // Imprimante déjà autorisée (pour éviter de la rechoisir à chaque fois)
  async function knownDevice() {
    if (device) return device;
    if (!navigator.bluetooth?.getDevices) return null;
    const list = await navigator.bluetooth.getDevices();
    return (device = list.find(d => (d.name || '').startsWith('INSTAX')) || null);
  }

  // Doit être appelé pendant un clic (exigence de Chrome)
  async function choose() {
    if (!navigator.bluetooth) throw new PrinterError(
      "Le Bluetooth web n'est pas disponible dans ce Chrome. Sous Linux, active chrome://flags/#enable-experimental-web-platform-features puis relance Chrome.");
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'INSTAX' }], optionalServices: [SERVICE] });
    } catch (e) {
      if (e.name === 'NotFoundError') throw new PrinterError("Aucune imprimante choisie. Allume-la (sur batterie) puis réessaie.");
      throw new PrinterError(e.message);
    }
    return device;
  }

  // Une session = connexion, lecture des infos, action, déconnexion (comme with_printer() côté Python)
  async function session(action, { pick = false } = {}) {
    if (busy) throw new PrinterError("L'imprimante est déjà occupée.");
    busy = true;
    let gatt = null, conn = null;
    try {
      const dev = pick ? await choose() : (await knownDevice()) || await choose();
      gatt = await withTimeout(dev.gatt.connect(), 20000,
        "Imprimante introuvable. Allume-la, sur batterie : branchée en USB au PC, elle coupe son Bluetooth.");
      const service = await gatt.getPrimaryService(SERVICE);
      const tx = await service.getCharacteristic(WRITE);
      const rx = await service.getCharacteristic(NOTIFY);
      conn = new Connection(dev, tx, rx);
      await conn.start();
      await conn.readInfo();
      return await action(conn);
    } catch (e) {
      if (e instanceof PrinterError) throw e;
      throw new PrinterError('Connexion Bluetooth ratée (' + e.message + '). Réessaie dans quelques secondes.');
    } finally {
      try { conn?.stop(); } catch (e) {}
      try { gatt?.disconnect(); } catch (e) {}
      busy = false;
    }
  }

  class Connection {
    constructor(dev, tx, rx) {
      this.dev = dev; this.tx = tx; this.rx = rx;
      this.buf = new Uint8Array(0); this.waiter = null;
      this.info = { photos: 0, battery: 0, charging: false, width: 0, height: 0 };
    }
    async start() {
      // Chrome réutilise le même objet caractéristique d'une connexion à l'autre :
      // on retire l'écouteur à la fin (stop), sinon une ancienne session intercepte les réponses.
      this.listener = e => {
        const v = e.target.value;
        this.onData(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
      };
      this.rx.addEventListener('characteristicvaluechanged', this.listener);
      // Sous Linux, Chrome peut hériter d'un abonnement resté actif d'une session précédente et
      // ne plus relayer les réponses : on le coupe puis on se réabonne, et on laisse le temps
      // à l'abonnement de s'établir avant la première commande.
      try { await this.rx.stopNotifications(); } catch (e) {}
      await this.rx.startNotifications();
      await sleep(500);
    }
    stop() {
      this.rx.removeEventListener('characteristicvaluechanged', this.listener);
      this.waiter = null;
    }
    // Réassemble les réponses (« aB » + longueur) même si elles arrivent en morceaux
    onData(chunk) {
      const b = new Uint8Array(this.buf.length + chunk.length);
      b.set(this.buf); b.set(chunk, this.buf.length); this.buf = b;
      while (this.buf.length >= 4) {
        const len = (this.buf[2] << 8) | this.buf[3];
        if (len < 7 || this.buf[0] !== 0x61 || this.buf[1] !== 0x42) { this.buf = new Uint8Array(0); return; }
        if (this.buf.length < len) return;
        const p = this.buf.slice(0, len); this.buf = this.buf.slice(len);
        if (p.reduce((s, v) => s + v, 0) % 256 !== 255) continue; // somme de contrôle invalide
        this.onPacket(p);
      }
    }
    onPacket(p) {
      const op = [p[4], p[5]], payload = p.slice(6, -1);
      if (op[0] === 0 && op[1] === 2) this.parseInfo(p);
      const w = this.waiter;
      if (w && w.op[0] === op[0] && w.op[1] === op[1]) { this.waiter = null; w.resolve(payload); }
    }
    parseInfo(p) {
      const type = p[7], i = this.info;
      if (type === 0) { i.width = (p[8] << 8) | p[9]; i.height = (p[10] << 8) | p[11]; }
      else if (type === 1) { i.battery = p[9]; }
      else if (type === 2) { i.photos = p[8] & 15; i.charging = !!(p[8] & 128); }
    }
    async write(pkt) {
      for (let i = 0; i < pkt.length; i += 182) await this.tx.writeValueWithResponse(pkt.slice(i, i + 182));
    }
    // Envoie une commande, attend la réponse correspondante et renvoie son code de statut
    async command(op, payload = [], timeout = 10000) {
      const step = NAMES[op] + (op[1] === 1 ? ' ' + ((payload[0] << 24 | payload[1] << 16 | payload[2] << 8 | payload[3]) >>> 0)
        : op[0] === 0 ? ' ' + payload[0] : '');
      // L'attente est armée AVANT l'écriture (la réponse peut arriver pendant), mais le délai
      // ne démarre qu'APRÈS : sous Linux, l'écriture elle-même peut prendre plusieurs secondes.
      let fail, timer;
      const answer = new Promise((resolve, reject) => { this.waiter = { op, resolve }; fail = reject; });
      const pkt = packet(op, payload);
      try {
        await this.write(pkt);
        timer = setTimeout(() => {
          this.waiter = null;
          fail(new PrinterError(`L'imprimante ne répond plus (étape « ${step} »).`));
        }, timeout);
        var p = await answer;
      } finally { clearTimeout(timer); }
      return p.length ? p[0] : 0;
    }
    async readInfo() {
      for (const t of [0, 1, 2]) await this.command(EV.INFO, [t]);
      if (this.info.width && (this.info.width !== LINK3.w || this.info.height !== LINK3.h))
        throw new PrinterError(`Format ${this.info.width}×${this.info.height} non géré : cette extension est faite pour l'Instax Mini Link 3.`);
    }
  }

  // JPEG au format attendu par la Link 3 : 600×800, retourné dans les deux sens, <= maxBytes
  async function link3Jpeg(canvas, maxBytes) {
    const c = document.createElement('canvas'); c.width = LINK3.w; c.height = LINK3.h;
    const x = c.getContext('2d');
    // La Link 3 attend l'image retournée de haut en bas ET de gauche à droite (sinon tirage en miroir)
    x.translate(LINK3.w, LINK3.h); x.scale(-1, -1);
    x.imageSmoothingQuality = 'high';
    x.drawImage(canvas, 0, 0, LINK3.w, LINK3.h);
    for (let q = 95; q >= 5; q -= 5) {
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q / 100));
      if (blob.size <= maxBytes) return { jpeg: new Uint8Array(await blob.arrayBuffer()), quality: q };
    }
    throw new PrinterError(`Image impossible à compresser sous ${maxBytes / 1000} Ko.`);
  }

  function check(status, step) {
    if (status === TOO_BIG && step.startsWith('paquet')) throw new ImageTooBig(step);
    if (status === TOO_BIG) throw new PrinterError("L'imprimante est bloquée (code 133). Éteins-la puis rallume-la, puis clique sur « Vérifier la connexion ».");
    if (!LINK3.success.includes(status))
      throw new PrinterError(STATUS_ERRORS[status] || `L'imprimante a refusé l'étape « ${step} » (code ${status}).`);
  }

  async function transfer(conn, canvas, real, option, limit, progress) {
    const { jpeg } = await link3Jpeg(canvas, limit);
    const n = Math.ceil(jpeg.length / LINK3.chunk);
    try {
      check(await conn.command(EV.DL_START, [0x02, option, 0, 0, ...u32(jpeg.length)]), 'début');
      for (let i = 0; i < n; i++) {
        const chunk = new Uint8Array(4 + LINK3.chunk); // dernier paquet complété par des zéros
        chunk.set(u32(i)); chunk.set(jpeg.subarray(i * LINK3.chunk, (i + 1) * LINK3.chunk), 4);
        check(await conn.command(EV.DL_DATA, chunk), 'paquet ' + i);
        progress?.((i + 1) / n);
        await sleep(LINK3.packetDelay);
      }
      check(await conn.command(EV.DL_END), 'fin du transfert');
    } catch (e) {
      try { conn.waiter = null; await conn.write(packet(EV.DL_CANCEL)); } catch (_) {}
      throw e;
    }
    if (real) {
      const before = conn.info.photos;
      await sleep(LINK3.prePrintDelay);
      check(await conn.command(EV.PRINT, [], 30000), 'impression');
      conn.info.photos = Math.max(0, before - 1);
      // L'imprimante coupe souvent la connexion d'elle-même après l'impression
      const end = Date.now() + 15000;
      while (Date.now() < end && conn.dev.gatt.connected) await sleep(500);
    }
  }

  // canvas : image 600×800 déjà cadrée et réglée. option : 0 = Rich, 1 = Natural
  async function print(canvas, { real, option = 0, progress } = {}) {
    return session(async conn => {
      if (conn.info.photos === 0) throw new PrinterError('Plus de photos dans la cartouche (ou pas de cartouche).');
      const start = Date.now();
      for (let a = 0; a < LINK3.maxJpeg.length; a++) {
        try {
          await transfer(conn, canvas, real, option, LINK3.maxJpeg[a], progress);
          return { ...conn.info, sent_in: ((Date.now() - start) / 1000).toFixed(1).replace('.', ',') };
        } catch (e) {
          if (!(e instanceof ImageTooBig)) throw e;
          if (a === LINK3.maxJpeg.length - 1)
            throw new PrinterError(`L'imprimante a refusé l'image (${e.message}, code ${TOO_BIG}) même compressée à ${LINK3.maxJpeg[a] / 1000} Ko.`);
          await sleep(2000);
        }
      }
    });
  }

  const status = opts => session(async conn => ({ ...conn.info }), opts);
  const known = async () => !!(await knownDevice().catch(() => null));

  return { print, status, known, PrinterError, canChoose: true };
})();
