const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_QUOTA_BYTES,
  quotaLimitBytes,
  storageQuotaState,
  assertStorageQuota
} = require('../utils/storageQuota');

function modelWithUsage(total) {
  return {
    received: [],
    async sum(column, options) {
      this.received.push({ column, options });
      return total;
    }
  };
}

function withQuota(value, run) {
  const previous = process.env.STORAGE_USER_QUOTA_BYTES;
  if (value === undefined) delete process.env.STORAGE_USER_QUOTA_BYTES;
  else process.env.STORAGE_USER_QUOTA_BYTES = String(value);
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete process.env.STORAGE_USER_QUOTA_BYTES;
      else process.env.STORAGE_USER_QUOTA_BYTES = previous;
    });
}

test('le quota par défaut est de 500 Mo et se lit depuis la configuration', async () => {
  await withQuota(undefined, () => {
    assert.equal(quotaLimitBytes(), DEFAULT_QUOTA_BYTES);
    assert.equal(DEFAULT_QUOTA_BYTES, 500 * 1024 * 1024);
  });
  await withQuota(1024, () => {
    assert.equal(quotaLimitBytes(), 1024);
  });
});

test('une valeur de quota invalide est refusée explicitement', async () => {
  for (const invalid of ['-1', 'abc', '1.5']) {
    await withQuota(invalid, () => {
      assert.throws(() => quotaLimitBytes(), (error) =>
        error.status === 503 && error.code === 'STORAGE_NOT_CONFIGURED');
    });
  }
});

test('0 désactive le quota', async () => {
  await withQuota(0, async () => {
    const MediaAsset = modelWithUsage(10 * 1024 * 1024);
    const state = await assertStorageQuota({ userId: 3, incomingBytes: 50 * 1024 * 1024, MediaAsset });
    assert.equal(state.limitBytes, 0);
    assert.equal(state.remainingBytes, Infinity);
  });
});

test('un envoi au-delà du quota est refusé avec 413 et le restant', async () => {
  await withQuota(1000, async () => {
    const MediaAsset = modelWithUsage(900);
    await assert.rejects(
      assertStorageQuota({ userId: 7, incomingBytes: 200, MediaAsset }),
      (error) => error.status === 413 &&
        error.code === 'STORAGE_QUOTA_EXCEEDED' &&
        error.quota.usedBytes === 900 &&
        error.quota.remainingBytes === 100 &&
        error.quota.incomingBytes === 200 &&
        error.remainingLabel === '100 o'
    );
    assert.equal(MediaAsset.received[0].column, 'size');
    assert.deepEqual(MediaAsset.received[0].options, { where: { uploadedBy: 7 } });
  });
});

test('un envoi qui tient exactement dans le quota est accepté', async () => {
  await withQuota(1000, async () => {
    const MediaAsset = modelWithUsage(900);
    const state = await assertStorageQuota({ userId: 7, incomingBytes: 100, MediaAsset });
    assert.equal(state.remainingBytes, 0);
  });
});

test('le quota restant reflète l’usage courant', async () => {
  await withQuota(5000, async () => {
    const MediaAsset = modelWithUsage(1200);
    const state = await storageQuotaState({ userId: 9, MediaAsset });
    assert.deepEqual(
      { limitBytes: state.limitBytes, usedBytes: state.usedBytes, remainingBytes: state.remainingBytes },
      { limitBytes: 5000, usedBytes: 1200, remainingBytes: 3800 }
    );
  });
});
