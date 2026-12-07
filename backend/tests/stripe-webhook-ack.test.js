const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const Stripe = require('stripe');
const models = require('../models');
const { stripeWebhookHandler } = require('../routes/payments');
const { processDueReminders } = require('../utils/reminders');

// Le webhook met l'e-mail en file DANS sa transaction puis répond : un SMTP
// lent (2 s avant le 250 final) ne retarde plus l'acquittement, et un
// redémarrage juste après le 200 ne perd pas l'envoi puisque la ligne de file
// est déjà commitée.
const SMTP_DELAY_MS = 2000;
const ACK_BUDGET_MS = 1000;

const previousEnvironment = {
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: process.env.SMTP_PORT,
  SMTP_SECURE: process.env.SMTP_SECURE,
  SMTP_FROM: process.env.SMTP_FROM
};

function sign(payload) {
  return Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET
  });
}

/** Petit serveur SMTP qui accepte le message puis traîne avant le 250 final. */
function startSlowSmtp(delayMs) {
  const sockets = new Set();
  const delivered = [];
  let resolveDelivery;
  const delivery = new Promise((resolve, reject) => {
    resolveDelivery = resolve;
    const timer = setTimeout(
      () => reject(new Error(`Aucun e-mail livré en ${delayMs + 8000} ms`)),
      delayMs + 8000
    );
    timer.unref();
  });

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffer = '';
    let inData = false;
    let message = '';
    let recipients = [];
    const write = (line) => {
      if (!socket.destroyed) socket.write(`${line}\r\n`);
    };

    write('220 slow-smtp ESMTP ready');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);

        if (inData) {
          if (line === '.') {
            inData = false;
            const captured = { recipients, message };
            recipients = [];
            message = '';
            setTimeout(() => {
              write('250 2.0.0 Ok: queued');
              delivered.push(captured);
              resolveDelivery(captured);
            }, delayMs);
          } else {
            message += `${line}\r\n`;
          }
          continue;
        }

        const command = line.toUpperCase();
        if (command.startsWith('EHLO') || command.startsWith('HELO')) {
          write('250-slow-smtp');
          write('250-8BITMIME');
          write('250 SMTPUTF8');
        } else if (command.startsWith('MAIL FROM')) {
          write('250 2.1.0 Ok');
        } else if (command.startsWith('RCPT TO')) {
          recipients.push(line.slice(line.indexOf(':') + 1).replace(/[<>]/g, '').trim());
          write('250 2.1.5 Ok');
        } else if (command.startsWith('DATA')) {
          inData = true;
          write('354 End data with <CR><LF>.<CR><LF>');
        } else if (command.startsWith('QUIT')) {
          write('221 Bye');
          socket.end();
        } else {
          write('250 Ok');
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, sockets, delivery, delivered }));
  });
}

function fakeTransaction() {
  return {
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    commit: async function commit() { this.finished = true; },
    rollback: async function rollback() { this.finished = true; }
  };
}

