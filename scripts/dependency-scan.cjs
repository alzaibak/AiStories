#!/usr/bin/env node
'use strict';

/*
 * Scan des dépendances des deux projets npm du dépôt.
 *
 * Seuils alignés sur .github/workflows/dependency-audit.yml :
 * - production (--omit=dev) : échec à partir de « high » ;
 * - arbre complet, développement inclus : échec sur les critiques.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PROJECTS = [
  { name: 'racine (front + outillage)', directory: ROOT },
  { name: 'backend (API)', directory: path.join(ROOT, 'backend') }
];

function vulnerabilityCounts(report) {
  const counts = report?.metadata?.vulnerabilities;
  if (!counts) return null;
  return {
    info: Number(counts.info) || 0,
    low: Number(counts.low) || 0,
    moderate: Number(counts.moderate) || 0,
    high: Number(counts.high) || 0,
    critical: Number(counts.critical) || 0
  };
}

function evaluateAudit(report, { productionOnly = false } = {}) {
  const counts = vulnerabilityCounts(report);
  if (!counts) {
    throw new Error('Rapport npm audit invalide : métadonnées de vulnérabilités absentes.');
  }
  const blocking = productionOnly ? counts.high + counts.critical : counts.critical;
  return { passed: blocking === 0, blocking, counts };
}

function npmInvocation() {
  const npmCli = process.env.npm_execpath;
  if (npmCli && fs.existsSync(npmCli)) {
    return { command: process.execPath, args: [npmCli], shell: false };
  }
  if (process.platform === 'win32') {
    return { command: 'npm.cmd', args: [], shell: true };
  }
  return { command: 'npm', args: [], shell: false };
}

function runAudit(directory, { productionOnly }) {
  const npm = npmInvocation();
  const auditArgs = ['audit', '--json', ...(productionOnly ? ['--omit=dev'] : [])];
  const result = spawnSync(npm.command, [...npm.args, ...auditArgs], {
    cwd: directory,
    encoding: 'utf8',
    shell: npm.shell,
    env: process.env,
    maxBuffer: 10 * 1024 * 1024
  });
  if (result.error) {
    throw new Error(`Impossible de lancer npm audit dans ${directory} : ${result.error.message}`);
  }
  const raw = (result.stdout || '').trim();
  let report;
  try {
    report = JSON.parse(raw);
  } catch {
    const detail = (result.stderr || raw || 'aucune sortie').trim().slice(0, 500);
    throw new Error(`Sortie npm audit illisible dans ${directory} : ${detail}`);
  }
  if (!report.metadata?.vulnerabilities) {
    const detail = report.error?.summary || report.error?.detail || 'rapport incomplet';
    throw new Error(`npm audit a échoué dans ${directory} : ${detail}`);
  }
  return evaluateAudit(report, { productionOnly });
}

function scanProject(project) {
  return {
    ...project,
    production: runAudit(project.directory, { productionOnly: true }),
    all: runAudit(project.directory, { productionOnly: false })
  };
}

function main() {
  let failed = false;
  console.log('Scan des dépendances npm (racine et backend)');
  for (const project of PROJECTS) {
    try {
      const result = scanProject(project);
      console.log(`\n${result.name}`);
      console.log(`  production : ${result.production.counts.high} high, ${result.production.counts.critical} critical`);
      console.log(`  avec développement : ${result.all.counts.critical} critical (${result.all.counts.high} high)`);
      if (!result.production.passed || !result.all.passed) failed = true;
    } catch (error) {
      failed = true;
      console.error(`\n${project.name} : ECHEC — ${error.message}`);
    }
  }
  if (failed) {
    console.error('\nScan en échec : vulnérabilités bloquantes ou audit impossible.');
    process.exitCode = 1;
  } else {
    console.log('\nScan terminé : aucune vulnérabilité bloquante.');
  }
}

if (require.main === module) main();

module.exports = { vulnerabilityCounts, evaluateAudit, scanProject };
