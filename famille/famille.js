import * as google from './google.js';
import * as file from './file.js';
import { TYPES, DOSSIERS, TYPE_DOSSIER, VIDEO_MAX_OCTETS, VIDEO_MAX_SECONDES, depuisFragment, versFragment, typeDossier, envoiMessage, envoiBlague, envoiPhoto, envoiVideo } from './format.js';

const $ = (id) => document.getElementById(id);
const COTE_PHOTO = 1920;
const OCTETS_PHOTO = 500 * 1024;
const NOUVEL_ESSAI_MILLIS = 30_000;

const memoire = {
  lire(cle) { try { return JSON.parse(localStorage.getItem('app-famille-' + cle)); } catch { return null; } },
  ecrire(cle, valeur) { localStorage.setItem('app-famille-' + cle, JSON.stringify(valeur)); },
  oublier(cle) { localStorage.removeItem('app-famille-' + cle); },
};

let espace = null; // { prenom, dossiers: { PHOTOS: id, … } }
let compte = memoire.lire('compte'); // { nom, email }
let silencePossible = true; // faux dès que Google demande un écran : on attend alors un appui

// --- Affichage ---

function avis(texte, erreur = false) {
  $('avis').textContent = texte;
  $('avis').hidden = !texte;
  $('avis').classList.toggle('erreur', erreur);
}

const prenom = () => memoire.lire('signature') || (compte?.nom || '').trim().split(/\s+/)[0] || '';

function montrerEntete() {
  $('titre').textContent = espace?.prenom ? `Pour ${espace.prenom}` : 'Envoyer des nouvelles';
  $('signature').hidden = $('ecran-accueil').hidden;
  $('signature').textContent = prenom() ? `Je signe : ${prenom()}` : 'Touchez ici pour signer vos envois';
}

function montrerConnexion(mode) {
  const choix = mode === 'choix';
  $('ecran-accueil').hidden = true;
  $('ecran-connexion').hidden = false;
  $('connexion-texte').textContent = choix
    ? "Connectez-vous avec le compte Google qui a reçu l'invitation."
    : 'Google demande de confirmer votre compte. Vos envois en attente sont gardés.';
  const etapes = !choix ? [] : espace
    ? ['Choisissez votre compte Google et acceptez.', 'Google montre les dossiers de la famille : cochez-les tous.', "Validez. C'est à faire une seule fois."]
    : ['Choisissez votre compte Google et acceptez.', 'Ouvrez le dossier « AgendaPlusPlus – … ».', 'Cochez Photos, Vidéos, Blagues et Messages, puis validez.'];
  $('connexion-etapes').replaceChildren(...etapes.map((e) => Object.assign(document.createElement('li'), { textContent: e })));
  $('connexion-etapes').hidden = !choix;
  $('connecter').textContent = choix ? 'Continuer avec Google' : 'Se reconnecter à Google';
  $('connecter').onclick = () => google.partir(choix ? 'choix' : 'compte', { email: compte?.email, ids: choix && espace ? Object.values(espace.dossiers) : [] });
  montrerEntete();
}

function montrerAccueil() {
  $('ecran-connexion').hidden = true;
  $('ecran-accueil').hidden = false;
  for (const tuile of document.querySelectorAll('.tuile')) tuile.hidden = !espace.dossiers[tuile.dataset.type];
  montrerEntete();
}

/** Boîte de dialogue ; renvoie la saisie (ou `true`), `null` si la personne annule. */
function demander({ titre, texte = '', image = '', saisie = false, champ = null, oui, non = 'Annuler' }) {
  const d = $('dialogue');
  $('dialogue-titre').textContent = titre;
  $('dialogue-texte').textContent = texte;
  $('dialogue-texte').hidden = !texte;
  $('dialogue-image').hidden = !image;
  if (image) $('dialogue-image').src = image;
  $('dialogue-saisie').hidden = !saisie;
  $('dialogue-saisie').value = '';
  $('dialogue-champ').hidden = champ === null;
  $('dialogue-champ').value = champ ?? '';
  $('dialogue-oui').textContent = oui;
  $('dialogue-non').textContent = non;
  $('dialogue-non').hidden = !non;
  return new Promise((fin) => {
    let reponse = null;
    $('dialogue-oui').onclick = () => {
      reponse = saisie ? $('dialogue-saisie').value.trim() : champ !== null ? $('dialogue-champ').value.trim() : true;
      if (saisie && !reponse) return $('dialogue-saisie').focus();
      d.close();
    };
    $('dialogue-non').onclick = () => d.close();
    d.querySelector('form').onsubmit = (e) => { e.preventDefault(); $('dialogue-oui').click(); };
    d.addEventListener('close', () => fin(reponse), { once: true });
    d.showModal();
  });
}

