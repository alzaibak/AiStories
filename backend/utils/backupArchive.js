'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function formatTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function slug(value) {
  return String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Liste récursivement les fichiers d'un dossier (les liens symboliques sont ignorés,
 * le stockage privé n'en contient pas).
 */
async function listFiles(root) {
  const files = [];
  const walk = async (directory, prefix) => {
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(absolute, relative);
      else if (entry.isFile()) {
        const stat = await fsp.stat(absolute);
        files.push({ path: relative, absolute, bytes: stat.size });
      }
    }
  };
  await walk(root, '');
  files.sort((left, right) => left.path.localeCompare(right.path, 'en'));
  return files;
}

function executableNames(name) {
  return process.platform === 'win32' ? [`${name}.exe`, name] : [name];
}

function findInPath(name) {
  const directories = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const directory of directories) {
    for (const executable of executableNames(name)) {
      const candidate = path.join(directory, executable);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function windowsInstallRoots() {
  if (process.platform !== 'win32') return [];
  const roots = [];
  for (const base of ['C:\\Program Files\\MySQL', 'C:\\Program Files (x86)\\MySQL']) {
    try {
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (entry.isDirectory()) roots.push(path.join(base, entry.name, 'bin'));
      }
    } catch {
      // Dossier absent : on continue.
    }
  }
  roots.push('C:\\xampp\\mysql\\bin');
  try {
    const wampRoot = 'C:\\wamp64\\bin\\mysql';
    for (const entry of fs.readdirSync(wampRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) roots.push(path.join(wampRoot, entry.name, 'bin'));
    }
  } catch {
    // WampServer absent : on continue.
  }
  return roots;
}

/**
 * Localise un binaire client MySQL (`mysqldump`, `mysql`). L'ordre est :
 * 1. la variable d'environnement (MYSQLDUMP_PATH / MYSQL_CLIENT_PATH),
 * 2. le PATH,
 * 3. les emplacements d'installation Windows courants (MySQL Installer, XAMPP, WampServer).
 */
function findMysqlBinary(name, environmentKey) {
  const override = process.env[environmentKey];
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(`${environmentKey} pointe vers un fichier absent : ${override}`);
    }
    return override;
  }

  const fromPath = findInPath(name);
  if (fromPath) return fromPath;

  for (const directory of windowsInstallRoots()) {
    for (const executable of executableNames(name)) {
      const candidate = path.join(directory, executable);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  throw new Error(
    `Binaire « ${name} » introuvable. Installez les clients MySQL ou définissez ${environmentKey} `
    + `(exemple Windows : ${environmentKey}="C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\${name}.exe").`
  );
}

function quoteOptionValue(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Écrit un fichier d'options MySQL temporaire : le mot de passe ne passe jamais
 * par la ligne de commande (visible dans la liste des processus).
 */
async function writeMysqlDefaultsFile({ host, port, user, password }) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'ai-stories-mysql-'));
  const file = path.join(directory, 'client.cnf');
  const lines = [
    '[client]',
    `host=${quoteOptionValue(host)}`,
    `port=${port}`,
    `user=${quoteOptionValue(user)}`,
    `password=${quoteOptionValue(password)}`,
    ''
  ];
  await fsp.writeFile(file, lines.join('\n'), { mode: 0o600 });
  return {
    file,
    cleanup: () => fsp.rm(directory, { recursive: true, force: true })
  };
}

function resolveInside(baseDirectory, relativePath, label) {
  const resolved = path.resolve(baseDirectory, ...relativePath.split('/'));
  const relative = path.relative(baseDirectory, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Chemin hors du dossier de sauvegarde (${label}) : ${relativePath}`);
  }
  return resolved;
}

module.exports = {
  formatTimestamp,
  slug,
  sha256File,
  listFiles,
  findMysqlBinary,
  writeMysqlDefaultsFile,
  resolveInside
};
