/**
 * Corrections de contenu et modèles manquants :
 * - `security_alert` était appelé par utils/securityEvents.js sans exister ;
 * - `subscription_payment_failed` n'existait pas ;
 * - commande, renouvellement, publication et refus de retour reçoivent le
 *   contenu attendu par l'audit (détail des articles, montant, contact).
 */

const UPDATES = [
  ['order_confirmation', {
    ar: {
      subject: 'تأكيد الطلب {{orderId}}',
      body: 'مرحبًا {{firstName}},\nشكرًا لطلبك. نجهّز طردك الآن.\n\nالطلب: {{orderId}}\n{{items}}\nالتوصيل: {{shippingAddress}}\nالدفع: {{paymentLine}}\nالإجمالي: {{total}} {{currency}}\n\nسنرسل لك رقم التتبع عند الشحن.\n{{actionUrl}}'
    },
    en: {
      subject: 'Order {{orderId}} confirmed',
      body: 'Hello {{firstName}},\nThank you for your order. We are preparing your parcel.\n\nOrder: {{orderId}}\n{{items}}\nDelivery: {{shippingAddress}}\nPayment: {{paymentLine}}\nTotal: {{total}} {{currency}}\n\nWe will email your tracking number as soon as it ships.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Commande {{orderId}} confirmée',
      body: 'Bonjour {{firstName}},\nMerci pour votre commande. Nous préparons votre colis.\n\nCommande : {{orderId}}\n{{items}}\nLivraison : {{shippingAddress}}\nPaiement : {{paymentLine}}\nTotal : {{total}} {{currency}}\n\nNous vous enverrons le numéro de suivi dès l’expédition.\n{{actionUrl}}'
    }
  }],
  ['subscription_renewal', {
    ar: {
      subject: 'تم تجديد اشتراك {{planName}}',
      body: 'مرحبًا {{firstName}},\nتم تجديد اشتراكك {{planName}}.\n\nالفاتورة {{invoiceNumber}}\nالمبلغ: {{amount}} {{currency}}\nالتجديد القادم: {{periodEnd}}\n\n{{actionUrl}}'
    },
    en: {
      subject: 'Your {{planName}} subscription renewed',
      body: 'Hello {{firstName}},\nYour {{planName}} subscription has been renewed.\n\nInvoice {{invoiceNumber}}\nAmount: {{amount}} {{currency}}\nNext renewal: {{periodEnd}}\n\n{{actionUrl}}'
    },
    fr: {
      subject: 'Votre abonnement {{planName}} est renouvelé',
      body: 'Bonjour {{firstName}},\nVotre abonnement {{planName}} a été renouvelé.\n\nFacture {{invoiceNumber}}\nMontant : {{amount}} {{currency}}\nProchain renouvellement : {{periodEnd}}\n\n{{actionUrl}}'
    }
  }],
  ['story_published', {
    ar: {
      subject: 'قصة جديدة: {{storyTitle}}',
      body: 'مرحبًا,\nأصبحت قصة {{storyTitle}} متاحة للقراءة.\n{{actionUrl}}'
    },
    en: {
      subject: 'A new story: {{storyTitle}}',
      body: 'Hello,\n{{storyTitle}} is now available to read.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Nouvelle histoire : {{storyTitle}}',
      body: 'Bonjour,\n{{storyTitle}} est maintenant disponible.\n{{actionUrl}}'
    }
  }],
  ['return_rejected', {
    ar: {
      subject: 'تم رفض طلب الإرجاع {{rmaNumber}}',
      body: 'مرحبًا {{firstName}},\nلم نتمكن من قبول طلب الإرجاع {{rmaNumber}}.\n\nالسبب: {{reason}}\n\nلأي سؤال، استخدم زر الحساب أدناه أو اكتب إلى فريق الدعم.\n\n{{actionUrl}}'
    },
    en: {
      subject: 'Return request {{rmaNumber}} was declined',
      body: 'Hello {{firstName}},\nWe could not accept return request {{rmaNumber}}.\n\nReason: {{reason}}\n\nIf you have any question, use the account button below or write to our support team.\n\n{{actionUrl}}'
    },
    fr: {
      subject: 'Votre demande de retour {{rmaNumber}} a été refusée',
      body: 'Bonjour {{firstName}},\nNous n’avons pas pu accepter la demande de retour {{rmaNumber}}.\n\nMotif : {{reason}}\n\nPour toute question, utilisez le bouton ci-dessous ou écrivez à notre équipe de support.\n\n{{actionUrl}}'
    }
  }]
];

const ADDITIONS = [
  ['security_alert', {
    ar: {
      subject: '[{{severity}}] تنبيه أمني — {{type}}',
      body: 'الحدث: {{type}}\nالخطورة: {{severity}}\nالمسار: {{route}}\nالتاريخ: {{date}}\nالسبب: {{reason}}\n\nلم يُتخذ أي إجراء تلقائي.\n{{actionUrl}}'
    },
    en: {
      subject: '[{{severity}}] Security alert — {{type}}',
      body: 'Event: {{type}}\nSeverity: {{severity}}\nRoute: {{route}}\nDate: {{date}}\nReason: {{reason}}\n\nNo automatic action was taken.\n{{actionUrl}}'
    },
    fr: {
      subject: '[{{severity}}] Alerte de sécurité — {{type}}',
      body: 'Événement : {{type}}\nGravité : {{severity}}\nRoute : {{route}}\nDate : {{date}}\nMotif : {{reason}}\n\nAucune action automatique n’a été prise.\n{{actionUrl}}'
    }
  }],
  ['subscription_payment_failed', {
    ar: {
      subject: 'تعذر تجديد اشتراكك',
      body: 'مرحبًا {{firstName}},\nتعذر خصم مبلغ اشتراك {{planName}}. سنحاول مرة أخرى تلقائيًا.\nيمكنك تحديث وسيلة الدفع من حسابك.\n{{actionUrl}}'
    },
    en: {
      subject: 'Your subscription payment failed',
      body: 'Hello {{firstName}},\nWe could not charge your {{planName}} subscription. We will try again automatically.\nYou can update your payment method from your account.\n{{actionUrl}}'
    },
    fr: {
      subject: 'Le paiement de votre abonnement a échoué',
      body: 'Bonjour {{firstName}},\nLe paiement de votre abonnement {{planName}} n’a pas abouti. Nous réessaierons automatiquement.\nVous pouvez mettre à jour votre moyen de paiement depuis votre compte.\n{{actionUrl}}'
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
  UPDATES,
  ADDITIONS,

  async up({ queryInterface }) {
    if (!await tableExists(queryInterface, 'email_templates')) return;
    const now = new Date();
    for (const [code, translations] of UPDATES) {
      await queryInterface.bulkUpdate(
        'email_templates',
        { translations: JSON.stringify(translations), updatedAt: now },
        { code }
      );
    }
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