// --- Espace famille ---

function retenir(nouveau) {
  espace = nouveau;
  memoire.ecrire('espace', espace);
  // L'adresse garde l'espace : elle sert à l'icône de l'écran d'accueil.
  history.replaceState(null, '', location.pathname + versFragment(espace));
}

/** Dossiers réellement ouverts à la page, parmi [ids]. */
async function ouvrirDossiers(ids) {
  const dossiers = {};
  let nom = '';
  let racine = false;
  for (const id of ids) {
    let f;
    try {
      f = await google.fichier(id);
    } catch (e) {
      if (e.statut === 403 || e.statut === 404) continue;
      throw e;
    }
    const type = typeDossier(f);
    if (f.mimeType === TYPE_DOSSIER && !type) racine = true;
    if (!type || f.trashed || f.capabilities?.canAddChildren !== true) continue;
    dossiers[type] = f.id;
    nom ||= f.appProperties?.agendaplusplusNom || '';
  }
  return { dossiers, nom, racine };
}

async function verifierEspace(ids, vientDeChoisir) {
  const { dossiers, nom, racine } = await ouvrirDossiers(ids);
  if (Object.keys(dossiers).length) {
    retenir({ prenom: espace?.prenom || nom, dossiers });
    return true;
  }
  if (vientDeChoisir) {
    avis(racine
      ? "Il faut ouvrir le dossier « AgendaPlusPlus » et cocher les dossiers qu'il contient : Photos, Vidéos, Blagues et Messages."
      : "Aucun dossier de la famille n'a été choisi. Vérifiez que vous utilisez le compte Google qui a reçu l'invitation.", true);
  }
  return false;
}

// --- Envois ---

let traitement = null;
let minuterie;

function montrerAttente(texte, { erreur = false } = {}) {
  $('attente').hidden = !texte;
  $('attente-texte').textContent = texte;
  $('attente-barre').hidden = true;
  $('attente-reessayer').hidden = $('attente-abandonner').hidden = !erreur;
}

async function envoyer(envoi, confirmation) {
  try {
    await file.ajouter(envoi);
  } catch (e) {
    console.warn('Envoi impossible à garder', e);
    return avis("L'appareil n'a pas pu préparer cet envoi. Vérifiez qu'il reste de la place, puis réessayez.", true);
  }
  avis('');
  await traiter(confirmation);
}

function traiter(confirmation = '') {
  const suite = () => (navigator.locks ? navigator.locks.request('app-famille-envois', () => vider(confirmation)) : vider(confirmation));
  traitement = (traitement ?? Promise.resolve()).then(suite, suite);
  return traitement;
}

async function vider(confirmation) {
  clearTimeout(minuterie);
  let envoi;
  let envoyes = 0;
  while ((envoi = await file.premier())) {
    const reste = await file.nombre();
    if (!navigator.onLine) return attendreInternet(reste);
    if (!google.jeton()) return reconnecter();
    const dossier = espace.dossiers[envoi.type];
    try {
      if (!dossier) throw new google.ErreurGoogle(404);
      montrerAttente(reste > 1 ? `Envoi en cours (${reste} à envoyer)…` : 'Envoi en cours…');
      if (!envoi.id) {
        envoi.id = await google.reserverId();
        await file.modifier(envoi);
      }
      await google.deposer({ ...envoi, contenu: new Blob([envoi.contenu], { type: envoi.mime }) }, dossier, (part) => {
        $('attente-barre').hidden = false;
        $('attente-barre').value = part;
      });
      await file.retirer(envoi.cle);
      envoyes++;
    } catch (e) {
      console.warn('Envoi en échec', e);
      if (e.statut === 401) return reconnecter();
      if (e instanceof TypeError || e.statut === 429 || e.statut >= 500) return attendreInternet(reste);
      const plein = /storage quota/i.test(e.message);
      return montrerAttente(plein
        ? "Un envoi n'est pas parti : votre espace Google est plein. Faites de la place, puis réessayez."
        : "Un envoi n'est pas parti : Google l'a refusé. Demandez à la personne qui configure l'appli de vérifier vos droits.", { erreur: true });
    }
  }
  montrerAttente('');
  if (envoyes) {
    avis(confirmation || (envoyes > 1 ? 'Vos envois sont partis.' : 'Votre envoi est parti.'));
    rafraichir();
  }
}

