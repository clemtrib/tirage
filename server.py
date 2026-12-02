#!/usr/bin/env python3
"""Serveur local pour imprimer sur l'Instax Mini Link 3 depuis le navigateur.

L'interface est celle de l'extension Chrome (extension-autonome/), servie telle quelle ;
seul /printer.js est remplacé par printer-http.js, qui passe par ce serveur au lieu du
Bluetooth web. Utile en secours, ou dans un navigateur sans Bluetooth web (Firefox).

Lance : ./instax   (ou venv/bin/python server.py)
Puis ouvre http://127.0.0.1:8765
"""
import json
import os
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'lib'))
from InstaxBLE import InstaxBLE  # noqa: E402
from Types import EventType  # noqa: E402
from PIL import Image, ImageOps  # noqa: E402

ADDRESS = os.environ.get('INSTAX_ADDRESS', 'FA:AB:BC:8F:15:01')  # INSTAX-71740295(BLE)
PORT = int(os.environ.get('INSTAX_PORT', '8765'))
ble_lock = threading.Lock()
MAX_IMAGE = 20_000_000
progress = {'value': None}  # avancement de l'envoi en cours (0 à 1), lu par la page

# Interface partagée avec l'extension : chemin servi -> (fichier, type)
UI = os.path.join(HERE, 'extension-autonome')
STATIC = {
    '/': (os.path.join(UI, 'app.html'), 'text/html; charset=utf-8'),
    '/app.js': (os.path.join(UI, 'app.js'), 'text/javascript; charset=utf-8'),
    '/printer.js': (os.path.join(HERE, 'printer-http.js'), 'text/javascript; charset=utf-8'),
    '/lib/libheif.js': (os.path.join(UI, 'lib', 'libheif.js'), 'text/javascript; charset=utf-8'),
    '/lib/libheif.wasm': (os.path.join(UI, 'lib', 'libheif.wasm'), 'application/wasm'),
    '/favicon.ico': (os.path.join(UI, 'icon32.png'), 'image/png'),
}

# Paramètres propres à l'Instax Mini Link 3 (modèle FI033), d'après le projet InstantLink
# (github.com/wu-hongjun/InstantLink, crates/instantlink-core/src/models.rs)
LINK3 = {
    'size': (600, 800),
    # InstantLink annonce 55 000 o, mais un JPEG de 53 136 o a été refusé (code 133 au
    # paquet 56) alors que 52 769 o est passé : on vise 50 000 o, puis 42 000 o en secours.
    'max_jpeg': (50_000, 42_000),
    'chunk': 900,
    'flip_vertical': True,     # la Link 3 attend l'image retournée de haut en bas…
    'flip_horizontal': True,   # … et de gauche à droite (sinon le tirage sort en miroir)
    'packet_delay': 0.075,   # pause entre paquets de données
    'pre_print_delay': 1.0,  # pause entre la fin de l'envoi et la commande d'impression
    'success': (0, 16),      # codes de statut considérés comme un succès
}
STATUS_ERRORS = {
    178: 'Plus de film dans la cartouche.',
    179: "Le capot de l'imprimante est ouvert.",
    180: 'Batterie trop faible pour imprimer.',
    181: "L'imprimante est occupée (impression en cours ?).",
}
TOO_BIG = 133  # refus en cours de transfert : image trop lourde pour la mémoire de l'imprimante


class ImageTooBig(Exception):
    pass


class PrinterError(Exception):
    pass


class LinuxSafeInstax(InstaxBLE):
    """La lib d'origine envoie le paquet suivant depuis le callback de notification BLE.
    Sous Linux (BlueZ/D-Bus), écrire depuis ce callback bloque l'adaptateur
    ("D-Bus call timed out") : on désactive cet envoi, send_image() s'en charge."""

    def handle_image_packet_queue(self):
        pass

    def parse_printer_response(self, event, packet):
        self.lastEvent, self.lastPayload = event, bytes(packet[6:-1])
        super().parse_printer_response(event, packet)

    def command(self, event, payload=b'', timeout=10):
        """Envoie une commande, attend la réponse et renvoie son code de statut."""
        self.lastEvent = self.lastPayload = None
        self.send_packet(self.create_packet(event, payload))
        wait_response(self, timeout)
        if self.lastEvent != event:
            raise PrinterError(f"Réponse inattendue de l'imprimante ({self.lastEvent} au lieu de {event.name}).")
        return self.lastPayload[0] if self.lastPayload else 0

    def send_packet(self, packet, timeout=10):
        """Remplace l'envoi de la lib : écriture AVEC accusé (write_request).
        En write_command (sans accusé), la file BlueZ sature au bout de quelques
        paquets d'image et l'écriture se bloque ("D-Bus call timed out")."""
        end = time.time() + timeout
        while self.waitingForResponse and not self.cancelled:
            if time.time() > end:
                raise PrinterError("L'imprimante ne répond plus.")
            time.sleep(0.02)
        self.waitingForResponse = True
        for i in range(0, len(packet), 182):
            self.peripheral.write_request(self.serviceUUID, self.writeCharUUID, bytes(packet[i:i + 182]))


