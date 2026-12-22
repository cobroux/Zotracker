/**
 * Coureur de la page : nom tiré de l'adresse (/c/<nom>), URL d'API et noms de stockage. Logique pure.
 * Chargé par index.html et recap.html (window.ZTRef) ; testé sous Node dans test/tracking/runner-ref.test.js.
 */
/* global module -- chargé aussi sous Node (tests) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZTRef = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // même motif que SLUG (server/core/accounts.js)
  const PATH = /^\/c\/([a-z0-9][a-z0-9-]{1,28}[a-z0-9])(?:\/recap)?\/?$/;

  /** Nom du coureur dans `/c/<nom>` ou `/c/<nom>/recap`, sinon ''. */
  function slugFromPath(pathname) {
    const m = PATH.exec(String(pathname || ''));
    return m ? m[1] : '';
  }

  /** Ajoute les paramètres non vides à `url`, en respectant un `?` déjà présent. */
  function addParams(url, params) {
    const q = params.filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return q ? `${url}${url.includes('?') ? '&' : '?'}${q}` : url;
  }

  /** URL d'API : `c=<nom>` puis `k=<clé>`. */
  const apiUrl = (url, { slug, key }) => addParams(url, [['c', slug], ['k', key]]);

  /** Lien de page : seulement `k`, le nom étant déjà dans le chemin. */
  const withKey = (url, key) => addParams(url, [['k', key]]);

  const viewKeyName = (slug) => 'zt-view-key:' + slug;
  const pushFlagName = (slug) => 'zt-push:' + slug;

  /**
   * Clé du lien privé à utiliser : celle de l'adresse, sinon celle mémorisée pour ce coureur. L'ancienne clé
   * commune (avant /c/<nom>) n'est essayée que si la page est refusée sans clé, et adoptée sur un 200 : un coureur public accepte
   * n'importe quelle clé, qui partirait sinon dans ses liens. `probe(key)` → statut de /api/state, null hors ligne.
   */
  async function resolveViewKey({ urlKey, storedKey, legacyKey, probe }) {
    const key = urlKey || storedKey || '';
    const status = await probe(key);
    if (status === 403 && !key && legacyKey) {
      const legacyStatus = await probe(legacyKey);
      if (legacyStatus === 200) return { key: legacyKey, status: legacyStatus, legacy: true };
    }
    return { key, status, legacy: false };
  }

  return { slugFromPath, apiUrl, withKey, viewKeyName, pushFlagName, resolveViewKey };
});
