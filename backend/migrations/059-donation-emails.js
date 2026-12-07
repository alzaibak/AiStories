/* Donation failure and campaign completion e-mails (AR/EN/FR). */

const TEMPLATE_CODES = ['donation_failed', 'campaign_completed'];

const TEMPLATES = [
  ['donation_failed', {
    ar: {
      subject: 'لم يكتمل تبرعك',
      body: 'مرحبًا {{firstName}}، لم يكتمل تبرعك بمبلغ {{amount}} {{currency}}. لم يُخصم أي مبلغ. يمكنك المحاولة مرة أخرى عندما تكون جاهزًا.\n{{actionUrl}}'
    },
    en: {
      subject: 'Your donation was not completed',
      body: 'Hello {{firstName}}, your donation of {{amount}} {{currency}} was not completed. Nothing was charged. You can try again whenever you are ready.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Votre don n’a pas abouti',
      body: 'Bonjour {{firstName}}, votre don de {{amount}} {{currency}} n’a pas abouti. Aucun montant n’a été débité. Vous pouvez réessayer quand vous le souhaitez.\n{{actionUrl}}'
    }
  }],
  ['campaign_completed', {
    ar: {
      subject: 'اكتملت الحملة: {{campaign}}',
      body: 'مرحبًا {{firstName}}، اكتملت حملة {{campaign}}. جمعت {{raised}} {{currency}} من هدف {{goal}} {{currency}}. شكرًا لدعمك ومتابعتك.\n{{actionUrl}}'
    },
    en: {
      subject: 'Campaign completed: {{campaign}}',
      body: 'Hello {{firstName}}, the campaign {{campaign}} is complete. It raised {{raised}} {{currency}} of its {{goal}} {{currency}} goal. Thank you for supporting it.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Campagne terminée : {{campaign}}',
      body: 'Bonjour {{firstName}}, la campagne {{campaign}} est terminée. Elle a collecté {{raised}} {{currency}} sur un objectif de {{goal}} {{currency}}. Merci de l’avoir soutenue.\n{{actionUrl}}'
    }
  }]
];

async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

module.exports = {
  TEMPLATES,

  async up({ queryInterface }) {
    if (!await tableExists(queryInterface, 'email_templates')) return;
    const [existing] = await queryInterface.sequelize.query('SELECT code FROM email_templates');
    const codes = new Set(existing.map((row) => row.code));
    const now = new Date();
    const missing = TEMPLATES
      .filter(([code]) => !codes.has(code))
      .map(([code, translations]) => ({
        code,
        translations: JSON.stringify(translations),
        isActive: true,
        createdAt: now,
        updatedAt: now
      }));
    if (missing.length) await queryInterface.bulkInsert('email_templates', missing);
  },

  async down({ queryInterface }) {
    if (!await tableExists(queryInterface, 'email_templates')) return;
    // Removes only the two templates this migration owns. If a row with the
    // same code already existed, it is removed as well: delete it from the
    // admin before rolling back if it must be kept.
    await queryInterface.bulkDelete('email_templates', { code: TEMPLATE_CODES });
  }
};
