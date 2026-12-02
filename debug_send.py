"""Diagnostic : envoi pas à pas d'une image (sans impression) avec chronométrage."""
import sys
import time
import traceback
from io import BytesIO

sys.path.insert(0, __file__.rsplit('/', 1)[0])
import server  # noqa: E402

t0 = time.time()
def log(msg):
    print(f'{time.time() - t0:6.2f}s  {msg}', flush=True)

instax = server.LinuxSafeInstax(device_address=server.ADDRESS, verbose=False, quiet=False)
try:
    log('connexion…')
    instax.connect(timeout=16)
    log(f'connecté={instax.peripheral.is_connected()} photos={instax.photosLeft} mtu={instax.peripheral.mtu()}')
    instax.print_image(BytesIO(open(sys.argv[1], 'rb').read()))
    total = len(instax.packetsForPrinting) + 1
    log(f'paquet 1/{total} envoyé (chunk={instax.chunkSize} o)')
    n = 1
    while instax.packetsForPrinting:
        server.wait_response(instax)
        pkt = instax.packetsForPrinting.pop(0)
        n += 1
        a = time.time()
        instax.send_packet(pkt)
        if n <= 3 or n % 10 == 0 or not instax.packetsForPrinting:
            log(f'paquet {n}/{total} envoyé ({len(pkt)} o, écriture {time.time() - a:.2f}s)')
    server.wait_response(instax)
    log('TERMINÉ : image transmise')
except Exception:
    log('ERREUR')
    traceback.print_exc()
finally:
    try:
        instax.disconnect()
    except Exception as e:
        log(f'déconnexion : {e}')
