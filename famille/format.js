// Format des fichiers de l'espace famille. Il doit rester identique à celui de l'appli Android
// (MessagesFamille.kt, FamilleViewModel.kt, Droits.kt) : c'est la tablette qui les relit.

export const DOSSIERS = { PHOTOS: 'Photos', VIDEOS: 'Vidéos', BLAGUES: 'Blagues', MESSAGES: 'Messages' };
export const TYPES = Object.keys(DOSSIERS);
export const TYPE_DOSSIER = 'application/vnd.google-apps.folder';
export const VIDEO_MAX_OCTETS = 100 * 1024 * 1024;
export const VIDEO_MAX_SECONDES = 121;

const auteurFichier = (auteur) => auteur.replace(/[^\p{L}\p{Nd}]/gu, '') || 'famille';

export function envoiMessage(type, auteur, texte, date = new Date()) {
  const nom = Array.from(auteurFichier(auteur)).slice(0, 20).join('');
  return {
    type: 'MESSAGES',
    nom: `${type}-${date.getTime()}-${nom}.json`,
    mime: 'application/json',
    contenu: new Blob([JSON.stringify({ type, auteur, texte: texte.trim(), date: date.toISOString() })]),
  };
}

export function envoiBlague(auteur, texte, date = new Date()) {
  return { type: 'BLAGUES', nom: `blague-${date.getTime()}-${auteurFichier(auteur)}.txt`, mime: 'text/plain', contenu: new Blob([texte.trim() + '\n']) };
}

export function envoiPhoto(auteur, contenu, date = new Date()) {
  return { type: 'PHOTOS', nom: `photo-${date.getTime()}-${auteurFichier(auteur)}.jpg`, mime: 'image/jpeg', contenu };
}

export function envoiVideo(auteur, fichier, date = new Date()) {
  const mime = fichier.type.startsWith('video/') ? fichier.type : 'video/mp4';
  const extension = { 'video/quicktime': 'mov', 'video/webm': 'webm' }[mime] ?? 'mp4';
  return { type: 'VIDEOS', nom: `video-${date.getTime()}-${auteurFichier(auteur)}.${extension}`, mime, contenu: fichier };
}

/** Dossier Drive → type de contenu, par la marque posée par l'appli ou à défaut par le nom. */
export function typeDossier(fichier) {
  if (fichier.mimeType !== TYPE_DOSSIER) return null;
  const marque = fichier.appProperties?.agendaplusplusElement;
  if (TYPES.includes(marque)) return marque;
  const nom = (fichier.name || '').normalize('NFC');
  return TYPES.find((type) => DOSSIERS[type] === nom) ?? null;
}

const ID_DRIVE = /^[\w-]{10,100}$/;

/** L'adresse porte les identifiants des dossiers ; sans partage Google, ils n'ouvrent rien. */
export function versFragment(espace) {
  const p = new URLSearchParams();
  if (espace.prenom) p.set('pour', espace.prenom);
  for (const type of TYPES) if (espace.dossiers[type]) p.set(type.toLowerCase(), espace.dossiers[type]);
  return '#' + p;
}

export function depuisFragment(fragment) {
  const p = new URLSearchParams(fragment.replace(/^#/, ''));
  const dossiers = {};
  for (const type of TYPES) {
    const id = p.get(type.toLowerCase());
    if (id && ID_DRIVE.test(id)) dossiers[type] = id;
  }
  return Object.keys(dossiers).length ? { prenom: (p.get('pour') || '').trim().slice(0, 30), dossiers } : null;
}
