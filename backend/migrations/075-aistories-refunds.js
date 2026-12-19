/**
 * AI stories : remboursement partiel et automatique (additif, sans perte).
 *
 * - motifs de remboursement modifiables (`refund_reasons`), 4 motifs par défaut ;
 * - demandes de remboursement (`refund_requests`) + historique (`refund_request_events`) ;
 * - cumul remboursé : `store_orders.refundedAmount` existe déjà, ajout de
 *   `subscription_payments.refundedAmount` et `subscriptions.withdrawnAt`
 *   (abonnement rétracté : statut `canceled`, accès terminé) ;
 * - modèle d'e-mail `refund_request_processed` (ar/en/fr).
 *
 * Aucune table existante n'est supprimée ni recréée ; les commandes déjà
 * remboursées par Stripe/PayPal restent inchangées. Migration idempotente.
 */

const DEFAULT_REASONS = [
  {
    code: 'withdrawal_14d',
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    sortOrder: 1,
    translations: {
      ar: 'العدول خلال 14 يومًا',
      en: '14-day right of withdrawal',
      fr: 'Rétractation dans les 14 jours'
    }
  },
  {
    code: 'service_failure',
    category: 'service_failure',
    prorationBasis: 'none',
    legalWindowDays: null,
    sortOrder: 2,
    translations: {
      ar: 'مشكلة تقنية أو خدمة غير مقدمة',
      en: 'Technical problem or service not provided',
      fr: 'Problème technique ou service non fourni'
    }
  },
  {
    code: 'unwanted_subscription_charge',
    category: 'unwanted_charge',
    prorationBasis: 'none',
    legalWindowDays: null,
    sortOrder: 3,
    translations: {
      ar: 'خصم اشتراك غير مرغوب فيه',
      en: 'Unwanted subscription charge',
      fr: 'Prélèvement d’abonnement non voulu'
    }
  },
  {
    code: 'commercial_gesture',
    category: 'commercial_gesture',
    prorationBasis: 'none',
    legalWindowDays: null,
    sortOrder: 4,
    translations: {
      ar: 'بادرة تجارية',
      en: 'Commercial gesture',
      fr: 'Geste commercial'
    }
  }
];

const REFUND_EMAIL = {
  ar: {
    subject: 'تم تنفيذ استرداد طلبك {{orderReference}}',
    body: 'مرحبًا {{firstName}},\nتم تنفيذ استرداد مبلغ {{refundAmount}} {{currency}} بخصوص {{targetLabel}} {{orderReference}}.\n\nالسبب: {{reasonLabel}}\nتفاصيل المبلغ:\n{{refundBreakdown}}\n\nسيصل المبلغ إلى وسيلة الدفع الأصلية خلال {{bankDelayDays}} أيام عمل تقريبًا حسب مؤسستك البنكية.\n\n{{actionUrl}}'
  },
  en: {
    subject: 'Your refund for {{orderReference}} has been issued',
    body: 'Hello {{firstName}},\nA refund of {{refundAmount}} {{currency}} has been issued for {{targetLabel}} {{orderReference}}.\n\nReason: {{reasonLabel}}\nRefund detail:\n{{refundBreakdown}}\n\nThe amount will reach your original payment method within about {{bankDelayDays}} business days, depending on your bank.\n\n{{actionUrl}}'
  },
  fr: {
    subject: 'Votre remboursement pour {{orderReference}} a été effectué',
    body: 'Bonjour {{firstName}},\nUn remboursement de {{refundAmount}} {{currency}} a été effectué pour {{targetLabel}} {{orderReference}}.\n\nMotif : {{reasonLabel}}\nDétail du remboursement :\n{{refundBreakdown}}\n\nLe montant arrivera sur votre moyen de paiement d’origine sous environ {{bankDelayDays}} jours ouvrés, selon votre banque.\n\n{{actionUrl}}'
  }
};

async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

async function columnExists(queryInterface, table, column) {
  if (!await tableExists(queryInterface, table)) return false;
  const description = await queryInterface.describeTable(table);
  return Object.prototype.hasOwnProperty.call(description, column);
}

