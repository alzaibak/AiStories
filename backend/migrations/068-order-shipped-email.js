/**
 * Modèle d'e-mail « commande expédiée ». L'envoi est mis en file quand une
 * commande passe au statut d'expédition ; la facture PDF y est jointe par le
 * processeur de file.
 */
const ADDITIONS = [
  ['order_shipped', {
    ar: {
      subject: 'تم شحن طلبك {{orderId}}',
      body: 'مرحبًا {{firstName}},\nتم شحن طلبك {{orderId}}.\n\nرقم التتبع: {{trackingNumber}}\n{{items}}\nالتوصيل: {{shippingAddress}}\nالإجمالي: {{total}} {{currency}}\n\nستجد الفاتورة مرفقة بهذه الرسالة.\n{{actionUrl}}'
    },
    en: {
      subject: 'Your order {{orderId}} has shipped',
      body: 'Hello {{firstName}},\nYour order {{orderId}} has shipped.\n\nTracking number: {{trackingNumber}}\n{{items}}\nDelivery: {{shippingAddress}}\nTotal: {{total}} {{currency}}\n\nYou will find the invoice attached to this email.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Votre commande {{orderId}} a été expédiée',
      body: 'Bonjour {{firstName}},\nVotre commande {{orderId}} a été expédiée.\n\nNuméro de suivi : {{trackingNumber}}\n{{items}}\nLivraison : {{shippingAddress}}\nTotal : {{total}} {{currency}}\n\nVous trouverez la facture en pièce jointe.\n{{actionUrl}}'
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
  ADDITIONS,

  async up({ queryInterface }) {
    if (!await tableExists(queryInterface, 'email_templates')) return;
    const now = new Date();
    const [existing] = await queryInterface.sequelize.query('SELECT code FROM email_templates');
    const codes = new Set(existing.map((row) => row.code));
    const missing = ADDITIONS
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
    await queryInterface.bulkDelete('email_templates', { code: ADDITIONS.map(([code]) => code) });
  }
};
