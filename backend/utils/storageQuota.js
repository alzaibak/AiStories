'use strict';

const DEFAULT_QUOTA_BYTES = 500 * 1024 * 1024;

/** 0 désactive le quota (utile en développement et pour les grosses migrations). */
function quotaLimitBytes() {
  const configured = process.env.STORAGE_USER_QUOTA_BYTES;
  if (configured === undefined || configured === '') return DEFAULT_QUOTA_BYTES;
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    const error = new Error('STORAGE_USER_QUOTA_BYTES doit être un entier positif ou nul.');
    error.status = 503;
    error.code = 'STORAGE_NOT_CONFIGURED';
    throw error;
  }
  return limit;
}

function formatBytes(bytes) {
  const units = ['o', 'Ko', 'Mo', 'Go'];
  let value = Math.max(0, Number(bytes) || 0);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${Math.round(value * 10) / 10} ${units[index]}`;
}

function quotaExceededError(quota) {
  const error = new Error('Le quota de stockage du compte est atteint.');
  error.status = 413;
  error.code = 'STORAGE_QUOTA_EXCEEDED';
  error.quota = {
    limitBytes: quota.limitBytes,
    usedBytes: quota.usedBytes,
    remainingBytes: quota.remainingBytes,
    incomingBytes: quota.incomingBytes || 0
  };
  error.remainingLabel = formatBytes(quota.remainingBytes);
  return error;
}

async function userStorageUsage({ userId, MediaAsset }) {
  const total = await MediaAsset.sum('size', { where: { uploadedBy: userId } });
  return Number(total) || 0;
}

async function storageQuotaState({ userId, MediaAsset }) {
  const limitBytes = quotaLimitBytes();
  const usedBytes = await userStorageUsage({ userId, MediaAsset });
  return {
    limitBytes,
    usedBytes,
    remainingBytes: limitBytes ? Math.max(0, limitBytes - usedBytes) : Infinity
  };
}

/**
 * Refuse l'envoi avant toute écriture définitive. `incomingBytes` est la taille
 * réellement stockée (après compression éventuelle).
 */
async function assertStorageQuota({ userId, incomingBytes, MediaAsset }) {
  const state = await storageQuotaState({ userId, MediaAsset });
  if (!state.limitBytes) return state;
  const incoming = Math.max(0, Number(incomingBytes) || 0);
  if (state.usedBytes + incoming > state.limitBytes) {
    throw quotaExceededError({ ...state, incomingBytes: incoming });
  }
  return { ...state, remainingBytes: state.limitBytes - state.usedBytes - incoming };
}

module.exports = {
  DEFAULT_QUOTA_BYTES,
  quotaLimitBytes,
  formatBytes,
  quotaExceededError,
  userStorageUsage,
  storageQuotaState,
  assertStorageQuota
};
