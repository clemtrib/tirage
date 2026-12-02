# Tirage — impression photo instantanée depuis l'ordinateur

Recadrer une photo et l'imprimer en Bluetooth sur une imprimante photo instantanée, depuis l'ordinateur.
Compatible avec l'**Instax Mini Link 3** de Fujifilm (seul modèle testé).

> Projet indépendant, non affilié à Fujifilm ni approuvé par Fujifilm.

Deux façons de s'en servir, avec **la même interface** :

| | Extension Chrome (recommandée) | Application Python (secours) |
|---|---|---|
| Où | `extension-autonome/` | `server.py` + `printer-http.js` |
| Bluetooth | Web Bluetooth de Chrome | `simplepyble` côté Python |
| Navigateurs | Chrome / Edge / Chromium | tous (page sur `http://127.0.0.1:8765`) |
| À lancer | rien | le serveur local (`instax`) |

## Fonctions

- Recadrage au format mini (600×800) : glisser pour cadrer, molette pour zoomer, rotation par 90°.
- Exposition et contraste (l'aperçu est volontairement sombre : la Link 3 imprime plus clair qu'à l'écran), couleur ou noir et blanc, rendu **Rich** ou **Natural**. Les réglages sont retenus.
- **Tirage d'essai** : 4 expositions côte à côte sur une seule photo, pour régler l'exposition.
- **Essai à vide** : envoie l'image sans imprimer (pour tester sans gâcher de film).
- Photos **HEIC** d'iPhone, décodées dans la page (libheif en WebAssembly).
- Extension : **clic droit sur une image › Imprimer avec Tirage › En couleur / En noir et blanc**.
- État de l'imprimante : photos restantes, batterie ; barre de progression pendant l'envoi (≈ 1 min).

## Extension Chrome

### Installer (mode développeur)

1. Ouvrir `chrome://extensions` et activer le **Mode développeur**.
2. **Charger l'extension non empaquetée** → choisir le dossier `extension-autonome/`.
3. Cliquer sur l'icône de l'extension pour ouvrir l'application, puis **Vérifier la connexion** et choisir l'imprimante (`INSTAX-…`). Chrome s'en souvient ensuite ; Maj+clic sur ce bouton pour en choisir une autre.

Sous Linux, si la page indique que le Bluetooth web n'est pas disponible : activer
`chrome://flags/#enable-experimental-web-platform-features` puis relancer Chrome.

Après une modification du code : bouton ↻ de l'extension dans `chrome://extensions`, puis recharger l'onglet.

### Empaqueter (pour le Chrome Web Store)

```bash
cd extension-autonome
zip -q -X -r ../tirage.zip manifest.json background.js app.html app.js printer.js icon*.png lib
```

## Application Python

### Installer

```bash
python3 -m venv venv
venv/bin/pip install -r requirements.txt
ln -s "$PWD/instax" ~/.local/bin/instax   # facultatif : commande « instax »
```

### Utiliser

```bash
instax            # démarre le serveur si besoin et ouvre http://127.0.0.1:8765
                  # (aussi : « Tirage » dans le menu des applications)
instax stop       # arrête le serveur
instax restart    # redémarre (après une modification de server.py)
instax run        # serveur au premier plan, avec les logs
```

L'adresse Bluetooth de l'imprimante est fixée dans `server.py` ; la changer avec la variable
d'environnement `INSTAX_ADDRESS` (et le port avec `INSTAX_PORT`).
Pour trouver l'adresse : `bluetoothctl devices | grep INSTAX`.

Le serveur n'écoute que sur `127.0.0.1` et exige l'en-tête `X-Instax` sur ses API, pour qu'un site web ne puisse pas lancer d'impression.

## Conseils d'impression

- Allumer l'imprimante **sur batterie** : branchée en USB, elle coupe son Bluetooth.
- Ne pas toucher l'imprimante pendant l'envoi.
- La photo met quelques minutes à se révéler.

## Organisation

```
extension-autonome/     interface partagée + extension Chrome
  app.html, app.js      interface (cadrage, réglages, impression)
  printer.js            pilote Web Bluetooth de la Link 3
  background.js         menu clic droit, ouverture de l'application
  lib/                  libheif (décodage HEIC), non modifiée
printer-http.js         pilote « serveur » : même interface que printer.js, via server.py
server.py               serveur local Python (Bluetooth via simplepyble)
lib/                    InstaxBLE (protocole Bluetooth Instax), base de server.py
instax                  lanceur du serveur
debug_send.py           diagnostic : envoi chronométré sans impression
```

## Crédits et licences

- Protocole Bluetooth : [InstaxBLE](https://github.com/javl/InstaxBLE) de Jasper van Loenen, licence MIT (`lib/LICENSE.md`). `printer.js` en est une adaptation en JavaScript.
- Paramètres propres à la Link 3 (taille max du JPEG, découpage, délais) : d'après le projet [InstantLink](https://github.com/wu-hongjun/InstantLink).
- Décodage HEIC : [libheif](https://github.com/strukturag/libheif) via [libheif-js](https://www.npmjs.com/package/libheif-js) 1.23.5, licence LGPL-3.0 (`extension-autonome/lib/`).

Projet non officiel, sans lien avec Fujifilm. « Instax » et « Instax Mini Link » sont des marques de Fujifilm, citées uniquement pour indiquer la compatibilité.
