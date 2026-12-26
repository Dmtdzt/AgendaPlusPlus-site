// Envois en attente, gardés sur le téléphone (IndexedDB) jusqu'à ce que Drive les ait reçus. Un envoi
// survit ainsi à une coupure d'Internet, à la reconnexion à Google et à la fermeture de la page.

let base;

function ouvrir() {
  base ??= new Promise((ok, echec) => {
    const r = indexedDB.open('agendaplusplus-famille', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('envois', { keyPath: 'cle', autoIncrement: true });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { base = undefined; echec(r.error); };
  });
  return base;
}

async function operation(mode, action) {
  const db = await ouvrir();
  return new Promise((ok, echec) => {
    const t = db.transaction('envois', mode);
    const r = action(t.objectStore('envois'));
    t.oncomplete = () => ok(r.result);
    t.onerror = t.onabort = () => echec(t.error);
  });
}

export const ajouter = async (envoi) => {
  // Safari ne garde pas de façon sûre un fichier de la photothèque : on en copie les octets.
  const octets = await envoi.contenu.arrayBuffer();
  return operation('readwrite', (s) => s.add({ ...envoi, contenu: octets }));
};
export const premier = async () => (await operation('readonly', (s) => s.getAll(null, 1)))[0] ?? null;
export const nombre = () => operation('readonly', (s) => s.count());
export const modifier = (envoi) => operation('readwrite', (s) => s.put(envoi));
export const retirer = (cle) => operation('readwrite', (s) => s.delete(cle));
export const vider = () => operation('readwrite', (s) => s.clear());