function attendreInternet(reste) {
  montrerAttente(`${reste > 1 ? `${reste} envois partiront` : 'Votre envoi partira'} dès qu'Internet reviendra. Gardez cette page ouverte, ou rouvrez-la plus tard.`);
  minuterie = setTimeout(traiter, NOUVEL_ESSAI_MILLIS);
}

/** Le jeton de Google dure une heure. On en redemande un sans écran si possible. */
function reconnecter() {
  if (silencePossible && compte?.email) {
    montrerAttente('Connexion à Google…');
    google.partir('silence', { email: compte.email });
  } else {
    montrerConnexion('compte');
  }
}

// --- Photo et vidéo ---

async function allegerPhoto(fichier) {
  const adresse = URL.createObjectURL(fichier);
  try {
    const image = new Image();
    image.src = adresse;
    await image.decode();
    const echelle = Math.min(1, COTE_PHOTO / Math.max(image.naturalWidth, image.naturalHeight));
    const toile = document.createElement('canvas');
    toile.width = Math.max(1, Math.round(image.naturalWidth * echelle));
    toile.height = Math.max(1, Math.round(image.naturalHeight * echelle));
    const dessin = toile.getContext('2d');
    dessin.fillStyle = '#fff';
    dessin.fillRect(0, 0, toile.width, toile.height);
    dessin.drawImage(image, 0, 0, toile.width, toile.height);
    // Recréer l'image retire aussi le lieu et la date de prise de vue.
    let resultat;
    for (const qualite of [0.85, 0.75, 0.65]) {
      resultat = await new Promise((ok) => toile.toBlob(ok, 'image/jpeg', qualite));
      if (!resultat) throw new Error('Photo illisible');
      if (resultat.size <= OCTETS_PHOTO) break;
    }
    return resultat;
  } finally {
    URL.revokeObjectURL(adresse);
  }
}

/** Durée en secondes, ou `null` si elle est inconnue (cela n'empêche pas l'envoi). */
function dureeVideo(fichier) {
  return new Promise((fin) => {
    const adresse = URL.createObjectURL(fichier);
    const video = document.createElement('video');
    const finir = (duree) => { clearTimeout(limite); URL.revokeObjectURL(adresse); fin(Number.isFinite(duree) ? duree : null); };
    const limite = setTimeout(finir, 5000, null);
    video.preload = 'metadata';
    video.onloadedmetadata = () => finir(video.duration);
    video.onerror = () => finir(null);
    video.src = adresse;
  });
}

$('fichier-photo').onchange = async ({ target }) => {
  const [choisi] = target.files;
  if (!choisi) return;
  let photo;
  try {
    photo = await allegerPhoto(choisi);
  } catch (e) {
    console.warn('Photo illisible', e);
    return avis("Cette photo n'a pas pu être lue. Choisissez-en une autre.", true);
  } finally {
    target.value = '';
  }
  const apercu = URL.createObjectURL(photo);
  const oui = await demander({ titre: 'Envoyer cette photo ?', image: apercu, oui: 'Envoyer' });
  URL.revokeObjectURL(apercu);
  if (oui) envoyer(envoiPhoto(prenom(), photo), 'Photo envoyée.');
};

