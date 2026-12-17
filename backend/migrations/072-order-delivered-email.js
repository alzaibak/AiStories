/**
 * Modèle d'e-mail « commande livrée ». L'envoi est mis en file quand une
 * commande passe au statut delivered ; il contient le lien de demande de
 * retour et la politique de retour, et le processeur joint la facture PDF.
 */
const ADDITIONS = [
  ['order_delivered', {
    ar: {
      subject: 'تم توصيل طلبك {{orderId}}',
      body: 'مرحبًا {{firstName}},\nتم توصيل طلبك {{orderId}}.\n\nرقم التتبع: {{trackingNumber}}\n{{items}}\nالإجمالي: {{total}} {{currency}}\n\nيمكنك طلب إرجاع خلال {{returnWindowDays}} يومًا من تاريخ التسليم:\n{{returnUrl}}\n\nسياسة الإرجاع:\n{{returnPolicy}}\n\nالشروط:\n{{returnConditions}}\n\nاقرأ سياسة الإرجاع كاملة:\n{{returnPolicyUrl}}\n\nستجد الفاتورة مرفقة بهذه الرسالة.\n{{actionUrl}}'
    },
    en: {
      subject: 'Your order {{orderId}} has been delivered',
      body: 'Hello {{firstName}},\nYour order {{orderId}} has been delivered.\n\nTracking number: {{trackingNumber}}\n{{items}}\nTotal: {{total}} {{currency}}\n\nYou can request a return within {{returnWindowDays}} days of delivery:\n{{returnUrl}}\n\nReturn policy:\n{{returnPolicy}}\n\nConditions:\n{{returnConditions}}\n\nRead the full return policy:\n{{returnPolicyUrl}}\n\nYou will find the invoice attached to this email.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Votre commande {{orderId}} a été livrée',
      body: 'Bonjour {{firstName}},\nVotre commande {{orderId}} a été livrée.\n\nNuméro de suivi : {{trackingNumber}}\n{{items}}\nTotal : {{total}} {{currency}}\n\nVous pouvez demander un retour dans un délai de {{returnWindowDays}} jours après la livraison :\n{{returnUrl}}\n\nPolitique de retour :\n{{returnPolicy}}\n\nConditions :\n{{returnConditions}}\n\nLire la politique de retour complète :\n{{returnPolicyUrl}}\n\nVous trouverez la facture en pièce jointe.\n{{actionUrl}}'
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
