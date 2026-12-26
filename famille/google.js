// Connexion à Google et accès à Drive, sans bibliothèque ni serveur.
//
// Seul droit demandé : drive.file, limité aux dossiers que la personne choisit et aux fichiers déposés
// par la page. Le choix des dossiers se fait sur une page entière de Google (trigger_onepick), car
// Safari bloque la fenêtre Google Picker intégrée.

import { CLIENT_ID } from './reglages.js';
import { TYPE_DOSSIER } from './format.js';

const DROIT = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3/files';
const DEPOT = 'https://www.googleapis.com/upload/drive/v3/files';
const CLE_JETON = 'app-famille-jeton';
const CLE_DEPART = 'app-famille-depart';
const MARGE_MILLIS = 60_000;

export class ErreurGoogle extends Error {
  constructor(statut, message = '') {
    super(message || `Google a répondu ${statut}`);
    this.statut = statut;
  }
}

// --- Connexion ---

const lire = (stockage, cle) => {
  try { return JSON.parse(stockage.getItem(cle)); } catch { return null; }
};

export function jeton() {
  const j = lire(sessionStorage, CLE_JETON);
  return j && j.expire - MARGE_MILLIS > Date.now() ? j.valeur : null;
}

export const oublierJeton = () => sessionStorage.removeItem(CLE_JETON);

/** Part vers Google. `mode` : « choix » (dossiers), « silence » (sans écran) ou « compte ». */
export function partir(mode, { email = '', ids = [] } = {}) {
  const etat = crypto.randomUUID();
  localStorage.setItem(CLE_DEPART, JSON.stringify({ etat, mode, fragment: location.hash, quand: Date.now() }));
  const p = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: location.origin + location.pathname.replace(/index\.html$/, ''),
    response_type: 'token',
    scope: DROIT,
    state: etat,
  });
  if (email) p.set('login_hint', email);
  if (mode === 'silence') p.set('prompt', 'none');
  if (mode === 'choix') {
    p.set('prompt', 'consent');
    p.set('trigger_onepick', 'true');
    p.set('allow_multiple', 'true');
    p.set('allow_folder_selection', 'true');
    p.set('mimetypes', TYPE_DOSSIER);
    if (ids.length) p.set('file_ids', ids.join(','));
  }
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
}

/** Retour de Google : `null` si on n'en vient pas. Le jeton est aussitôt retiré de l'adresse. */
export function retour() {
  const p = new URLSearchParams(location.hash.slice(1));
  for (const [cle, valeur] of new URLSearchParams(location.search)) if (!p.has(cle)) p.set(cle, valeur);
  if (!p.has('state') || !(p.has('access_token') || p.has('error'))) return null;
  const depart = lire(localStorage, CLE_DEPART);
  localStorage.removeItem(CLE_DEPART);
  history.replaceState(null, '', location.pathname + (depart?.fragment || ''));
  // Réponse que cette page n'a pas demandée : on n'utilise pas son jeton.
  if (!depart || depart.etat !== p.get('state')) return { mode: null, erreur: 'etat', ids: [] };
  if (p.has('error')) return { mode: depart.mode, erreur: p.get('error'), ids: [] };
  const droits = (p.get('scope') || '').split(' ');
  if (!droits.includes(DROIT)) return { mode: depart.mode, erreur: 'droit', ids: [] };
  sessionStorage.setItem(CLE_JETON, JSON.stringify({ valeur: p.get('access_token'), expire: Date.now() + Number(p.get('expires_in') || 0) * 1000 }));
  return { mode: depart.mode, erreur: null, ids: (p.get('picked_file_ids') || '').split(',').filter(Boolean) };
}

// --- Drive ---

async function appeler(adresse, options = {}) {
  const valeur = jeton();
  if (!valeur) throw new ErreurGoogle(401);
  const reponse = await fetch(adresse, { ...options, headers: { ...options.headers, Authorization: `Bearer ${valeur}` } });
  if (reponse.status === 401) oublierJeton();
  if (!reponse.ok) {
    const detail = await reponse.json().catch(() => null);
    throw new ErreurGoogle(reponse.status, detail?.error?.message);
  }
  return reponse;
}

export async function compte() {
  const r = await appeler('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)');
  const { user } = await r.json();
  return { nom: user?.displayName || '', email: user?.emailAddress || '' };
}

export async function fichier(id) {
  const champs = 'id,name,mimeType,trashed,appProperties,capabilities(canAddChildren)';
  return (await appeler(`${API}/${encodeURIComponent(id)}?fields=${encodeURIComponent(champs)}`)).json();
}

/** Ce que la personne connectée a déposé dans [dossiers], du plus récent au plus ancien. */
export async function mesFichiers(dossiers, page = '') {
  const parents = dossiers.map((id) => `'${id}' in parents`).join(' or ');
  const p = new URLSearchParams({
    q: `(${parents}) and 'me' in owners and trashed = false and mimeType != '${TYPE_DOSSIER}'`,
    fields: 'nextPageToken,files(id,name,mimeType,createdTime,parents)',
    orderBy: 'createdTime desc',
    pageSize: '12',
  });
  if (page) p.set('pageToken', page);
  return (await appeler(`${API}?${p}`)).json();
}

export const telecharger = async (id) => (await appeler(`${API}/${encodeURIComponent(id)}?alt=media`)).blob();

export const jeter = (id) => appeler(`${API}/${encodeURIComponent(id)}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ trashed: true }),
});

/**
 * Dépose un fichier en deux temps (dépôt « resumable »), avec l'avancement.
 * `id` est réservé d'avance : si la réponse se perd et que l'envoi est refait, Drive refuse le doublon (409).
 */
export async function deposer({ id, nom, mime, contenu }, dossier, avancement) {
  let ouverture;
  try {
    ouverture = await appeler(`${DEPOT}?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime },
      body: JSON.stringify({ id, name: nom, mimeType: mime, parents: [dossier] }),
    });
  } catch (e) {
    if (e.statut === 409) return;
    throw e;
  }
  const adresse = ouverture.headers.get('Location');
  if (!adresse || new URL(adresse).origin !== 'https://www.googleapis.com') throw new ErreurGoogle(0, 'Adresse de dépôt absente');
  await new Promise((ok, echec) => {
    const x = new XMLHttpRequest();
    x.open('PUT', adresse);
    x.setRequestHeader('Content-Type', mime);
    x.upload.onprogress = (e) => { if (e.lengthComputable) avancement(e.loaded / e.total); };
    x.onload = () => (x.status < 300 || x.status === 409 ? ok() : echec(new ErreurGoogle(x.status)));
    x.onerror = () => echec(new TypeError('Réseau coupé'));
    x.send(contenu);
  });
}

export async function reserverId() {
  const r = await appeler(`${API}/generateIds?count=1&space=drive&type=files`);
  return (await r.json()).ids[0];
}