function stubModels(context) {
  const order = {
    id: 42,
    userId: 7,
    status: 'pending_payment',
    total: '20.00',
    totalMinor: 2000,
    currency: 'EUR',
    stripeCheckoutSessionId: 'cs_ack',
    updates: [],
    async update(values) {
      this.updates.push(values);
      Object.assign(this, values);
    }
  };
  const reader = {
    id: 7,
    email: 'reader@example.test',
    firstName: 'Amina',
    lastName: 'B.',
    language: 'fr'
  };
  const queue = [];
  const patches = {
    'sequelize.transaction': async () => fakeTransaction(),
    'ScheduledReminder.bulkCreate': async (rows) => {
      for (const row of rows) {
        queue.push({
          id: queue.length + 1,
          status: 'pending',
          sentAt: null,
          ...row,
          async update(values) {
            Object.assign(this, values);
          }
        });
      }
      return rows;
    },
    'ScheduledReminder.findAll': async ({ limit = 100 } = {}) => queue
      .filter((row) => row.status === 'pending')
      .slice(0, limit)
      .map((row) => ({ id: row.id })),
    'ScheduledReminder.findByPk': async (id) => queue.find((row) => row.id === id) || null,
    'StoreOrder.findByPk': async () => order,
    'StoreOrderItem.findAll': async () => [],
    'StoreCart.findOne': async () => null,
    'StoreCartItem.destroy': async () => 0,
    'StoreOrderEvent.create': async (values) => values,
    'Entitlement.findOne': async () => null,
    'Entitlement.create': async (values) => values,
    'StripeEvent.findOrCreate': async () => [{ update: async () => {} }, true],
    'ProcessedWebhookEvent.findOrCreate': async () => [{}, true],
    'User.findByPk': async () => reader,
    'EmailTemplate.findOne': async () => ({
      code: 'order_confirmation',
      isActive: true,
      translations: {
        fr: {
          subject: 'Order {{orderId}} confirmed',
          body: 'Thanks {{firstName}}, order {{orderId}} is confirmed. {{actionUrl}}'
        }
      }
    })
  };
  const restore = [];
  for (const [path, replacement] of Object.entries(patches)) {
    const [modelName, method] = path.split('.');
    restore.push([modelName, method, models[modelName][method]]);
    models[modelName][method] = replacement;
  }
  context.after(() => {
    for (const [modelName, method, original] of restore) models[modelName][method] = original;
  });
  return { order, reader, queue };
}

test('un SMTP lent ne retarde pas l’acquittement : l’e-mail attend dans la file', async (context) => {
  const smtp = await startSlowSmtp(SMTP_DELAY_MS);
  context.after(() => new Promise((resolve) => {
    for (const socket of smtp.sockets) socket.destroy();
    smtp.server.close(resolve);
  }));

  process.env.STRIPE_SECRET_KEY = 'sk_test_ack_decoupling';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_ack_decoupling';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtp.server.address().port);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_FROM = 'Boutique <shop@example.test>';
  context.after(() => {
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const { order, queue } = stubModels(context);
  const payload = JSON.stringify({
    id: 'evt_ack_decoupling',
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_ack',
        mode: 'payment',
        payment_status: 'paid',
        amount_total: 2000,
        currency: 'eur',
        metadata: { orderId: '42' }
      }
    }
  });

  const response = { status: 200, body: undefined };
  const reply = {
    status(value) { response.status = value; return this; },
    json(value) { response.body = value; return this; }
  };
  const request = {
    method: 'POST',
    originalUrl: '/api/v1/payments/webhook',
    url: '/api/v1/payments/webhook',
    ip: '127.0.0.1',
    headers: {},
    body: Buffer.from(payload),
    get(name) {
      return String(name).toLowerCase() === 'stripe-signature' ? sign(payload) : undefined;
    }
  };

  const startedAt = process.hrtime.bigint();
  await stripeWebhookHandler(request, reply);
  const ackMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { received: true });
  assert.equal(order.status, 'fulfilled');
  assert.ok(
    ackMs < ACK_BUDGET_MS,
    `acquittement ${Math.round(ackMs)} ms avec un SMTP retardé de ${SMTP_DELAY_MS} ms`
  );

  // La durabilité est acquise avant la réponse : la ligne de file existe déjà.
  assert.equal(queue.length, 1);
  assert.equal(queue[0].code, 'order_confirmation');
  assert.equal(queue[0].userId, 7);
  assert.equal(queue[0].preferenceCategory, 'transactional');
  assert.equal(queue[0].status, 'pending');
  assert.equal(queue[0].metadata.orderId, 42);
  assert.match(queue[0].dedupeKey, /^order-confirmation:42:7$/);

  // Le processeur de file envoie ensuite le message, toujours avec le SMTP lent.
  const { sent } = await processDueReminders({ now: new Date(Date.now() + 1000) });
  assert.equal(sent, 1);
  assert.equal(queue[0].status, 'sent');

  const delivered = await smtp.delivery;
  assert.deepEqual(delivered.recipients, ['reader@example.test']);
  assert.match(delivered.message, /^To:.*reader@example\.test/im);
  assert.match(delivered.message, /^Subject: Order 42 confirmed/im);
});