$('fichier-video').onchange = async ({ target }) => {
  const [choisie] = target.files;
  if (!choisie) return;
  const duree = await dureeVideo(choisie);
  if (duree > VIDEO_MAX_SECONDES) avis('Cette vidéo est trop longue : 2 minutes maximum. Choisissez-en une plus courte.', true);
  else if (choisie.size > VIDEO_MAX_OCTETS) avis('Cette vidéo est trop lourde. Choisissez-en une plus courte.', true);
  else if (await demander({ titre: 'Envoyer cette vidéo ?', texte: 'Gardez la page ouverte pendant l\'envoi, qui peut prendre quelques minutes.', oui: 'Envoyer' })) {
    await envoyer(envoiVideo(prenom(), choisie), 'Vidéo envoyée.');
  }
  target.value = '';
};

// --- Boutons ---

$('coeur').onclick = () => envoyer(envoiMessage('coeur', prenom(), ''), 'Cœur envoyé ❤️');
$('message').onclick = async () => {
  const texte = await demander({ titre: 'Écrire un message', saisie: true, oui: 'Envoyer' });
  if (texte) envoyer(envoiMessage('message', prenom(), texte), 'Message envoyé.');
};
$('blague').onclick = async () => {
  const texte = await demander({ titre: 'Envoyer une blague', saisie: true, oui: 'Envoyer' });
  if (texte) envoyer(envoiBlague(prenom(), texte), 'Blague envoyée.');
};
$('photo').onclick = () => $('fichier-photo').click();
$('video').onclick = () => $('fichier-video').click();

$('signature').onclick = async () => {
  const nom = await demander({ titre: 'Votre prénom', champ: prenom(), oui: 'Enregistrer' });
  if (nom === null) return;
  if (nom) memoire.ecrire('signature', nom); else memoire.oublier('signature');
  montrerEntete();
};

$('attente-reessayer').onclick = () => traiter();
$('attente-abandonner').onclick = async () => {
  if (!await demander({ titre: 'Abandonner cet envoi ?', oui: 'Abandonner', non: 'Garder' })) return;
  const envoi = await file.premier();
  if (envoi) await file.retirer(envoi.cle);
  montrerAttente('');
  traiter();
};

$('partager').onclick = async () => {
  const suite = await demander({
    titre: 'Inviter un proche',
    texte: "Invitez d'abord cette personne depuis l'appli Android, avec son adresse Google. Envoyez-lui ensuite ce lien, pour iPhone ou ordinateur : seul, il ne donne accès à rien.",
    oui: 'Envoyer le lien',
  });
  if (!suite) return;
  const url = location.origin + location.pathname + versFragment(espace);
  try {
    if (navigator.share) await navigator.share({ url });
    else { await navigator.clipboard.writeText(url); avis('Lien copié.'); }
  } catch (e) {
    if (e.name !== 'AbortError') avis("Le lien n'a pas pu être partagé.", true);
  }
};

$('deconnecter').onclick = async () => {
  const reste = await file.nombre();
  if (!await demander({ titre: 'Se déconnecter ?', texte: reste ? "Les envois en attente sur cet appareil seront perdus." : '', oui: 'Se déconnecter' })) return;
  await file.vider();
  google.oublierJeton();
  for (const cle of ['compte', 'signature']) memoire.oublier(cle);
  compte = null;
  avis('');
  montrerConnexion('choix');
};

// --- Mes envois ---

let pageSuivante = '';
let tour = 0;

const quand = (iso) => {
  const date = new Date(iso);
  const jour = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ecart = Math.round((jour(new Date()) - jour(date)) / 86_400_000);
  const heure = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const nom = ecart === 0 ? "Aujourd'hui" : ecart === 1 ? 'Hier' : date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  return `${nom[0].toUpperCase()}${nom.slice(1)}, ${heure}`;
};

async function rafraichir(suite = false) {
  const moi = ++tour;
  try {
    const { files = [], nextPageToken = '' } = await google.mesFichiers(Object.values(espace.dossiers), suite ? pageSuivante : '');
    if (moi !== tour) return;
    pageSuivante = nextPageToken;
    $('plus').hidden = !nextPageToken;
    const lignes = files.map(ligne);
    if (!suite) $('envois').replaceChildren();
    $('envois').append(...lignes);
    if (!$('envois').children.length) $('envois').append(Object.assign(document.createElement('li'), { className: 'vide', textContent: 'Aucun envoi pour le moment.' }));
    for (const [i, f] of files.entries()) await apercu(f, lignes[i]).catch((e) => console.info('Aperçu indisponible', e));
  } catch (e) {
    console.warn('Liste des envois indisponible', e);
  }
}