def with_printer(action):
    """Connecte l'imprimante, exécute action(instax), puis déconnecte."""
    if not ble_lock.acquire(blocking=False):
        raise PrinterError("L'imprimante est déjà occupée.")
    instax = None
    try:
        try:
            instax = LinuxSafeInstax(device_address=ADDRESS, verbose=True)
        except SystemExit:
            raise PrinterError('Aucun adaptateur Bluetooth actif sur ce PC.')
        try:
            instax.connect(timeout=16)
        except Exception as e:
            raise PrinterError(f'Connexion Bluetooth ratée ({e}). Réessaie dans quelques secondes.')
        if not (instax.peripheral and instax.peripheral.is_connected()):
            raise PrinterError("Imprimante introuvable. Allume-la, sur batterie : "
                               "branchée en USB au PC, elle coupe son Bluetooth.")
        return action(instax)
    finally:
        if instax:
            try:
                instax.disconnect()
            except Exception:
                pass
        ble_lock.release()


def printer_info(instax):
    return {
        'battery': instax.batteryPercentage,
        'photos': instax.photosLeft,
        'charging': bool(instax.isCharging),
        'width': instax.imageSize[0],
        'height': instax.imageSize[1],
    }


def wait_response(instax, timeout=10):
    """Attend la réponse de l'imprimante au dernier paquet envoyé."""
    end = time.time() + timeout
    while instax.waitingForResponse:
        if time.time() > end:
            raise PrinterError("L'imprimante ne répond plus pendant l'envoi.")
        time.sleep(0.02)


def link3_jpeg(data, max_bytes):
    """Prépare le JPEG au format attendu par la Link 3 : 600x800, retourné (haut/bas et gauche/droite), <= max_bytes."""
    img = ImageOps.exif_transpose(Image.open(BytesIO(data))).convert('RGB')
    if img.size != LINK3['size']:
        img = ImageOps.fit(img, LINK3['size'], Image.Resampling.LANCZOS)
    if LINK3['flip_vertical']:
        img = img.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    if LINK3['flip_horizontal']:
        img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    for quality in list(range(95, 19, -5)) + [15, 10, 5]:
        buf = BytesIO()
        img.save(buf, format='JPEG', quality=quality)  # JPEG baseline, sans EXIF
        if buf.tell() <= max_bytes:
            return buf.getvalue(), quality
    raise PrinterError(f'Image impossible à compresser sous {max_bytes // 1000} Ko.')


def check(status, step):
    if status == TOO_BIG and step.startswith('paquet'):
        raise ImageTooBig(step)
    if status == TOO_BIG:
        raise PrinterError("L'imprimante est bloquée (code 133). Éteins-la puis rallume-la, "
                           "puis clique sur « Vérifier la connexion ».")
    if status not in LINK3['success']:
        raise PrinterError(STATUS_ERRORS.get(status, f"L'imprimante a refusé l'étape « {step} » (code {status})."))


def send_image(instax, data, real, print_option=0):
    """Séquence d'impression Link 3. print_option : 0 = Rich (vif), 1 = Natural."""
    if instax.photosLeft == 0:
        raise PrinterError('Plus de photos dans la cartouche (ou pas de cartouche).')
    try:  # copie de la dernière image reçue, pour diagnostic
        with open(os.path.join(HERE, 'last_print.jpg'), 'wb') as f:
            f.write(data)
    except OSError:
        pass
    limits = LINK3['max_jpeg']
    for attempt, limit in enumerate(limits):
        try:
            return transfer_and_print(instax, data, real, print_option, limit)
        except ImageTooBig as e:
            sys.stderr.write(f'[instax] refus code {TOO_BIG} au {e} avec limite {limit} o\n')
            if attempt == len(limits) - 1:
                raise PrinterError(f"L'imprimante a refusé l'image ({e}, code {TOO_BIG}) même compressée à "
                                   f"{limit // 1000} Ko.")
            time.sleep(2)