async function addColumnIfMissing(queryInterface, table, column, definition) {
  if (!await tableExists(queryInterface, table)) return;
  if (await columnExists(queryInterface, table, column)) return;
  await queryInterface.addColumn(table, column, definition);
}

module.exports = {
  DEFAULT_REASONS,
  REFUND_EMAIL,

  async up({ queryInterface, Sequelize }) {
    const now = new Date();

    // Cumul remboursé par commande : le champ existe déjà sur les commandes
    // récentes ; on le crée seulement s'il manque (jamais de remise à zéro).
    await addColumnIfMissing(queryInterface, 'store_orders', 'refundedAmount', {
      type: Sequelize.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0
    });
    await addColumnIfMissing(queryInterface, 'subscription_payments', 'refundedAmount', {
      type: Sequelize.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0
    });
    await addColumnIfMissing(queryInterface, 'subscriptions', 'withdrawnAt', {
      type: Sequelize.DATE,
      allowNull: true
    });

    if (!await tableExists(queryInterface, 'refund_reasons')) {
      await queryInterface.createTable('refund_reasons', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        code: { type: Sequelize.STRING(60), allowNull: false, unique: true },
        category: {
          type: Sequelize.ENUM('withdrawal', 'service_failure', 'unwanted_charge', 'commercial_gesture'),
          allowNull: false,
          defaultValue: 'service_failure'
        },
        translations: { type: Sequelize.JSON, allowNull: false },
        prorationBasis: {
          type: Sequelize.ENUM('auto', 'days', 'downloads', 'none'),
          allowNull: false,
          defaultValue: 'none'
        },
        legalWindowDays: { type: Sequelize.INTEGER, allowNull: true },
        isActive: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        sortOrder: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 100 },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
      });
      await queryInterface.addIndex('refund_reasons', ['isActive', 'sortOrder']);
    }

    if (!await tableExists(queryInterface, 'refund_requests')) {
      await queryInterface.createTable('refund_requests', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onDelete: 'SET NULL'
        },
        targetType: {
          type: Sequelize.ENUM('order', 'subscription_payment'),
          allowNull: false
        },
        orderId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'store_orders', key: 'id' },
          onDelete: 'SET NULL'
        },
        subscriptionId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'subscriptions', key: 'id' },
          onDelete: 'SET NULL'
        },
        subscriptionPaymentId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'subscription_payments', key: 'id' },
          onDelete: 'SET NULL'
        },
        targetReference: { type: Sequelize.STRING(255), allowNull: true },
        reasonId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'refund_reasons', key: 'id' },
          onDelete: 'RESTRICT'
        },
        reasonCode: { type: Sequelize.STRING(60), allowNull: false },
        reasonSnapshot: { type: Sequelize.JSON, allowNull: false },
        status: {
          type: Sequelize.ENUM(
            'pending',
            'processing',
            'refunded',
            'partially_refunded',
            'refund_failed',
            'zero_amount',
            'rejected',
            'cancelled'
          ),
          allowNull: false,
          defaultValue: 'pending'
        },
        requestedByRole: {
          type: Sequelize.ENUM('reader', 'admin'),
          allowNull: false,
          defaultValue: 'reader'
        },
        createdByAdminId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onDelete: 'SET NULL'
        },
        requestedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        requestNote: { type: Sequelize.TEXT, allowNull: true },
        currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'EUR' },
        paidMinor: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        paidAmount: { type: Sequelize.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
        usageSnapshot: { type: Sequelize.JSON, allowNull: false },
        proposedMinor: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        proposedAmount: { type: Sequelize.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
        deductionMinor: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        deductionAmount: { type: Sequelize.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
        calculationBreakdown: { type: Sequelize.JSON, allowNull: false },
        finalMinor: { type: Sequelize.INTEGER, allowNull: true },
        finalAmount: { type: Sequelize.DECIMAL(10, 2), allowNull: true },
        adjustmentReason: { type: Sequelize.TEXT, allowNull: true },
        decidedByAdminId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onDelete: 'SET NULL'
        },
        decidedAt: { type: Sequelize.DATE, allowNull: true },
        provider: { type: Sequelize.STRING(20), allowNull: true },
        providerRefundId: { type: Sequelize.STRING(255), allowNull: true },
        idempotencyKey: { type: Sequelize.STRING(255), allowNull: true, unique: true },
        attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        failureReason: { type: Sequelize.TEXT, allowNull: true },
        cancelSubscription: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        revokeAccess: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        effects: { type: Sequelize.JSON, allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
      });
      await queryInterface.addIndex('refund_requests', ['userId']);
      await queryInterface.addIndex('refund_requests', ['status']);
      await queryInterface.addIndex('refund_requests', ['orderId']);
      await queryInterface.addIndex('refund_requests', ['subscriptionPaymentId']);
      await queryInterface.addIndex('refund_requests', ['requestedAt']);
    }

    if (!await tableExists(queryInterface, 'refund_request_events')) {
      await queryInterface.createTable('refund_request_events', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        refundRequestId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'refund_requests', key: 'id' },
          onDelete: 'CASCADE'
        },
        actorType: {
          type: Sequelize.ENUM('reader', 'admin', 'system'),
          allowNull: false,
          defaultValue: 'system'
        },
        actorId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onDelete: 'SET NULL'
        },
        type: { type: Sequelize.STRING(60), allowNull: false },
        note: { type: Sequelize.TEXT, allowNull: true },
        metadata: { type: Sequelize.JSON, allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
      });
      await queryInterface.addIndex('refund_request_events', ['refundRequestId', 'createdAt']);
    }

    // Motifs par défaut : insérés seulement s'ils manquent (les motifs modifiés
    // par l'admin ne sont jamais écrasés).
    if (await tableExists(queryInterface, 'refund_reasons')) {
      const [existingReasons] = await queryInterface.sequelize.query('SELECT code FROM refund_reasons');
      const present = new Set(existingReasons.map((row) => row.code));
      const missingReasons = DEFAULT_REASONS
        .filter((reason) => !present.has(reason.code))
        .map((reason) => ({
          code: reason.code,
          category: reason.category,
          translations: JSON.stringify(reason.translations),
          prorationBasis: reason.prorationBasis,
          legalWindowDays: reason.legalWindowDays,
          isActive: true,
          sortOrder: reason.sortOrder,
          createdAt: now,
          updatedAt: now
        }));
      if (missingReasons.length) await queryInterface.bulkInsert('refund_reasons', missingReasons);
    }

    // Modèle d'e-mail transactionnel, modifiable dans le dashboard.
    if (await tableExists(queryInterface, 'email_templates')) {
      const [existingTemplates] = await queryInterface.sequelize.query('SELECT code FROM email_templates');
      if (!existingTemplates.some((row) => row.code === 'refund_request_processed')) {
        await queryInterface.bulkInsert('email_templates', [{
          code: 'refund_request_processed',
          translations: JSON.stringify(REFUND_EMAIL),
          isActive: true,
          createdAt: now,
          updatedAt: now
        }]);
      }
    }
  },

  async down({ queryInterface }) {
    if (await tableExists(queryInterface, 'refund_request_events')) {
      await queryInterface.dropTable('refund_request_events');
    }
    if (await tableExists(queryInterface, 'refund_requests')) {
      await queryInterface.dropTable('refund_requests');
    }
    if (await tableExists(queryInterface, 'refund_reasons')) {
      await queryInterface.dropTable('refund_reasons');
    }
    if (await columnExists(queryInterface, 'subscriptions', 'withdrawnAt')) {
      await queryInterface.removeColumn('subscriptions', 'withdrawnAt');
    }
    if (await columnExists(queryInterface, 'subscription_payments', 'refundedAmount')) {
      await queryInterface.removeColumn('subscription_payments', 'refundedAmount');
    }
    if (await tableExists(queryInterface, 'email_templates')) {
      await queryInterface.bulkDelete('email_templates', { code: 'refund_request_processed' });
    }
  }
};