const typeDe = (f) => TYPES.find((t) => f.parents?.includes(espace.dossiers[t]));
const libelle = (f) => ({ PHOTOS: 'Photo', VIDEOS: 'Vidéo', BLAGUES: 'Blague', MESSAGES: f.name.startsWith('coeur') ? 'Cœur' : 'Message' })[typeDe(f)] ?? DOSSIERS.MESSAGES;

function ligne(f) {
  const li = document.createElement('li');
  const textes = document.createElement('div');
  textes.append(
    Object.assign(document.createElement('strong'), { textContent: libelle(f) }),
    Object.assign(document.createElement('small'), { textContent: quand(f.createdTime) }),
  );
  const bouton = Object.assign(document.createElement('button'), { textContent: 'Supprimer' });
  bouton.setAttribute('aria-label', `Supprimer : ${libelle(f)}, ${quand(f.createdTime)}`);
  bouton.onclick = async () => {
    if (!await demander({ titre: 'Supprimer cet envoi ?', texte: "Il ne s'affichera plus sur la tablette.", oui: 'Supprimer' })) return;
    try {
      await google.jeter(f.id);
      li.remove();
      avis('Envoi supprimé.');
    } catch (e) {
      if (e.statut === 401) return reconnecter();
      avis("Pas d'accès à Google pour le moment. Vérifiez Internet, puis réessayez.", true);
    }
  };
  li.append(textes, bouton);
  return li;
}

async function apercu(f, li) {
  const type = typeDe(f);
  if (type === 'PHOTOS') {
    const image = Object.assign(document.createElement('img'), { alt: '' });
    image.onload = image.onerror = () => URL.revokeObjectURL(image.src);
    image.src = URL.createObjectURL(await google.telecharger(f.id));
    li.prepend(image);
  } else if (type === 'BLAGUES' || (type === 'MESSAGES' && f.name.startsWith('message'))) {
    const brut = await (await google.telecharger(f.id)).text();
    const texte = (type === 'BLAGUES' ? brut : JSON.parse(brut).texte).trim();
    if (texte) li.querySelector('strong').textContent = `« ${texte.length > 120 ? texte.slice(0, 120) + '…' : texte} »`;
  }
}

$('plus').onclick = () => rafraichir(true);

// --- Démarrage ---

async function demarrer() {
  const retour = google.retour();
  const lien = depuisFragment(location.hash);
  if (lien) retenir(lien); else espace = memoire.lire('espace');

  if (retour?.erreur) {
    silencePossible = false;
    if (retour.mode === 'silence') return montrerConnexion('compte');
    avis(retour.erreur === 'access_denied' ? 'La connexion a été annulée. Réessayez quand vous voulez.'
      : retour.erreur === 'droit' ? "Il manque un accord. Réessayez en acceptant l'accès demandé par Google."
      : "La connexion n'a pas abouti. Réessayez.", true);
    return montrerConnexion(compte && espace ? 'compte' : 'choix');
  }

  if (!google.jeton()) {
    if (!compte || !espace) return montrerConnexion('choix');
    if (!navigator.onLine) { montrerAccueil(); return traiter(); }
    return reconnecter();
  }

  const vientDeChoisir = retour?.mode === 'choix';
  const ids = vientDeChoisir ? retour.ids : Object.values(espace?.dossiers ?? {});
  try {
    const trouve = await verifierEspace(ids, vientDeChoisir);
    compte = await google.compte();
    memoire.ecrire('compte', compte);
    if (!trouve) return montrerConnexion('choix');
  } catch (e) {
    console.warn('Espace impossible à vérifier', e);
    if (e.statut === 401) return reconnecter();
    if (!compte || !espace || vientDeChoisir) {
      avis("Pas d'accès à Google pour le moment. Vérifiez Internet, puis réessayez.", true);
      return montrerConnexion('choix');
    }
  }
  montrerAccueil();
  rafraichir();
  traiter();
}

window.addEventListener('online', () => { if (espace && !$('ecran-accueil').hidden) traiter(); });
window.addEventListener('hashchange', () => location.reload());

demarrer();
