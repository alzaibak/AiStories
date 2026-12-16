const test = require('node:test');
const assert = require('node:assert/strict');

const { csvCell, toCsv } = require('../utils/csv');
const returnsService = require('../utils/returns/service');
const models = require('../models');

test('les cellules CSV dangereuses sont neutralisées avant export', () => {
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
  assert.equal(csvCell('+SUM(A1:A2)'), '"\'+SUM(A1:A2)"');
  assert.equal(csvCell('-2+3'), '"\'-2+3"');
  assert.equal(csvCell('@cmd'), '"\'@cmd"');
  assert.equal(csvCell('\t=1+1'), '"\'\t=1+1"');
  assert.equal(csvCell('  =HYPERLINK("http://evil.test")'), '"\'  =HYPERLINK(""http://evil.test"")"');
  assert.equal(csvCell('Ligne 1\r\nLigne 2'), '"Ligne 1 Ligne 2"');
  assert.equal(csvCell('Nom "cité"'), '"Nom ""cité"""');
  assert.equal(csvCell('Texte normal'), '"Texte normal"');
  assert.equal(csvCell(42), '"42"');
  assert.equal(csvCell(null), '""');
});

test('toCsv et l’export des retours neutralisent les formules', () => {
  assert.equal(
    toCsv([['Client', 'Suivi'], ['=cmd|calc', '+1+1']]),
    '"Client","Suivi"\n"\'=cmd|calc","\'+1+1"'
  );
  assert.equal(
    returnsService.toCsv([['=HYPERLINK("http://evil.test","clic")']]),
    '"\'=HYPERLINK(""http://evil.test"",""clic"")"'
  );
});

test('l’export CSV des acheteurs Mystery Box neutralise les formules', async () => {
  const originalFindBox = models.MysteryBox.findByPk;
  const originalFindPurchases = models.MysteryBoxPurchase.findAll;
  models.MysteryBox.findByPk = async () => ({ id: 9, slug: 'box-test' });
  models.MysteryBoxPurchase.findAll = async () => ([
    {
      id: 1,
      createdAt: new Date('2026-12-16T10:00:00.000Z'),
      status: 'paid',
      amountTotal: '10.00',
      currency: 'EUR',
      priceTier: 'standard',
      shippingStatus: 'shipped',
      carrier: '=cmd',
      trackingNumber: '+1+1',
      shippingAddress: {
        phone: '+33600000000',
        line1: '@SUM(A1:A2)',
        line2: '',
        city: '=HYPERLINK("http://evil.test")',
        postalCode: '75001',
        country: 'FR'
      },
      user: { firstName: '=1+1', lastName: 'Client', email: 'client@exemple.test' },
      boxSnapshot: { items: [{ displayName: '-2+3', quantity: 1 }] }
    }
  ]);
  try {
    const router = require('../routes/mysteryBox');
    const layer = router.stack.find((entry) =>
      entry.route?.path === '/admin/mystery-boxes/:id/export.csv' && entry.route.methods.get
    );
    assert.ok(layer, 'route export Mystery Box introuvable');
    const handler = layer.route.stack.at(-1).handle;
    let body = '';
    const res = {
      setHeader() {},
      send(value) { body = String(value); }
    };
    await handler({
      params: { id: '9' },
      query: {},
      body: {},
      headers: {},
      method: 'GET',
      originalUrl: '/api/v1/admin/mystery-boxes/9/export.csv'
    }, res, (error) => { throw error; });
    const row = body.replace(/^\uFEFF/, '').split('\r\n')[1];
    assert.ok(row.includes('"\'=1+1 Client"'), row);
    assert.ok(row.includes('"\'+33600000000"'), row);
    assert.ok(row.includes('"\'@SUM(A1:A2)"'), row);
    assert.ok(row.includes('"\'=HYPERLINK(""http://evil.test"")"'), row);
    assert.ok(row.includes('"\'=cmd"'), row);
    assert.ok(row.includes('"\'+1+1"'), row);
    assert.ok(row.includes('"\'-2+3 x1"'), row);
  } finally {
    models.MysteryBox.findByPk = originalFindBox;
    models.MysteryBoxPurchase.findAll = originalFindPurchases;
  }
});
