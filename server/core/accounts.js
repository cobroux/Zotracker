'use strict';

/** Liste des comptes (accounts.json) : identité, statut et accès de chaque coureur. */
const crypto = require('crypto');
const path = require('path');
const { readJson, writeJson } = require('./store');

const SLUG = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

/** Lève une erreur si le nom d'adresse n'est pas utilisable. */
function assertSlug(slug) {
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw new Error('Nom d’adresse invalide : 3 à 30 caractères, a-z, 0-9 et tiret (ni au début ni à la fin).');
}

class Accounts {
  constructor(dir) {
    this.file = path.join(dir, 'accounts.json');
    this.accounts = readJson(this.file) || [];
  }

  list() {
    return [...this.accounts];
  }

  byId(id) {
    return this.accounts.find((a) => a.id === id) || null;
  }

  bySlug(slug) {
    return this.accounts.find((a) => a.slug === slug) || null;
  }

  /** `fields.id` : seulement un identifiant déjà généré par le serveur (dossier créé avant la ligne). */
  add(fields) {
    const account = {
      id: fields.id || crypto.randomUUID(),
      email: fields.email || null,
      slug: fields.slug,
      role: fields.role || 'runner',
      status: fields.status || 'pending',
      passwordHash: fields.passwordHash || null,
      sessionVersion: fields.sessionVersion || 1,
      totp: fields.totp || null,
      createdAt: Date.now(),
    };
    this.assertFree(account);
    this.replace([...this.accounts, account]);
    return account;
  }

  update(id, changes) {
    const current = this.byId(id);
    if (!current) throw new Error('Compte inconnu');
    const account = { ...current, ...changes, id };
    this.assertFree(account);
    this.replace(this.accounts.map((a) => (a.id === id ? account : a)));
    return account;
  }

  assertFree({ id, slug }) {
    assertSlug(slug);
    if (this.accounts.some((a) => a.slug === slug && a.id !== id)) throw new Error('Nom d’adresse déjà pris.');
  }

  /** Le disque d'abord : si l'écriture échoue, la mémoire garde l'ancienne liste. */
  replace(accounts) {
    writeJson(this.file, accounts);
    this.accounts = accounts;
  }
}

module.exports = { Accounts, SLUG, assertSlug };
