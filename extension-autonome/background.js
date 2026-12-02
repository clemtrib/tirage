// Tout se passe dans app.html (page de l'extension) : le Bluetooth web n'est pas disponible ici.
const APP = chrome.runtime.getURL('app.html');

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'instax', title: 'Imprimer avec Tirage', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'instax-color', parentId: 'instax', title: 'En couleur', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'instax-bw', parentId: 'instax', title: 'En noir et blanc', contexts: ['image'] });
  });
});

// Ouvre l'application (en réutilisant l'onglet s'il est déjà ouvert)
async function openApp(hash = '') {
  // (les motifs d'URL de tabs.query n'acceptent pas chrome-extension://, on filtre à la main)
  const tab = (await chrome.tabs.query({})).find(t => (t.url || '').startsWith(APP));
  const url = APP + hash;
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true, url });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

chrome.contextMenus.onClicked.addListener(info => {
  const tone = { 'instax-color': 'color', 'instax-bw': 'bw' }[info.menuItemId];
  if (tone) openApp('#' + new URLSearchParams({ src: info.srcUrl, tone, t: Date.now() }));
});

chrome.action.onClicked.addListener(() => openApp());
