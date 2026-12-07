const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

function loadEnvironment() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;

  const fileValues = dotenv.parse(fs.readFileSync(envPath));
  for (const [key, value] of Object.entries(fileValues)) {
    if (!process.env[key]?.trim()) process.env[key] = value;
  }
}

// Variables sans valeur par défaut exploitable : le serveur ne doit jamais
// démarrer avec l'une d'elles absente, sous peine d'échec tardif et opaque.
const REQUIRED_VARIABLES = [
  'MYSQL_HOST',
  'MYSQL_PORT',
  'MYSQL_DATABASE',
  'MYSQL_USER',
  'MYSQL_PASSWORD',
  'JWT_SECRET_KEY',
  'OTP_HASH_SECRET',
  'CLIENT_URL',
  'ADMIN_URL'
];

const MIN_SECRET_LENGTH = 64;

/**
 * Liste les problèmes de configuration. Ne renvoie que des noms de variables :
 * aucune valeur, longueur ou empreinte de secret n'est exposée.
 */
function environmentProblems(env = process.env) {
  const problems = [];
  const read = (name) => (typeof env[name] === 'string' ? env[name].trim() : '');

  for (const name of REQUIRED_VARIABLES) {
    if (!read(name)) problems.push(`${name} est absente ou vide.`);
  }

  const jwtSecret = read('JWT_SECRET_KEY');
  const otpSecret = read('OTP_HASH_SECRET');
  if (jwtSecret && jwtSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`JWT_SECRET_KEY doit contenir au moins ${MIN_SECRET_LENGTH} caractères.`);
  }
  if (otpSecret && otpSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`OTP_HASH_SECRET doit contenir au moins ${MIN_SECRET_LENGTH} caractères.`);
  }
  if (jwtSecret && otpSecret && jwtSecret === otpSecret) {
    problems.push('OTP_HASH_SECRET doit être différent de JWT_SECRET_KEY.');
  }

  const stripeKey = read('STRIPE_SECRET_KEY');
  if (stripeKey.startsWith('sk_live_') && env.NODE_ENV !== 'production') {
    problems.push(
      'STRIPE_SECRET_KEY est une clé live (sk_live_...) alors que NODE_ENV n’est pas « production » : ' +
      'utilisez une clé de test (sk_test_...) ou définissez NODE_ENV=production.'
    );
  }

  return problems;
}

/**
 * Garde-fou de démarrage : refuse de lancer le serveur si la configuration est
 * incomplète, avec un message qui ne cite que les noms de variables, puis sort
 * en code 1.
 */
function assertRequiredEnvironment(env = process.env) {
  const problems = environmentProblems(env);
  if (problems.length === 0) return;

  console.error('Configuration incomplète — le serveur ne démarre pas :');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('Renseignez backend/.env à partir de backend/.env.example. Aucune valeur secrète n’est affichée.');
  process.exit(1);
}

module.exports = { loadEnvironment, assertRequiredEnvironment, environmentProblems };
