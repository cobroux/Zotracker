'use strict';

/** Ouverture et fermeture des flux temps réel d'un espace (un Set de réponses par type de flux). */

/** Inscrit un flux et le retire dès qu'il se ferme ou échoue. */
function addStream(set, res) {
  const drop = () => set.delete(res);
  res.on('close', drop);
  // sans écouteur, une écriture sur un flux déjà fermé arrêterait le serveur
  res.on('error', drop);
  set.add(res);
}

/** Coupe tous les flux. Retirés d'abord : un lecteur bloqué ne doit plus recevoir de diffusion. */
function closeStreams(set) {
  const open = [...set];
  set.clear();
  for (const res of open) res.destroy(); // pas end() : il attendrait qu'un lecteur bloqué ait tout lu
}

module.exports = { addStream, closeStreams };
