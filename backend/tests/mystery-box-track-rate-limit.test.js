const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');

const { app } = require('../index');
const { MysteryBox } = require('../models');

test('la route de suivi mystery box est limitée par IP', async (context) => {
  const originalFindOne = MysteryBox.findOne;
  const originalIncrement = MysteryBox.increment;
  let increments = 0;

  MysteryBox.findOne = async ({ where }) => ({ id: 7, slug: where.slug });
  MysteryBox.increment = async () => {
    increments += 1;
    return [[1]];
  };

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(async () => {
    MysteryBox.findOne = originalFindOne;
    MysteryBox.increment = originalIncrement;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const url = `http://127.0.0.1:${server.address().port}/api/v1/mystery-box/ramadan-box/track`;
  const track = () => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'view' })
  });

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const accepted = await track();
    assert.equal(accepted.status, 200, `tentative ${attempt + 1}`);
  }
  assert.equal(increments, 1, 'un même visiteur ne compte qu’une fois pour le même événement');

  const limited = await track();
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, 'RATE_LIMITED');
  assert.equal(increments, 1, 'une requête refusée ne doit pas incrémenter le compteur');
});
