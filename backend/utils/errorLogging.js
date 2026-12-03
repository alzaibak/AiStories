'use strict';

const PRODUCTION = 'production';

function currentEnvironment() {
  return String(process.env.NODE_ENV || '').trim().toLowerCase();
}

function isProduction() {
  return currentEnvironment() === PRODUCTION;
}

function scalar(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) return value.trim();
  return undefined;
}

/**
 * Décrit une erreur pour la console sans exposer les données de la requête.
 *
 * Ne sont jamais recopiés : `parameters` (Sequelize y place les valeurs liées, dont
 * des hachages de mot de passe), `raw`/`request`/`headers`/`response` (le SDK Stripe
 * y place la requête HTTP complète, en-têtes d’authentification compris) et `config`
 * (identifiants de connexion). Le SQL est conservé sans ses paramètres : le texte de
 * la requête paramétrée ne contient pas les valeurs.
 *
 * La pile n’est ajoutée qu’hors production, car elle révèle chemins et versions.
 */
function describeError(error) {
  if (typeof error === 'string') return { message: error };
  if (!error || typeof error !== 'object') return { message: 'Erreur inconnue' };

  const description = {
    name: scalar(error.name) || 'Error',
    message: typeof error.message === 'string' ? error.message : String(error)
  };

  const code = scalar(error.code);
  if (code !== undefined) description.code = code;

  const parentCode = scalar(error.parent && error.parent.code);
  if (parentCode !== undefined && parentCode !== code) description.parentCode = parentCode;

  const type = scalar(error.type);
  if (type !== undefined) description.type = type;

  if (typeof error.status === 'number') description.status = error.status;
  else if (typeof error.statusCode === 'number') description.status = error.statusCode;

  if (typeof error.param === 'string') description.param = error.param;
  if (typeof error.sql === 'string') description.sql = error.sql;

  if (error.cause && error.cause !== error && typeof error.cause === 'object') {
    description.cause = {
      name: scalar(error.cause.name) || 'Error',
      message: typeof error.cause.message === 'string' ? error.cause.message : String(error.cause)
    };
    const causeCode = scalar(error.cause.code);
    if (causeCode !== undefined) description.cause.code = causeCode;
  }

  if (!isProduction() && typeof error.stack === 'string') description.stack = error.stack;

  return description;
}

function logError(label, error, details = {}) {
  console.error(label, { ...describeError(error), ...details });
}

module.exports = { describeError, logError, isProduction };
