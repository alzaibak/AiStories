'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { entitlementIsActive, entitlementGrantValues } = require('../utils/entitlementGrant');

const now = new Date('2026-12-05T12:00:00Z');
const item = { language: 'fr' };

test('an active entitlement keeps its download counters', () => {
  const active = {
    revokedAt: null,
    startsAt: new Date('2026-11-01T00:00:00Z'),
    expiresAt: null,
    downloadCount: 4,
    downloadLimit: 1,
    contentLanguage: 'ar'
  };
  assert.equal(entitlementIsActive(active, now), true);
  assert.equal(entitlementGrantValues(item, active, now), null);
});

test('a revoked entitlement is reopened with a fresh counter', () => {
  const revoked = {
    revokedAt: new Date('2026-12-01T00:00:00Z'),
    startsAt: new Date('2026-11-01T00:00:00Z'),
    expiresAt: null,
    downloadCount: 3,
    downloadLimit: 1,
    contentLanguage: 'ar'
  };
  assert.equal(entitlementIsActive(revoked, now), false);
  assert.deepEqual(entitlementGrantValues(item, revoked, now), {
    revokedAt: null,
    startsAt: now,
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: 'fr'
  });
});

test('reopening a revoked right keeps a future end date', () => {
  const revoked = {
    revokedAt: new Date('2026-12-01T00:00:00Z'),
    startsAt: new Date('2026-11-01T00:00:00Z'),
    expiresAt: new Date('2027-01-01T00:00:00Z'),
    downloadCount: 2,
    downloadLimit: 1,
    contentLanguage: 'ar'
  };
  assert.equal(entitlementIsActive(revoked, now), false);
  const values = entitlementGrantValues(item, revoked, now);
  assert.equal(values.downloadCount, 0);
  assert.equal(values.startsAt, now);
  assert.ok(!('expiresAt' in values), 'a future end date must survive the reopen');
  assert.equal(values.contentLanguage, 'fr');
});

test('an expired entitlement is granted again with a fresh counter', () => {
  const expired = {
    revokedAt: null,
    startsAt: new Date('2026-11-01T00:00:00Z'),
    expiresAt: new Date('2026-12-01T00:00:00Z'),
    downloadCount: 2,
    downloadLimit: 1,
    contentLanguage: null
  };
  assert.equal(entitlementIsActive(expired, now), false);
  const values = entitlementGrantValues(item, expired, now);
  assert.equal(values.downloadCount, 0);
  assert.equal(values.startsAt, now);
  assert.equal(values.expiresAt, null, 'a past end date must be cleared to reopen the right');
  assert.equal(values.contentLanguage, 'fr');
});

test('a not-yet-started entitlement does not count as active', () => {
  const future = {
    revokedAt: null,
    startsAt: new Date('2027-01-01T00:00:00Z'),
    expiresAt: null,
    downloadCount: 0,
    downloadLimit: 1
  };
  assert.equal(entitlementIsActive(future, now), false);
});

test('a missing entitlement is created with a first counter', () => {
  assert.equal(entitlementIsActive(null, now), false);
  assert.deepEqual(entitlementGrantValues(item, null, now), {
    revokedAt: null,
    startsAt: now,
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: 'fr'
  });
});
