/* Page publique, alertes : « Me prévenir de ses passages » (notifications push, même téléphone en veille). */
'use strict';

(() => {
  const P = window.ZTP;
  const { $ } = P;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let reg = null;
  // un seul abonnement par navigateur pour tout le site : « abonné à ce coureur » est mémorisé à part
  const flag = () => window.ZTRef.pushFlagName(P.slug);
  const followed = (sub) => !!sub && P.storage.get(flag()) === '1';

  function render(on, note) {
    if (!$('alertBtn')) return;
    $('alertBtn').replaceChildren(P.icon(P.ICONS.bell), on ? 'Ne plus me prévenir' : 'Me prévenir de ses passages');
    $('alertBtn').classList.toggle('on', on);
    $('alertBtn').setAttribute('aria-pressed', String(on));
    $('alertStatus').textContent = note || (on
      ? 'Alertes activées sur ce téléphone : départ, ravitos, arrivée.'
      : 'Départ, ravitos, arrivée : une notification, même téléphone en veille.');
  }

  async function init() {
    if (!$('alertStatus')) return; // page « suivi privé » : pas d'alertes
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!supported) {
      $('alertStatus').textContent = ZT.isIos && !standalone
        ? 'Pour être prévenu sur iPhone : touche Partager, puis « Sur l’écran d’accueil », et ouvre le suivi depuis l’icône.'
        : 'Les alertes s’affichent sur cette page.';
      return;
    }
    try {
      reg = await navigator.serviceWorker.register('/sw.js');
      const sub = await reg.pushManager.getSubscription();
      if (!$('alertBtn')) return; // la page est passée en « suivi privé » entre-temps
      render(followed(sub));
      $('alertBtn').hidden = false;
    } catch {
      if ($('alertStatus')) $('alertStatus').textContent = 'Les alertes s’affichent sur cette page.';
    }
  }

  function base64UrlToBytes(s) {
    const b64 = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  }

  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function toggle() {
    const btn = $('alertBtn');
    btn.disabled = true;
    try {
      const existing = await reg.pushManager.getSubscription();
      if (followed(existing)) {
        // se désabonner de ce coureur seulement : l'abonnement du navigateur sert aux autres
        const res = await post('/api/push/unsubscribe', { c: P.slug, k: P.viewKey, endpoint: existing.endpoint });
        if (!res.ok) throw new Error(`désabonnement refusé (${res.status})`);
        P.storage.del(flag());
        return render(false);
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return render(false, 'Notifications refusées : autorise-les pour ce site dans les réglages du navigateur.');
      let sub = existing;
      if (!sub) {
        const { publicKey } = await fetch(P.api('/api/push/key')).then((r) => r.json());
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
      }
      const res = await post('/api/push/subscribe', { c: P.slug, k: P.viewKey, subscription: sub.toJSON() });
      if (!res.ok) throw new Error(`abonnement refusé (${res.status})`);
      P.storage.set(flag(), '1');
      render(true);
    } catch (err) {
      console.warn('alertes :', err);
      // le témoin dit l'état réel : posé seulement après un abonnement accepté, retiré après un désabonnement accepté
      const on = P.storage.get(flag()) === '1';
      render(on, on ? 'Impossible de couper les alertes pour le moment. Réessaie dans un instant.' : 'Impossible d’activer les alertes sur ce téléphone. Elles restent visibles sur cette page.');
    } finally {
      btn.disabled = false;
    }
  }

  $('alertBtn').addEventListener('click', toggle);
  P.initPush = init;
})();
