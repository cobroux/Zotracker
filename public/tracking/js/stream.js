/*
 * Page publique, flux temps réel (chargé en dernier) : lien privé, connexion SSE, répartition des
 * mises à jour vers les modules, horloges de rafraîchissement.
 */
'use strict';

(() => {
  const P = window.ZTP;
  const { el } = P;

  const Ref = window.ZTRef;
  P.slug = Ref.slugFromPath(location.pathname);
  const keyName = Ref.viewKeyName(P.slug);

  const LEGACY_KEY = 'zt-view-key'; // clé commune d'avant /c/<nom>
  const urlKey = new URLSearchParams(location.search).get('k') || '';
  /** Clé du lien privé : dans l'URL (?k=…) ou mémorisée pour ce coureur ; fixée par connect(). */
  P.viewKey = urlKey || P.storage.get(keyName) || '';
  /** URL d'API pour ce coureur (c=<nom>) avec la clé du lien privé. */
  P.api = (url) => Ref.apiUrl(url, { slug: P.slug, key: P.viewKey });

  function showPrivate() {
    P.state = null; // arrête les rafraîchissements périodiques
    document.body.classList.add('is-empty');
    document.querySelector('main').replaceChildren(el('section', { class: 'private-gate' },
      el('img', { class: 'gate-logo', src: '/img/icon.svg', alt: '' }),
      el('h1', {}, 'Suivi privé'),
      el('p', {}, 'Ce suivi en direct est réservé aux proches du coureur. Ouvre le lien privé qu’il t’a envoyé.'),
    ));
    document.title = 'Suivi privé';
  }

  function setOnline(on) {
    if (P.online === on) return;
    P.online = on;
    P.emit('tick');
  }

  let es = null; // flux en cours (un seul à la fois)
  let blocked = false; // lien privé refusé : plus de reconnexion
  let openedAt = 0;
  let probed = false; // test de révocation déjà fait pour cet épisode d'erreur

  /** Ferme proprement le flux actuel avant d'en ouvrir un autre (jamais deux flux en parallèle). */
  function closeStream() {
    if (!es) return;
    es.onopen = null;
    es.onerror = null;
    es.close();
    es = null;
  }

  async function connect() {
    // en mode privé, une clé absente ou révoquée donne un 403 : on l'explique au lieu de boucler
    const probe = async (key) => {
      const res = await fetch(Ref.apiUrl('/api/state', { slug: P.slug, key })).catch(() => null);
      return res ? res.status : null; // hors ligne : EventSource réessaiera
    };
    const r = await Ref.resolveViewKey({ urlKey, storedKey: P.storage.get(keyName), legacyKey: P.storage.get(LEGACY_KEY), probe });
    P.viewKey = r.key;
    if (r.status === 403) { blocked = true; return showPrivate(); }
    // clé acceptée : mémorisée pour ce coureur seulement (une clé refusée n'est jamais rangée)
    if (r.status === 200 && r.key) P.storage.set(keyName, r.key);
    if (r.legacy) P.storage.del(LEGACY_KEY);
    openStream();
  }

  function openStream() {
    closeStream();
    openedAt = Date.now();
    const source = new EventSource(P.api('/api/stream'));
    es = source;
    probed = false;
    source.onopen = () => { probed = false; setOnline(true); };
    source.onerror = async () => {
      setOnline(false);
      // suivi passé en privé ou lien révoqué pendant la visite ? Un seul test par épisode d'erreur (EventSource réessaie en boucle)
      if (probed) return;
      probed = true;
      const res = await fetch(P.api('/api/state')).catch(() => null);
      if (!res) probed = false; // réseau coupé : on retentera à la prochaine erreur
      if (res && res.status === 403) { blocked = true; closeStream(); showPrivate(); }
    };
    listen(source);
  }

  /** Reconnexion forcée : le réseau revient ou l'onglet se réveille (le flux peut être mort sans le dire). */
  function reconnect() {
    if (blocked || Date.now() - openedAt < 1000) return; // pas de double reconnexion (online + visibilitychange)
    openStream();
  }

  function listen(src) {
    src.addEventListener('full', (e) => {
      const next = JSON.parse(e.data);
      // on ne recadre la carte que si la course affichée change
      if (!P.state || (P.state.race && P.state.race.id) !== (next.race && next.race.id)) P.resetView();
      P.state = next;
      P.clockOffset = next.serverTime - Date.now();
      setOnline(true);
      P.emit('profile', 'course', 'progress', 'feed', 'tick');
    });
    src.addEventListener('positions', (e) => {
      const d = JSON.parse(e.data);
      P.state.track.push(...d.points);
      P.state.session = d.session;
      P.emit('progress');
    });
    src.addEventListener('session', (e) => {
      P.state.session = JSON.parse(e.data);
      P.emit('progress');
    });
    src.addEventListener('profile', (e) => {
      Object.assign(P.state, JSON.parse(e.data));
      P.emit('profile', 'progress');
    });
    src.addEventListener('messages', (e) => {
      const known = new Set(P.state.messages.map((m) => m.id));
      P.state.messages = JSON.parse(e.data);
      P.emit('feed');
      // bandeau seulement si le message le plus récent est inconnu (pas sur suppression ni plafond de 100)
      if (P.state.messages.length && !known.has(P.state.messages[0].id)) P.showBanner({ title: P.state.runner.name || 'Message', body: P.state.messages[0].text });
    });
    src.addEventListener('alert', (e) => {
      const a = JSON.parse(e.data);
      if (a.type !== 'test') {
        P.state.alerts = [a, ...(P.state.alerts || [])];
        P.emit('feed');
      }
      P.showBanner(a);
    });
  }

  setInterval(() => { if (!document.hidden) P.emit('tick'); }, 1000);
  // estimations (« dans 22 min », marqueurs) à jour même sans nouvelle position
  setInterval(() => P.emit('progress'), 30_000);
  window.addEventListener('offline', () => setOnline(false));
  window.addEventListener('online', reconnect);
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    P.emit('tick');
    // revenu au premier plan : flux fermé, ou onglet resté longtemps en veille (flux possiblement mort)
    if (!es || es.readyState !== EventSource.OPEN || Date.now() - hiddenAt > 30_000) reconnect();
  });

  connect();
  P.initPush();
})();
