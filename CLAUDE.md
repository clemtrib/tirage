# CLAUDE.md

**Tirage** : impression photo instantanée depuis l'ordinateur, compatible Instax Mini Link 3. Voir README.md pour l'usage. Projet en français (UI, messages, commentaires).

## Nom et marque

- Le nom affiché est **Tirage**. Ne jamais utiliser « Instax », « Link », « Fujifilm » (ni leurs logos ou visuels) dans un nom, titre, icône ou menu : uniquement en mention descriptive de compatibilité (« compatible avec l'Instax Mini Link 3 ») et avec « non affilié à Fujifilm ».
- Restent « instax » à usage technique interne : la commande `instax`, l'en-tête `X-Instax`, les clés `localStorage` `instax-*` (les renommer ferait perdre les réglages), `INSTAX_ADDRESS`, le filtre Bluetooth `INSTAX` (nom réel de l'appareil), la lib `InstaxBLE`.
- Description du manifest : 132 caractères maximum (limite du Chrome Web Store).

## Architecture

- **Une seule interface** : `extension-autonome/app.html` + `app.js`. Elle n'appelle l'imprimante que via l'objet global `Printer` (`print`, `status`, `known`, `PrinterError`, `canChoose`).
- **Deux pilotes interchangeables** fournissant `Printer` :
  - `extension-autonome/printer.js` : Web Bluetooth (extension Chrome).
  - `printer-http.js` : appels à `server.py`. Le serveur le sert **sous le chemin `/printer.js`** et sert les fichiers de `extension-autonome/` (table `STATIC` dans `server.py`).
- Toute modif de l'interface vaut pour les deux ; toute modif du protocole doit être faite **dans `printer.js` ET `server.py`**.
- `background.js` (service worker) : menu clic droit, ouvre `app.html#src=<url>&tone=bw|color`. Le Bluetooth web n'est pas disponible dans le service worker : tout se passe dans la page.

## Protocole Link 3 (ne pas changer sans test réel)

- Image 600×800, JPEG ≤ 50 000 o (puis 42 000 o si l'imprimante répond 133 en cours de transfert), paquets de 900 o, 75 ms entre paquets, 1 s avant l'ordre d'impression. Codes de succès : 0 et 16.
- L'image envoyée est **retournée dans les deux sens** (rotation 180°) ; sinon le tirage sort en miroir.
- Écritures BLE par morceaux de 182 o, **avec accusé** (write with response). Une commande à la fois : on attend la réponse (notification) avant la suivante.
- Linux + Chrome : il faut `stopNotifications()` puis `startNotifications()` et ~500 ms de pause avant la 1re commande, sinon Chrome ne relaie pas les notifications (l'imprimante répond pourtant). Le délai de réponse ne démarre qu'après la fin de l'écriture.
- Linux + Python : ne pas écrire depuis le callback de notification (BlueZ se bloque) → `LinuxSafeInstax` dans `server.py`.

## Contraintes

- Extension MV3 : pas de script inline (CSP) ; `'wasm-unsafe-eval'` est requis pour libheif. Pas de ressource distante (polices comprises).
- `extension-autonome/lib/` (libheif) est une dépendance tierce **non modifiée** ; ne pas l'éditer.
- Ne jamais lancer une impression réelle sans accord : tester avec l'**essai à vide** (`real: false` / `mode=dry`). Une vérification de connexion utilise le Bluetooth de l'imprimante.
- Après modif de `server.py` : `./instax restart`. Après modif de l'extension : régénérer `tirage.zip` (commande dans README).
- Adresse de l'imprimante côté Python : `INSTAX_ADDRESS` (défaut dans `server.py`).

## Vérifications utiles

- Pas de Node : contrôler la syntaxe JS via Chrome headless (`google-chrome --headless=new --dump-dom` sur une page qui fait `new Function(source)`).
- `python3 -c "import ast; ast.parse(open('server.py').read())"` pour server.py.
