'use strict';

// Garde-fous statiques sur les trois pages HTML (public, admin, SOS) : CSP stricte, accessibilité de base.
// Issus de la recette E2E : ils attrapent les régressions sans navigateur.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const PAGES = ['index.html', 'admin.html', 'sos.html', 'home.html', 'introuvable.html'];
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');

for (const page of PAGES) {
  const html = read(page);

  test(`${page} : langue, titre et viewport`, () => {
    assert.match(html, /<html[^>]*lang="fr"/);
    assert.match(html, /<title>[^<]+<\/title>/);
    assert.match(html, /<meta name="viewport"[^>]*width=device-width/);
  });

  test(`${page} : aucun script, style ni gestionnaire inline (CSP stricte)`, () => {
    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>/g)].filter((m) => !/\bsrc=/.test(m[1]));
    assert.equal(inlineScripts.length, 0, 'script inline');
    assert.doesNotMatch(html, /<style[\s>]/, 'balise <style>');
    assert.doesNotMatch(html, /\sstyle="/, 'attribut style');
    assert.doesNotMatch(html, /\son[a-z]+="/i, 'gestionnaire on*=');
  });

  test(`${page} : chaque <dialog> a un nom accessible`, () => {
    for (const m of html.matchAll(/<dialog\b([^>]*)>/g)) assert.match(m[1], /aria-label(ledby)?=/);
  });

  test(`${page} : chaque <img> a un attribut alt`, () => {
    for (const m of html.matchAll(/<img\b([^>]*)>/g)) assert.match(m[1], /\balt=/, m[0]);
  });
}

test('admin.html : liens « Voir la page publique » complétés par le script (/c/<nom>), jamais href="/"', () => {
  const html = read('admin.html');
  const links = [...html.matchAll(/<a\b[^>]*>Voir la page publique/g)].map((m) => m[0]);
  assert.ok(links.length >= 2);
  for (const a of links) {
    assert.match(a, /class="[^"]*js-public-link/, a);
    assert.doesNotMatch(a, /href="\/"/, a);
  }
});

test('admin : liens publics construits sur /c/<nom>', () => {
  const settings = read('admin/js/settings.js');
  assert.match(settings, /\/c\/\$\{/);
  assert.doesNotMatch(settings, /\/\?k=/);
  assert.match(read('admin/js/races.js'), /\/c\/\$\{[^}]+\}\/recap\?r=/);
});

test('index.html : runner-ref.js chargé avant core.js', () => {
  const html = read('index.html');
  const ref = html.indexOf('<script src="/tracking/js/runner-ref.js"></script>');
  assert.ok(ref > 0 && ref < html.indexOf('<script src="/tracking/js/core.js"></script>'));
});

test('recap.html : runner-ref.js chargé avant /recap/js/core.js', () => {
  const html = read('recap.html');
  const ref = html.indexOf('<script src="/tracking/js/runner-ref.js"></script>');
  assert.ok(ref > 0 && ref < html.indexOf('<script src="/recap/js/core.js"></script>'));
});

test('récap : liens et appels construits sur /c/<nom>', () => {
  const core = read('recap/js/core.js');
  assert.match(core, /ZTRef\.slugFromPath\(location\.pathname\)/);
  assert.match(core, /ZTRef\.withKey\(`\/c\/\$\{R\.slug\}`/);
  assert.doesNotMatch(read('recap/js/list.js'), /`\/recap\?r=/);
});

test('push.js : abonnement mémorisé par coureur, l’abonnement du navigateur n’est jamais annulé', () => {
  const push = read('tracking/js/push.js');
  assert.match(push, /pushFlagName\(P\.slug\)/);
  assert.doesNotMatch(push, /\.unsubscribe\(\)/);
  assert.match(push, /c: P\.slug/);
  // désabonnement refusé (429, 5xx) : le témoin reste, sinon le bouton ment
  assert.match(push, /const res = await post\('\/api\/push\/unsubscribe'[^\n]*\n\s*if \(!res\.ok\) throw/);
});

test('style.css : champs de formulaire à 16 px minimum (pas de zoom automatique sur iPhone)', () => {
  const css = read('shared/style.css');
  assert.match(css, /input, textarea, select \{ font-size: max\(16px, 1rem\); \}/);
});

test('admin.html : toute saisie est étiquetée (aria-label, label for ou label englobant une seule saisie)', () => {
  const html = read('admin.html');
  const orphans = [];
  for (const m of html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)) {
    const controls = m[1].match(/<(input|select|textarea)\b[^>]*>/g) || [];
    const visible = controls.filter((c) => !/type="(hidden|file)"/.test(c));
    if (visible.length > 1) orphans.push(visible.slice(1).map((c) => (c.match(/name="([^"]+)"/) || [])[1]).join(','));
  }
  assert.deepEqual(orphans, []);
});

test('JS du front : pas d’URL blob: (la CSP img-src ne les autorise pas, la photo de profil ne se chargeait pas)', () => {
  const { securityHeaders } = require('../../server/core/security');
  const headers = {};
  securityHeaders()({ path: '/', secure: false }, { set: (h) => Object.assign(headers, h) }, () => {});
  const imgSrc = headers['Content-Security-Policy'].match(/img-src ([^;]+)/)[1];
  if (imgSrc.includes('blob:')) return;
  const files = fs.readdirSync(PUBLIC, { recursive: true }).filter((f) => f.endsWith('.js') && !f.includes('vendor'));
  for (const f of files) assert.doesNotMatch(read(f), /createObjectURL/, f);
});
