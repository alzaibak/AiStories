'use strict';
/**
 * Instantané des décisions d'accès du détail d'une histoire (outil de dev).
 *
 * Pour un jeu de profils (invité, lecteur sans droit, lecteur abonné, relecteur)
 * et un jeu d'histoires, enregistre `parts[].status`, `accessible`, la
 * progression et la disponibilité des vidéos. Deux instantanés pris avant et
 * après une refonte se comparent avec `diff` : toute différence est un
 * changement de règle d'accès.
 *
 *   node scripts/perf/parts-status.js /tmp/avant-parts.json
 *
 * Variables : BENCH_BASE (défaut http://127.0.0.1:5020/api/v1), BENCH_USERS
 * (identifiants séparés par des virgules, défaut 2,12,17), BENCH_STORIES
 * (slugs séparés par des virgules).
 */
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
require('../../config/environment').loadEnvironment();

const BASE = process.env.BENCH_BASE || 'http://127.0.0.1:5020/api/v1';
const OUT = process.argv[2] || path.join(__dirname, 'parts-status.json');
const USERS = String(process.env.BENCH_USERS || '2,12,17').split(',').filter(Boolean).map(Number);
const STORIES = String(process.env.BENCH_STORIES || 'companionship-in-the-cave,honesty-in-the-library,gggg')
  .split(',').filter(Boolean);

const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'];

function tokenFor(user) {
  return jwt.sign({
    id: user.id,
    role: user.role,
    status: user.status,
    isAdmin: ['ADMIN', 'SUPER_ADMIN'].includes(user.role),
    aud: ADMIN_ROLES.includes(user.role) ? 'admin' : 'client',
    tokenVersion: user.tokenVersion || 0,
    jti: 'parts-status'
  }, process.env.JWT_SECRET_KEY, { expiresIn: '1h' });
}

function summarize(story) {
  return {
    slug: story.slug,
    isFree: story.isFree,
    collectionFree: story.collection?.isFree ?? null,
    progress: story.progress
      ? {
          completedParts: story.progress.completedParts,
          completedCount: story.progress.completedCount,
          totalParts: story.progress.totalParts,
          currentPartNumber: story.progress.currentPartNumber,
          finished: story.progress.finished,
          newPartAvailable: story.progress.newPartAvailable
        }
      : null,
    parts: (story.parts || []).map((part) => ({
      partNumber: part.partNumber,
      status: part.status,
      accessible: part.accessible,
      isFree: part.isFree
    })),
    videos: (story.videos || []).map((video) => ({
      id: video.id,
      partId: video.partId,
      isFree: video.isFree,
      playable: Boolean(video.videoUrl || video.mediaAssetId)
    }))
  };
}

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    database: process.env.MYSQL_DATABASE
  });
  const [rows] = await connection.query(
    `SELECT id, role, status, tokenVersion FROM users WHERE id IN (?) AND status = 'ACTIVE'`,
    [USERS]
  );
  await connection.end();

  const profiles = [{ label: 'guest', token: null, userId: null }];
  for (const user of rows) {
    profiles.push({ label: `user-${user.id}-${user.role}`, token: tokenFor(user), userId: user.id });
  }

  const snapshot = { base: BASE, takenAt: new Date().toISOString(), profiles: {} };
  for (const profile of profiles) {
    snapshot.profiles[profile.label] = { userId: profile.userId, stories: {} };
    for (const slug of STORIES) {
      const response = await fetch(`${BASE}/stories/${slug}?lang=fr`, {
        headers: {
          'x-forwarded-for': `10.9.${profiles.indexOf(profile)}.${STORIES.indexOf(slug) + 1}`,
          ...(profile.token ? { authorization: `Bearer ${profile.token}` } : {})
        }
      });
      const body = await response.json();
      snapshot.profiles[profile.label].stories[slug] =
        response.status === 200 ? summarize(body) : { status: response.status, body };
    }
  }

  fs.writeFileSync(OUT, JSON.stringify(snapshot, null, 2));
  for (const [label, value] of Object.entries(snapshot.profiles)) {
    const line = Object.entries(value.stories).map(([slug, story]) =>
      `${slug}: ${story.parts ? story.parts.map((part) => part.status).join(',') : `HTTP ${story.status}`}`
    ).join(' | ');
    console.log(`${label.padEnd(20)} ${line}`);
  }
  console.log(`\nJSON: ${OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