def transfer_and_print(instax, data, real, print_option, limit):
    jpeg, quality = link3_jpeg(data, limit)
    chunk = LINK3['chunk']
    chunks = [jpeg[i:i + chunk] for i in range(0, len(jpeg), chunk)]
    chunks[-1] = chunks[-1].ljust(chunk, b'\x00')
    start = time.time()
    log = lambda m: sys.stderr.write(f'[instax] {time.time() - start:5.1f}s {m}\n')
    log(f'JPEG {len(jpeg)} octets (qualité {quality}), {len(chunks)} paquets, '
        f'mode={"Natural" if print_option else "Rich"}, impression={real}')
    try:
        check(instax.command(EventType.PRINT_IMAGE_DOWNLOAD_START,
                             bytes([0x02, print_option, 0, 0]) + len(jpeg).to_bytes(4, 'big')), 'début')
        for i, c in enumerate(chunks):
            check(instax.command(EventType.PRINT_IMAGE_DOWNLOAD_DATA, i.to_bytes(4, 'big') + c), f'paquet {i}')
            progress['value'] = (i + 1) / len(chunks)
            time.sleep(LINK3['packet_delay'])
        check(instax.command(EventType.PRINT_IMAGE_DOWNLOAD_END), 'fin du transfert')
        log('image transmise')
    except Exception:
        try:
            instax.waitingForResponse = False
            instax.send_packet(instax.create_packet(EventType.PRINT_IMAGE_DOWNLOAD_CANCEL))
        except Exception:
            pass
        raise
    photos_before = instax.photosLeft
    if real:
        time.sleep(LINK3['pre_print_delay'])
        status = instax.command(EventType.PRINT_IMAGE, timeout=30)
        log(f'commande d\'impression : statut {status}')
        check(status, 'impression')
        # L'imprimante coupe souvent la connexion d'elle-même après l'impression.
        end = time.time() + 15
        while time.time() < end and instax.peripheral.is_connected():
            time.sleep(0.5)
        instax.photosLeft = max(0, photos_before - 1)
    info = printer_info(instax)
    info['sent_in'] = round(time.time() - start, 1)
    return info


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write('[http] ' + fmt % args + '\n')

    def reply(self, code, body, ctype='application/json; charset=utf-8'):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def run(self, fn):
        try:
            self.reply(200, {'ok': True, **with_printer(fn)})
        except PrinterError as e:
            self.reply(200, {'ok': False, 'error': str(e)})
        except Exception as e:
            self.reply(500, {'ok': False, 'error': f'{type(e).__name__}: {e}'})

    def trusted(self):
        """Les API exigent l'en-tête X-Instax : un site web ordinaire ne peut pas l'envoyer
        sans requête CORS préalable (que ce serveur refuse), donc il ne peut pas imprimer."""
        if self.headers.get('X-Instax') == '1':
            return True
        self.reply(403, {'ok': False, 'error': 'requête refusée'})
        return False

    def read_body(self):
        length = int(self.headers.get('Content-Length', 0))
        if not 0 < length < MAX_IMAGE:
            self.reply(400, {'ok': False, 'error': 'image manquante ou trop grosse'})
            return None
        return self.rfile.read(length)

    def do_GET(self):
        path = urlparse(self.path).path
        if path in STATIC:
            file, ctype = STATIC[path]
            with open(file, 'rb') as f:
                self.reply(200, f.read(), ctype)
        elif not path.startswith('/api/'):
            self.reply(404, {'ok': False, 'error': 'not found'})
        elif not self.trusted():
            return
        elif path == '/api/status':
            self.run(printer_info)
        elif path == '/api/progress':
            self.reply(200, {'ok': True, 'value': progress['value']})
        else:
            self.reply(404, {'ok': False, 'error': 'not found'})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != '/api/print':
            return self.reply(404, {'ok': False, 'error': 'not found'})
        if not self.trusted():
            return
        body = self.read_body()
        if body is None:
            return
        query = parse_qs(url.query)
        real = query.get('mode', ['dry'])[0] == 'real'
        option = 1 if query.get('film', ['rich'])[0] == 'natural' else 0  # 0 = Rich, 1 = Natural
        progress['value'] = None
        try:
            self.run(lambda instax: send_image(instax, body, real, option))
        finally:
            progress['value'] = None


def main():
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    url = f'http://127.0.0.1:{PORT}'
    print(f'Tirage prêt sur {url}  (Ctrl+C pour arrêter)')
    if '--no-browser' not in sys.argv:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
