import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  History,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  XCircle
} from 'lucide-react';
import { api } from '@/lib/api';
import { useAdminLanguage } from '@/hooks/useLanguage';
import type { SiteLanguage } from '@/lib/localization';

type Language = SiteLanguage;
type RefundBasis = 'auto' | 'days' | 'downloads' | 'none';
type RefundCategory = 'withdrawal' | 'service_failure' | 'unwanted_charge' | 'commercial_gesture';

type RefundTranslations = { ar: string; en: string; fr: string };

type RefundReason = {
  id: number;
  code: string;
  category: RefundCategory;
  translations: RefundTranslations;
  label: string;
  prorationBasis: RefundBasis;
  legalWindowDays: number | null;
  isActive: boolean;
  sortOrder: number;
};

type RefundLine = {
  code: string;
  label: string;
  amountMinor: number;
  amount: string;
  detail: string;
  detailCode: string | null;
};

type RefundProposal = {
  paidMinor: number;
  paidAmount: string;
  deductionMinor: number;
  deductionAmount: string;
  proposedMinor: number;
  proposedAmount: string;
  remainingMinor: number;
  remainingAmount: string;
  alreadyRefundedMinor: number;
  alreadyRefundedAmount: string;
  basis: string;
  resolvedBasis: string;
  usagePercent: number;
  noUsage: boolean;
  cappedByRemaining: boolean;
  deductionDetail: Record<string, unknown> | null;
  withinLegalWindow: boolean;
  legalWindowDays: number | null;
  lines: RefundLine[];
  text: string;
};

type RefundUsage = {
  daysElapsed: number;
  periodDays: number | null;
  downloadsUsed: number;
  downloadLimit: number | null;
  storiesRead: number;
  storiesGenerated: null;
  creditsUsed: null;
  storiesGeneratedTracked: boolean;
  creditsTracked: boolean;
  immediateAccessConsent: boolean;
  hasUsage: boolean;
};

type RefundTarget = {
  type: 'order' | 'subscription_payment';
  orderId?: number;
  orderNumber?: string | null;
  status?: string;
  subscriptionStatus?: string;
  withdrawn?: boolean;
  withdrawnAt?: string | null;
  cancelAtPeriodEnd?: boolean;
  expiresAt?: string | null;
  subscriptionId?: number;
  subscriptionPaymentId?: number;
  stripeInvoiceId?: string | null;
  provider: string;
  paymentReferencePresent: boolean;
  paidMinor: number;
  paidAmount: string;
  refundedMinor: number;
  refundedAmount: string;
  remainingMinor: number;
  remainingAmount: string;
  currency: string;
  paidAt: string;
  refundable: boolean;
  items?: Array<{ id: number; title: string | null; format: string | null; quantity: number }>;
  plan?: { id: number; interval: string } | null;
};

type RefundHistoryEvent = {
  id: number;
  type: string;
  actorType: string;
  actorId: number | null;
  admin?: { id: number; firstName?: string; lastName?: string; email?: string } | null;
  note?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
};

type RefundDetail = {
  id: number;
  status: string;
  targetType: 'order' | 'subscription_payment';
  orderId: number | null;
  subscriptionId: number | null;
  subscriptionPaymentId: number | null;
  targetReference?: string | null;
  currency: string;
  paidMinor: number;
  paidAmount: string;
  requestedByRole: 'reader' | 'admin';
  requestedAt: string;
  createdAt: string;
  requestNote?: string | null;
  reason: {
    id: number;
    code: string;
    category: RefundCategory;
    translations: RefundTranslations;
    label: string;
    prorationBasis: RefundBasis;
    legalWindowDays: number | null;
    isActive: boolean;
  };
  user: { id: number; firstName?: string; lastName?: string; email: string; language?: string } | null;
  target: RefundTarget | null;
  usage: RefundUsage;
  proposal: RefundProposal;
  finalMinor: number | null;
  finalAmount: string | null;
  adjustmentReason?: string | null;
  provider?: string | null;
  providerRefundId?: string | null;
  attempts: number;
  failureReason?: string | null;
  cancelSubscription: boolean;
  revokeAccess: boolean;
  effects: Record<string, unknown>;
  decidedAt?: string | null;
  decidedByAdmin?: { id: number; firstName?: string; lastName?: string; email?: string } | null;
  canValidate: boolean;
  canRetry: boolean;
  history: RefundHistoryEvent[];
  providerCalled?: boolean;
  zeroAmount?: boolean;
  emailSent?: boolean;
  message?: string;
};

type RefundListItem = {
  id: number;
  status: string;
  targetType: 'order' | 'subscription_payment';
  orderId: number | null;
  subscriptionPaymentId: number | null;
  userName?: string | null;
  userEmail?: string | null;
  reasonLabel: string;
  currency: string;
  paidAmount: string;
  proposedAmount: string;
  finalAmount: string | null;
  requestedAt: string;
  failureReason?: string | null;
};

const COPY: Record<Language, Record<string, string>> = {
  fr: {
    title: 'Remboursements AI stories',
    subtitle: 'Calcul proposé, ajustement du montant et remboursement automatique sur le moyen de paiement d’origine.',
    listTitle: 'Demandes de remboursement',
    filterAll: 'Tous les statuts',
    statusFilter: 'Statut',
    refresh: 'Actualiser',
    empty: 'Aucune demande de remboursement.',
    loading: 'Chargement…',
    newRequest: 'Nouvelle demande',
    targetTypeOrder: 'Commande ponctuelle',
    targetTypeSubscription: 'Échéance d’abonnement',
    targetId: 'Identifiant de la commande ou de l’échéance',
    reason: 'Motif',
    note: 'Note (optionnel)',
    create: 'Créer la demande',
    targetOrder: 'Commande',
    targetSubscription: 'Échéance d’abonnement',
    paidTotal: 'Prix total payé',
    paymentDate: 'Date de paiement',
    requestDate: 'Date de la demande',
    customer: 'Client',
    selectPrompt: 'Sélectionnez une demande pour voir le détail.',
    usageTitle: 'Usage constaté',
    daysElapsed: 'Jours écoulés',
    periodDays: 'Période payée (jours)',
    downloads: 'Téléchargements',
    storiesRead: 'Histoires lues',
    noTracking: 'Crédits / histoires générées : non suivis par le système.',
    immediateConsent: 'Accès immédiat demandé',
    yes: 'Oui',
    no: 'Non',
    proposalTitle: 'Montant proposé',
    deduction: 'Montant déduit',
    remaining: 'Solde remboursable restant',
    alreadyRefunded: 'Déjà remboursé',
    finalAmount: 'Montant final',
    adjustmentReason: 'Raison de la modification (optionnel)',
    cancelSubscription: 'Résilier l’abonnement (mécanisme existant, fin de période)',
    revokeAccess: 'Retirer l’accès au contenu acheté',
    validate: 'Valider et rembourser',
    retry: 'Réessayer le remboursement',
    processing: 'Remboursement en cours…',
    reject: 'Refuser la demande',
    rejectReason: 'Motif du refus',
    rejectSubmit: 'Confirmer le refus',
    zeroWarning: 'Montant nul : le prestataire de paiement ne sera pas appelé.',
    invalidAmount: 'Montant invalide.',
    invalidTargetId: 'Identifiant invalide.',
    errorAmountTooHigh: 'Le montant dépasse le solde remboursable.',
    errorAlreadyRefunded: 'Ce paiement est déjà remboursé.',
    errorNothingLeft: 'Aucun solde remboursable restant.',
    errorInProgress: 'Un remboursement est déjà en cours pour cette demande.',
    errorStatusInvalid: 'Cette demande ne peut pas être traitée dans son état actuel.',
    errorPaymentReferenceMissing: 'Référence de paiement manquante : remboursement manuel requis.',
    errorReasonInactive: 'Ce motif est désactivé.',
    errorReasonNotFound: 'Motif introuvable.',
    errorReasonCodeExists: 'Un motif avec ce code existe déjà.',
    errorAlreadyOpen: 'Une demande de remboursement est déjà ouverte pour ce paiement.',
    errorNotRefundable: 'Ce paiement n’est pas remboursable.',
    errorRequestNotFound: 'Demande de remboursement introuvable.',
    errorTargetNotFound: 'Commande ou échéance introuvable.',
    genericError: 'Une erreur est survenue.',
    providerFailed: 'Échec du remboursement chez le prestataire. La demande est en « échec du remboursement » : vous pouvez réessayer.',
    refundedDone: 'Remboursement confirmé (référence prestataire : {ref}).',
    zeroDone: 'Montant nul enregistré : le prestataire n’a pas été appelé.',
    emailSent: 'E-mail client envoyé.',
    emailNotSent: 'E-mail client non envoyé.',
    failureLabel: 'Échec du prestataire',
    historyTitle: 'Historique',
    withdrawalNotice: 'Rétractation totale : l’abonnement passe à « rétracté », l’accès se termine et aucun prélèvement futur n’aura lieu.',
    reasonsTitle: 'Motifs de remboursement (modifiables)',
    reasonsHint: 'Les motifs sont stockés en base et modifiables par l’admin.',
    code: 'Code',
    category: 'Catégorie',
    labelAr: 'Libellé (ar)',
    labelEn: 'Libellé (en)',
    labelFr: 'Libellé (fr)',
    basis: 'Base du prorata',
    window: 'Fenêtre légale (jours)',
    active: 'Actif',
    order: 'Ordre',
    save: 'Enregistrer',
    addReason: 'Ajouter un motif',
    reasonAdded: 'Motif ajouté.',
    reasonSaved: 'Motif enregistré.',
    cat_withdrawal: 'Rétractation',
    cat_service_failure: 'Problème technique / service non fourni',
    cat_unwanted_charge: 'Prélèvement non voulu',
    cat_commercial_gesture: 'Geste commercial',
    basis_auto: 'Auto (jours / téléchargements)',
    basis_days: 'Jours écoulés',
    basis_downloads: 'Téléchargements',
    basis_none: 'Aucune déduction',
    status_pending: 'En attente',
    status_processing: 'En cours',
    status_refunded: 'Remboursé',
    status_partially_refunded: 'Remboursé partiellement',
    status_refund_failed: 'Échec du remboursement',
    status_zero_amount: 'Montant nul',
    status_rejected: 'Refusé',
    status_cancelled: 'Annulé',
    targetLabel: 'Cible',
    providerRef: 'Référence prestataire',
    noProviderRef: 'Aucune (non remboursé)',
    customerEmail: 'E-mail client',
    savedNote: 'Note',
    event_requested: 'Demande créée',
    event_validated: 'Validée par l’admin',
    event_rejected: 'Refusée',
    event_refund_failed: 'Échec du prestataire',
    event_zero_amount: 'Montant nul enregistré',
    event_refunded: 'Remboursée',
    event_partially_refunded: 'Remboursée partiellement',
    event_cancelled: 'Annulée',
    actor_admin: 'Administrateur',
    actor_reader: 'Client',
    actor_system: 'Système'
  },
  en: {
    title: 'AI stories refunds',
    subtitle: 'Proposed calculation, amount adjustment and automatic refund to the original payment method.',
    listTitle: 'Refund requests',
    filterAll: 'All statuses',
    statusFilter: 'Status',
    refresh: 'Refresh',
    empty: 'No refund request.',
    loading: 'Loading…',
    newRequest: 'New request',
    targetTypeOrder: 'One-off order',
    targetTypeSubscription: 'Subscription payment',
    targetId: 'Order or payment identifier',
    reason: 'Reason',
    note: 'Note (optional)',
    create: 'Create request',
    targetOrder: 'Order',
    targetSubscription: 'Subscription payment',
    paidTotal: 'Total paid',
    paymentDate: 'Payment date',
    requestDate: 'Request date',
    customer: 'Customer',
    selectPrompt: 'Select a request to see its detail.',
    usageTitle: 'Recorded usage',
    daysElapsed: 'Days elapsed',
    periodDays: 'Paid period (days)',
    downloads: 'Downloads',
    storiesRead: 'Stories read',
    noTracking: 'Credits / stories generated: not tracked by the system.',
    immediateConsent: 'Immediate access requested',
    yes: 'Yes',
    no: 'No',
    proposalTitle: 'Proposed amount',
    deduction: 'Amount deducted',
    remaining: 'Remaining refundable balance',
    alreadyRefunded: 'Already refunded',
    finalAmount: 'Final amount',
    adjustmentReason: 'Reason for the change (optional)',
    cancelSubscription: 'Cancel the subscription (existing mechanism, period end)',
    revokeAccess: 'Remove access to the purchased content',
    validate: 'Validate and refund',
    retry: 'Retry refund',
    processing: 'Refunding…',
    reject: 'Decline request',
    rejectReason: 'Decline reason',
    rejectSubmit: 'Confirm decline',
    zeroWarning: 'Zero amount: the payment provider will not be called.',
    invalidAmount: 'Invalid amount.',
    invalidTargetId: 'Invalid identifier.',
    errorAmountTooHigh: 'The amount exceeds the refundable balance.',
    errorAlreadyRefunded: 'This payment is already refunded.',
    errorNothingLeft: 'No refundable balance remains.',
    errorInProgress: 'A refund is already in progress for this request.',
    errorStatusInvalid: 'This request cannot be processed in its current status.',
    errorPaymentReferenceMissing: 'Missing payment reference: manual refund required.',
    errorReasonInactive: 'This reason is inactive.',
    errorReasonNotFound: 'Reason not found.',
    errorReasonCodeExists: 'A reason with this code already exists.',
    errorAlreadyOpen: 'A refund request is already open for this payment.',
    errorNotRefundable: 'This payment is not refundable.',
    errorRequestNotFound: 'Refund request not found.',
    errorTargetNotFound: 'Order or payment not found.',
    genericError: 'An error occurred.',
    providerFailed: 'The provider could not complete the refund. The request is marked “refund failed”: you can retry.',
    refundedDone: 'Refund confirmed (provider reference: {ref}).',
    zeroDone: 'Zero amount recorded: the provider was not called.',
    emailSent: 'Customer e-mail sent.',
    emailNotSent: 'Customer e-mail not sent.',
    failureLabel: 'Provider failure',
    historyTitle: 'History',
    withdrawalNotice: 'Full withdrawal: the subscription becomes “withdrawn”, access ends and no future charge will occur.',
    reasonsTitle: 'Refund reasons (editable)',
    reasonsHint: 'Reasons are stored in the database and editable by the admin.',
    code: 'Code',
    category: 'Category',
    labelAr: 'Label (ar)',
    labelEn: 'Label (en)',
    labelFr: 'Label (fr)',
    basis: 'Proration basis',
    window: 'Legal window (days)',
    active: 'Active',
    order: 'Order',
    save: 'Save',
    addReason: 'Add a reason',
    reasonAdded: 'Reason added.',
    reasonSaved: 'Reason saved.',
    cat_withdrawal: 'Withdrawal',
    cat_service_failure: 'Technical problem / service not provided',
    cat_unwanted_charge: 'Unwanted charge',
    cat_commercial_gesture: 'Commercial gesture',
    basis_auto: 'Auto (days / downloads)',
    basis_days: 'Days elapsed',
    basis_downloads: 'Downloads',
    basis_none: 'No deduction',
    status_pending: 'Pending',
    status_processing: 'Processing',
    status_refunded: 'Refunded',
    status_partially_refunded: 'Partially refunded',
    status_refund_failed: 'Refund failed',
    status_zero_amount: 'Zero amount',
    status_rejected: 'Declined',
    status_cancelled: 'Cancelled',
    targetLabel: 'Target',
    providerRef: 'Provider reference',
    noProviderRef: 'None (not refunded)',
    customerEmail: 'Customer e-mail',
    savedNote: 'Note',
    event_requested: 'Request created',
    event_validated: 'Validated by admin',
    event_rejected: 'Declined',
    event_refund_failed: 'Provider failure',
    event_zero_amount: 'Zero amount recorded',
    event_refunded: 'Refunded',
    event_partially_refunded: 'Partially refunded',
    event_cancelled: 'Cancelled',
    actor_admin: 'Administrator',
    actor_reader: 'Customer',
    actor_system: 'System'
  },
  ar: {
    title: 'استردادات AI stories',
    subtitle: 'الحساب المقترح، تعديل المبلغ والاسترداد التلقائي على وسيلة الدفع الأصلية.',
    listTitle: 'طلبات الاسترداد',
    filterAll: 'كل الحالات',
    statusFilter: 'الحالة',
    refresh: 'تحديث',
    empty: 'لا توجد طلبات استرداد.',
    loading: 'جارٍ التحميل…',
    newRequest: 'طلب جديد',
    targetTypeOrder: 'طلب شراء لمرة واحدة',
    targetTypeSubscription: 'دفعة اشتراك',
    targetId: 'معرّف الطلب أو الدفعة',
    reason: 'السبب',
    note: 'ملاحظة (اختياري)',
    create: 'إنشاء الطلب',
    targetOrder: 'الطلب',
    targetSubscription: 'دفعة الاشتراك',
    paidTotal: 'المبلغ الإجمالي المدفوع',
    paymentDate: 'تاريخ الدفع',
    requestDate: 'تاريخ الطلب',
    customer: 'العميل',
    selectPrompt: 'اختر طلبًا لعرض تفاصيله.',
    usageTitle: 'الاستعمال المسجّل',
    daysElapsed: 'الأيام المنقضية',
    periodDays: 'الفترة المدفوعة (أيام)',
    downloads: 'التنزيلات',
    storiesRead: 'القصص المقروءة',
    noTracking: 'الأرصدة / القصص المولّدة: غير متتبَّعة في النظام.',
    immediateConsent: 'طلب الوصول الفوري',
    yes: 'نعم',
    no: 'لا',
    proposalTitle: 'المبلغ المقترح',
    deduction: 'المبلغ المخصوم',
    remaining: 'الرصيد المتبقي القابل للاسترداد',
    alreadyRefunded: 'المسترد سابقًا',
    finalAmount: 'المبلغ النهائي',
    adjustmentReason: 'سبب التعديل (اختياري)',
    cancelSubscription: 'إلغاء الاشتراك (الآلية الحالية، نهاية الفترة)',
    revokeAccess: 'سحب الوصول إلى المحتوى المشترى',
    validate: 'تأكيد واسترداد',
    retry: 'إعادة محاولة الاسترداد',
    processing: 'جارٍ الاسترداد…',
    reject: 'رفض الطلب',
    rejectReason: 'سبب الرفض',
    rejectSubmit: 'تأكيد الرفض',
    zeroWarning: 'المبلغ صفر: لن يُستدعى مزوّد الدفع.',
    invalidAmount: 'مبلغ غير صالح.',
    invalidTargetId: 'معرّف غير صالح.',
    errorAmountTooHigh: 'المبلغ يتجاوز الرصيد القابل للاسترداد.',
    errorAlreadyRefunded: 'تم استرداد هذه الدفعة بالفعل.',
    errorNothingLeft: 'لا يوجد رصيد متبقٍ قابل للاسترداد.',
    errorInProgress: 'هناك عملية استرداد جارية بالفعل لهذا الطلب.',
    errorStatusInvalid: 'لا يمكن معالجة هذا الطلب في حالته الحالية.',
    errorPaymentReferenceMissing: 'مرجع الدفع مفقود: يلزم استرداد يدوي.',
    errorReasonInactive: 'هذا السبب غير مفعّل.',
    errorReasonNotFound: 'السبب غير موجود.',
    errorReasonCodeExists: 'يوجد سبب بهذا الرمز بالفعل.',
    errorAlreadyOpen: 'يوجد طلب استرداد مفتوح بالفعل لهذه الدفعة.',
    errorNotRefundable: 'هذه الدفعة غير قابلة للاسترداد.',
    errorRequestNotFound: 'طلب الاسترداد غير موجود.',
    errorTargetNotFound: 'الطلب أو الدفعة غير موجودة.',
    genericError: 'حدث خطأ.',
    providerFailed: 'فشل الاسترداد لدى المزوّد. الطلب في حالة «فشل الاسترداد»: يمكنك إعادة المحاولة.',
    refundedDone: 'تم تأكيد الاسترداد (مرجع المزوّد: {ref}).',
    zeroDone: 'تم تسجيل مبلغ صفر: لم يُستدعَ المزوّد.',
    emailSent: 'تم إرسال البريد إلى العميل.',
    emailNotSent: 'لم يُرسل البريد إلى العميل.',
    failureLabel: 'فشل المزوّد',
    historyTitle: 'السجل',
    withdrawalNotice: 'عدول كامل: الاشتراك يصبح «مُتراجَعًا عنه»، يتوقف الوصول ولن يحدث أي خصم مستقبلي.',
    reasonsTitle: 'أسباب الاسترداد (قابلة للتعديل)',
    reasonsHint: 'الأسباب محفوظة في قاعدة البيانات ويمكن للمدير تعديلها.',
    code: 'الرمز',
    category: 'الفئة',
    labelAr: 'التسمية (ar)',
    labelEn: 'التسمية (en)',
    labelFr: 'التسمية (fr)',
    basis: 'أساس التناسب',
    window: 'المدة القانونية (أيام)',
    active: 'نشط',
    order: 'الترتيب',
    save: 'حفظ',
    addReason: 'إضافة سبب',
    reasonAdded: 'تمت إضافة السبب.',
    reasonSaved: 'تم حفظ السبب.',
    cat_withdrawal: 'العدول',
    cat_service_failure: 'مشكلة تقنية / خدمة غير مقدمة',
    cat_unwanted_charge: 'خصم غير مرغوب فيه',
    cat_commercial_gesture: 'بادرة تجارية',
    basis_auto: 'تلقائي (أيام / تنزيلات)',
    basis_days: 'الأيام المنقضية',
    basis_downloads: 'التنزيلات',
    basis_none: 'بدون خصم',
    status_pending: 'قيد الانتظار',
    status_processing: 'قيد المعالجة',
    status_refunded: 'تم الاسترداد',
    status_partially_refunded: 'تم الاسترداد جزئيًا',
    status_refund_failed: 'فشل الاسترداد',
    status_zero_amount: 'مبلغ صفر',
    status_rejected: 'مرفوض',
    status_cancelled: 'ملغى',
    targetLabel: 'الهدف',
    providerRef: 'مرجع المزوّد',
    noProviderRef: 'لا يوجد (لم يُسترد)',
    customerEmail: 'بريد العميل',
    savedNote: 'ملاحظة',
    event_requested: 'إنشاء الطلب',
    event_validated: 'تأكيد من المدير',
    event_rejected: 'مرفوض',
    event_refund_failed: 'فشل المزوّد',
    event_zero_amount: 'تسجيل مبلغ صفر',
    event_refunded: 'تم الاسترداد',
    event_partially_refunded: 'تم الاسترداد جزئيًا',
    event_cancelled: 'ملغى',
    actor_admin: 'المدير',
    actor_reader: 'العميل',
    actor_system: 'النظام'
  }
};

const STATUS_OPTIONS = [
  'pending',
  'refund_failed',
  'processing',
  'refunded',
  'partially_refunded',
  'zero_amount',
  'rejected',
  'cancelled'
];

function text(language: Language, key: string): string {
  return COPY[language][key] || COPY.fr[key] || key;
}

function formatDate(value: string | null | undefined, language: Language): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const locale = language === 'ar' ? 'ar' : language === 'en' ? 'en-GB' : 'fr-FR';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function money(value: string | number | null | undefined, currency: string): string {
  if (value === null || value === undefined) return '—';
  const numeric = Number(value);
  return `${(Number.isFinite(numeric) ? numeric : 0).toFixed(2)} ${String(currency || 'EUR').toUpperCase()}`;
}

function statusBadgeClass(status: string): string {
  if (status === 'refunded' || status === 'partially_refunded') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (status === 'refund_failed' || status === 'rejected') return 'bg-red-50 text-red-700 border-red-200';
  if (status === 'processing') return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-slate-50 text-slate-700 border-slate-200';
}

const BUSINESS_ERROR_KEYS: Record<string, string> = {
  REFUND_AMOUNT_TOO_HIGH: 'errorAmountTooHigh',
  ORDER_ALREADY_REFUNDED: 'errorAlreadyRefunded',
  REFUND_REQUEST_ALREADY_REFUNDED: 'errorAlreadyRefunded',
  REFUND_REQUEST_ALREADY_VALIDATED: 'errorAlreadyRefunded',
  REFUND_NOTHING_LEFT: 'errorNothingLeft',
  REFUND_IN_PROGRESS: 'errorInProgress',
  REFUND_REQUEST_STATUS_INVALID: 'errorStatusInvalid',
  REFUND_PAYMENT_REFERENCE_MISSING: 'errorPaymentReferenceMissing',
  REFUND_AMOUNT_INVALID: 'invalidAmount',
  REFUND_REASON_INACTIVE: 'errorReasonInactive',
  REFUND_REASON_NOT_FOUND: 'errorReasonNotFound',
  REFUND_REASON_CODE_EXISTS: 'errorReasonCodeExists',
  REFUND_REQUEST_ALREADY_OPEN: 'errorAlreadyOpen',
  ORDER_NOT_REFUNDABLE: 'errorNotRefundable',
  REFUND_TARGET_INVALID: 'invalidTargetId',
  REFUND_REQUEST_NOT_FOUND: 'errorRequestNotFound',
  ORDER_NOT_FOUND: 'errorTargetNotFound',
  PAYMENT_NOT_FOUND: 'errorTargetNotFound'
};

function errorMessage(error: unknown, language: Language): string {
  const candidate = error as { message?: string; code?: string } | null;
  if (candidate?.code === 'REFUND_FAILED') return text(language, 'providerFailed');
  const key = candidate?.code ? BUSINESS_ERROR_KEYS[candidate.code] : null;
  if (key) return text(language, key);
  return candidate?.message || text(language, 'genericError');
}

function eventTypeLabel(language: Language, type: string): string {
  const key = `event_${type}`;
  return COPY[language][key] || COPY.fr[key] || type;
}

function actorTypeLabel(language: Language, type: string): string {
  const key = `actor_${type}`;
  return COPY[language][key] || COPY.fr[key] || type;
}

/* ------------------------------------------------------------------ */
/* Reasons manager                                                     */
/* ------------------------------------------------------------------ */

type ReasonDraft = {
  ar: string;
  en: string;
  fr: string;
  prorationBasis: RefundBasis;
  legalWindowDays: string;
  isActive: boolean;
  sortOrder: string;
};

function ReasonsManager({ reasons, language, onChanged }: {
  reasons: RefundReason[];
  language: Language;
  onChanged: () => Promise<void>;
}) {
  const [drafts, setDrafts] = useState<Record<number, ReasonDraft>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newCategory, setNewCategory] = useState<RefundCategory>('commercial_gesture');
  const [newAr, setNewAr] = useState('');
  const [newEn, setNewEn] = useState('');
  const [newFr, setNewFr] = useState('');
  const [newBasis, setNewBasis] = useState<RefundBasis>('none');
  const [newWindow, setNewWindow] = useState('');
  const [newSort, setNewSort] = useState('100');
  const noticeRef = useRef<HTMLDivElement | null>(null);

  const revealNotice = () => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const node = noticeRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      if (rect.top < 96 || rect.bottom > window.innerHeight) {
        node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  };

  useEffect(() => {
    const next: Record<number, ReasonDraft> = {};
    for (const reason of reasons) {
      next[reason.id] = {
        ar: reason.translations?.ar || '',
        en: reason.translations?.en || '',
        fr: reason.translations?.fr || '',
        prorationBasis: reason.prorationBasis,
        legalWindowDays: reason.legalWindowDays === null || reason.legalWindowDays === undefined ? '' : String(reason.legalWindowDays),
        isActive: reason.isActive,
        sortOrder: String(reason.sortOrder ?? 100)
      };
    }
    setDrafts(next);
  }, [reasons]);

  const setDraft = (id: number, patch: Partial<ReasonDraft>) => {
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  };

  const saveReason = async (reason: RefundReason) => {
    const draft = drafts[reason.id];
    if (!draft) return;
    setBusyId(reason.id);
    setError(null);
    setMessage(null);
    try {
      await api.patch(`/admin/refund-reasons/${reason.id}`, {
        translations: { ar: draft.ar.trim(), en: draft.en.trim(), fr: draft.fr.trim() },
        prorationBasis: draft.prorationBasis,
        legalWindowDays: draft.legalWindowDays.trim() === '' ? null : Number(draft.legalWindowDays),
        isActive: draft.isActive,
        sortOrder: Number(draft.sortOrder) || 0
      });
      setMessage(text(language, 'reasonSaved'));
      revealNotice();
      await onChanged();
    } catch (saveError) {
      setError(errorMessage(saveError, language));
      revealNotice();
    } finally {
      setBusyId(null);
    }
  };

  const createReason = async (event: FormEvent) => {
    event.preventDefault();
    setCreateBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.post('/admin/refund-reasons', {
        code: newCode.trim().toLowerCase(),
        category: newCategory,
        translations: { ar: newAr.trim(), en: newEn.trim(), fr: newFr.trim() },
        prorationBasis: newBasis,
        legalWindowDays: newWindow.trim() === '' ? null : Number(newWindow),
        sortOrder: Number(newSort) || 100
      });
      setNewCode('');
      setNewAr('');
      setNewEn('');
      setNewFr('');
      setNewBasis('none');
      setNewWindow('');
      setNewSort('100');
      setMessage(text(language, 'reasonAdded'));
      revealNotice();
      await onChanged();
    } catch (createError) {
      setError(errorMessage(createError, language));
      revealNotice();
    } finally {
      setCreateBusy(false);
    }
  };

  return <details className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <summary className="flex cursor-pointer items-center gap-2 text-lg font-bold">
      <Settings2 size={18} aria-hidden="true" /> {text(language, 'reasonsTitle')}
    </summary>
    <p className="mt-2 text-sm text-slate-500">{text(language, 'reasonsHint')}</p>
    {(message || error) && <div ref={noticeRef} className="mt-3 scroll-mt-24 space-y-2">
      {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    </div>}
    <div className="mt-4 space-y-4">
      {reasons.map((reason) => {
        const draft = drafts[reason.id];
        if (!draft) return null;
        return <div key={reason.id} className="rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-sm font-semibold">{reason.code}</span>
            <span className="text-xs text-slate-500">{text(language, `cat_${reason.category}`)}</span>
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="text-xs font-semibold text-slate-600">{text(language, 'labelAr')}
              <input dir="rtl" value={draft.ar} onChange={(event) => setDraft(reason.id, { ar: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">{text(language, 'labelEn')}
              <input dir="ltr" value={draft.en} onChange={(event) => setDraft(reason.id, { en: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">{text(language, 'labelFr')}
              <input dir="ltr" value={draft.fr} onChange={(event) => setDraft(reason.id, { fr: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
            </label>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-semibold text-slate-600">{text(language, 'basis')}
              <select value={draft.prorationBasis} onChange={(event) => setDraft(reason.id, { prorationBasis: event.target.value as RefundBasis })} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
                {(['auto', 'days', 'downloads', 'none'] as RefundBasis[]).map((basis) => <option key={basis} value={basis}>{text(language, `basis_${basis}`)}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">{text(language, 'window')}
              <input type="number" min={0} max={60} value={draft.legalWindowDays} onChange={(event) => setDraft(reason.id, { legalWindowDays: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">{text(language, 'order')}
              <input type="number" min={0} max={999} value={draft.sortOrder} onChange={(event) => setDraft(reason.id, { sortOrder: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
            </label>
            <label className="flex items-end gap-2 text-xs font-semibold text-slate-600">
              <input type="checkbox" checked={draft.isActive} onChange={(event) => setDraft(reason.id, { isActive: event.target.checked })} className="h-4 w-4" />
              {text(language, 'active')}
            </label>
          </div>
          <button type="button" disabled={busyId === reason.id} onClick={() => saveReason(reason)} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {busyId === reason.id ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} {text(language, 'save')}
          </button>
        </div>;
      })}
    </div>
    <form onSubmit={createReason} className="mt-5 space-y-3 rounded-xl border border-dashed border-slate-300 p-3">
      <h3 className="text-sm font-bold">{text(language, 'addReason')}</h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs font-semibold text-slate-600">{text(language, 'code')}
          <input required value={newCode} onChange={(event) => setNewCode(event.target.value)} pattern="[a-z][a-z0-9_]{1,59}" dir="ltr" className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-600">{text(language, 'category')}
          <select value={newCategory} onChange={(event) => setNewCategory(event.target.value as RefundCategory)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
            {(['withdrawal', 'service_failure', 'unwanted_charge', 'commercial_gesture'] as RefundCategory[]).map((category) => <option key={category} value={category}>{text(language, `cat_${category}`)}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600">{text(language, 'basis')}
          <select value={newBasis} onChange={(event) => setNewBasis(event.target.value as RefundBasis)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
            {(['auto', 'days', 'downloads', 'none'] as RefundBasis[]).map((basis) => <option key={basis} value={basis}>{text(language, `basis_${basis}`)}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600">{text(language, 'window')}
          <input type="number" min={0} max={60} value={newWindow} onChange={(event) => setNewWindow(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <label className="text-xs font-semibold text-slate-600">{text(language, 'labelAr')}
          <input required dir="rtl" value={newAr} onChange={(event) => setNewAr(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-600">{text(language, 'labelEn')}
          <input required dir="ltr" value={newEn} onChange={(event) => setNewEn(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-600">{text(language, 'labelFr')}
          <input required dir="ltr" value={newFr} onChange={(event) => setNewFr(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-slate-600">{text(language, 'order')}
          <input type="number" min={0} max={999} value={newSort} onChange={(event) => setNewSort(event.target.value)} className="mt-1 w-24 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
        <button type="submit" disabled={createBusy} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
          {createBusy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} {text(language, 'addReason')}
        </button>
      </div>
    </form>
  </details>;
}

/* ------------------------------------------------------------------ */
/* Main page                                                           */
/* ------------------------------------------------------------------ */

export default function AdminRefundsPage() {
  const language = useAdminLanguage();
  const [reasons, setReasons] = useState<RefundReason[]>([]);
  const [requests, setRequests] = useState<RefundListItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState('all');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<RefundDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [finalAmount, setFinalAmount] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [cancelSubscription, setCancelSubscription] = useState(false);
  const [revokeAccess, setRevokeAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [newTargetType, setNewTargetType] = useState<'order' | 'subscription_payment'>('order');
  const [newTargetId, setNewTargetId] = useState('');
  const [newReasonCode, setNewReasonCode] = useState('');
  const [newNote, setNewNote] = useState('');
  const detailRef = useRef<HTMLElement | null>(null);
  const listRequestRef = useRef(0);
  const detailRequestRef = useRef(0);

  const loadReasons = useCallback(async () => {
    try {
      const payload = await api.get<{ reasons: RefundReason[] }>('/admin/refund-reasons?includeInactive=1');
      setReasons(payload.reasons || []);
      setNewReasonCode((current) => {
        const active = (payload.reasons || []).filter((reason) => reason.isActive);
        if (current && active.some((reason) => reason.code === current)) return current;
        return active[0]?.code || '';
      });
    } catch {
      /* Conserve les motifs déjà affichés si le rechargement échoue. */
    }
  }, []);

  const loadList = useCallback(async (status = filterStatus) => {
    const requestId = ++listRequestRef.current;
    setListLoading(true);
    try {
      const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
      const payload = await api.get<{ items: RefundListItem[] }>(`/admin/refund-requests${query}`);
      if (requestId === listRequestRef.current) {
        setRequests(payload.items || []);
        setListError(null);
      }
    } catch (loadError) {
      if (requestId === listRequestRef.current) setListError(errorMessage(loadError, language));
    } finally {
      if (requestId === listRequestRef.current) setListLoading(false);
    }
  }, [filterStatus, language]);

  const loadDetail = useCallback(async (id: number, resetForm = true) => {
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    try {
      const payload = await api.get<RefundDetail>(`/admin/refund-requests/${id}`);
      if (requestId !== detailRequestRef.current) return null;
      setDetail(payload);
      if (resetForm) {
        setFinalAmount(payload.finalAmount ?? payload.proposal.proposedAmount);
        setAdjustmentReason(payload.adjustmentReason || '');
        setCancelSubscription(false);
        setRevokeAccess(false);
      }
      return payload;
    } catch (detailError) {
      if (requestId === detailRequestRef.current) setError(errorMessage(detailError, language));
      return null;
    } finally {
      if (requestId === detailRequestRef.current) setDetailLoading(false);
    }
  }, [language]);

  const revealDetail = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const node = detailRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      if (rect.top < 96 || rect.top > window.innerHeight - 160) {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }, []);

  useEffect(() => {
    loadReasons();
  }, [loadReasons]);

  useEffect(() => {
    loadList(filterStatus);
  }, [filterStatus, loadList]);

  useEffect(() => {
    if (selectedId === null) {
      detailRequestRef.current += 1;
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    setDetail(null);
    setDetailLoading(true);
    setError(null);
    setStatusMessage(null);
    setRejectReason('');
    loadDetail(selectedId);
    revealDetail();
  }, [selectedId, loadDetail, revealDetail]);

  const selectRequest = (id: number) => {
    setSelectedId(id);
    setError(null);
    setStatusMessage(null);
  };

  const refreshAll = async () => {
    setError(null);
    setListError(null);
    await loadList(filterStatus);
    await loadReasons();
    if (selectedId !== null) await loadDetail(selectedId, false);
  };

  const submitValidation = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || busy || !detail.canValidate) return;
    const normalized = finalAmount.replace(',', '.').trim();
    const amount = Number(normalized);
    if (normalized === '' || !Number.isFinite(amount) || amount < 0) {
      setError(text(language, 'invalidAmount'));
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const payload: Record<string, unknown> = {
        finalAmount: amount,
        cancelSubscription: detail.targetType === 'subscription_payment' ? cancelSubscription : false,
        revokeAccess: detail.targetType === 'order' ? revokeAccess : false
      };
      if (adjustmentReason.trim()) payload.adjustmentReason = adjustmentReason.trim();
      const result = await api.post<RefundDetail>(`/admin/refund-requests/${detail.id}/validate`, payload);
      setDetail(result);
      setFinalAmount(result.finalAmount ?? '0.00');
      setAdjustmentReason(result.adjustmentReason || '');
      if (result.zeroAmount) {
        setStatusMessage(result.message || text(language, 'zeroDone'));
      } else {
        const base = text(language, 'refundedDone').replace('{ref}', result.providerRefundId || '—');
        setStatusMessage(`${base} ${result.emailSent ? text(language, 'emailSent') : text(language, 'emailNotSent')}`);
      }
      await loadList(filterStatus);
    } catch (validationError) {
      const failureMessage = errorMessage(validationError, language);
      setError(failureMessage);
      await loadDetail(detail.id, false);
      await loadList(filterStatus);
      setError(failureMessage);
    } finally {
      setBusy(false);
    }
  };

  const submitRejection = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || rejectBusy || rejectReason.trim().length < 3) return;
    setRejectBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const result = await api.post<RefundDetail>(`/admin/refund-requests/${detail.id}/reject`, { reason: rejectReason.trim() });
      setDetail(result);
      setRejectReason('');
      await loadList(filterStatus);
    } catch (rejectError) {
      setError(errorMessage(rejectError, language));
    } finally {
      setRejectBusy(false);
    }
  };

  const submitNewRequest = async (event: FormEvent) => {
    event.preventDefault();
    setCreateBusy(true);
    setCreateError(null);
    try {
      const targetId = Number(newTargetId);
      if (!Number.isSafeInteger(targetId) || targetId < 1) {
        setCreateError(text(language, 'invalidTargetId'));
        return;
      }
      const body: Record<string, unknown> = {
        targetType: newTargetType,
        reasonCode: newReasonCode
      };
      if (newTargetType === 'order') body.orderId = targetId;
      else body.subscriptionPaymentId = targetId;
      if (newNote.trim()) body.requestNote = newNote.trim();
      const created = await api.post<RefundDetail>('/admin/refund-requests', body);
      setNewTargetId('');
      setNewNote('');
      await loadList(filterStatus);
      setSelectedId(created.id);
    } catch (createRequestError) {
      setCreateError(errorMessage(createRequestError, language));
    } finally {
      setCreateBusy(false);
    }
  };

  const activeReasons = reasons.filter((reason) => reason.isActive);
  const amountNumber = Number(finalAmount.replace(',', '.'));
  const previewMinor = Number.isFinite(amountNumber) ? Math.round(amountNumber * 100) : 0;
  const isFullWithdrawal = Boolean(
    detail
    && detail.targetType === 'subscription_payment'
    && detail.reason.category === 'withdrawal'
    && previewMinor > 0
    && previewMinor + detail.proposal.alreadyRefundedMinor >= detail.paidMinor
  );

  return <div className="space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="flex items-center gap-2 text-sm font-semibold text-emerald-800"><RotateCcw size={16} aria-hidden="true" /> AI stories</p>
        <h1 className="mt-1 text-3xl font-black">{text(language, 'title')}</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">{text(language, 'subtitle')}</p>
      </div>
      <button type="button" onClick={refreshAll} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold">
        <RefreshCw size={16} aria-hidden="true" /> {text(language, 'refresh')}
      </button>
    </header>

    {error && !detail && <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> {error}</p>}

    <div className="grid gap-6 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
      <section className="space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-bold">{text(language, 'listTitle')}</h2>
          <label className="mt-3 block text-xs font-semibold text-slate-600">{text(language, 'statusFilter')}
            <select value={filterStatus} onChange={(event) => setFilterStatus(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm">
              <option value="all">{text(language, 'filterAll')}</option>
              {STATUS_OPTIONS.map((status) => <option key={status} value={status}>{text(language, `status_${status}`)}</option>)}
            </select>
          </label>
          {listError && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{listError}</p>}
          <div className="mt-3 max-h-[520px] space-y-2 overflow-y-auto">
            {listLoading && <p role="status" className="text-sm text-slate-500">{text(language, 'loading')}</p>}
            {!listLoading && requests.length === 0 && <p className="text-sm text-slate-500">{text(language, 'empty')}</p>}
            {requests.map((item) => <button
              key={item.id}
              type="button"
              aria-pressed={selectedId === item.id}
              onClick={() => selectRequest(item.id)}
              className={`w-full rounded-xl border p-3 text-start transition ${selectedId === item.id ? 'border-emerald-500 bg-emerald-50/60' : 'border-slate-200 hover:bg-slate-50'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold">#{item.id}</span>
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusBadgeClass(item.status)}`}>{text(language, `status_${item.status}`)}</span>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                {item.targetType === 'order' ? `${text(language, 'targetOrder')} #${item.orderId}` : `${text(language, 'targetSubscription')} #${item.subscriptionPaymentId}`}
              </p>
              <p className="mt-1 text-xs text-slate-500">{item.userName || item.userEmail || '—'} · {item.reasonLabel}</p>
              <p className="mt-1 text-xs font-semibold text-slate-700">
                {item.finalAmount !== null ? money(item.finalAmount, item.currency) : `${money(item.proposedAmount, item.currency)} (${text(language, 'proposalTitle').toLowerCase()})`}
              </p>
              <p className="mt-1 text-[11px] text-slate-400">{formatDate(item.requestedAt, language)}</p>
            </button>)}
          </div>
        </div>

        <form onSubmit={submitNewRequest} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-bold">{text(language, 'newRequest')}</h2>
          {createError && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{createError}</p>}
          <label className="block text-xs font-semibold text-slate-600">{text(language, 'targetLabel')}
            <select value={newTargetType} onChange={(event) => setNewTargetType(event.target.value as 'order' | 'subscription_payment')} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm">
              <option value="order">{text(language, 'targetTypeOrder')}</option>
              <option value="subscription_payment">{text(language, 'targetTypeSubscription')}</option>
            </select>
          </label>
          <label className="block text-xs font-semibold text-slate-600">{text(language, 'targetId')}
            <input required type="number" min={1} dir="ltr" value={newTargetId} onChange={(event) => setNewTargetId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">{text(language, 'reason')}
            <select required value={newReasonCode} onChange={(event) => setNewReasonCode(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm">
              <option value="" disabled>—</option>
              {activeReasons.map((reason) => <option key={reason.id} value={reason.code}>{reason.translations[language] || reason.label}</option>)}
            </select>
          </label>
          <label className="block text-xs font-semibold text-slate-600">{text(language, 'note')}
            <textarea rows={2} maxLength={2000} value={newNote} onChange={(event) => setNewNote(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm" />
          </label>
          <button type="submit" disabled={createBusy || !newReasonCode} className="inline-flex items-center gap-2 rounded-xl bg-emerald-900 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {createBusy ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} {text(language, 'create')}
          </button>
        </form>
      </section>

      <section ref={detailRef} className="space-y-4 scroll-mt-24">
        {selectedId === null && <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">{text(language, 'selectPrompt')}</p>}
        {selectedId !== null && detailLoading && !detail && <p role="status" className="rounded-2xl bg-white p-8 text-center text-sm text-slate-500">{text(language, 'loading')}</p>}
        {detail && detail.id === selectedId && <>
          <article className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-2xl font-black">#{detail.id}</h2>
                <p className="text-sm text-slate-500">{formatDate(detail.requestedAt, language)}</p>
              </div>
              <span className={`rounded-full border px-3 py-1 text-xs font-bold ${statusBadgeClass(detail.status)}`}>{text(language, `status_${detail.status}`)}</span>
            </div>

            {detail.failureReason && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700"><strong>{text(language, 'failureLabel')} :</strong> {detail.failureReason}</p>}

            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'targetLabel')}</dt>
                <dd className="mt-1 font-semibold">
                  {detail.targetType === 'order'
                    ? `${text(language, 'targetOrder')} ${detail.target?.orderNumber || detail.targetReference || `#${detail.orderId}`}`
                    : `${text(language, 'targetSubscription')} ${detail.target?.stripeInvoiceId || detail.targetReference || `#${detail.subscriptionPaymentId}`}`}
                </dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'paidTotal')}</dt>
                <dd className="mt-1 font-semibold">{money(detail.proposal.paidAmount, detail.currency)}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'paymentDate')}</dt>
                <dd className="mt-1 font-semibold">{formatDate(detail.target?.paidAt, language)}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'requestDate')}</dt>
                <dd className="mt-1 font-semibold">{formatDate(detail.requestedAt, language)}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'reason')}</dt>
                <dd className="mt-1 font-semibold">{detail.reason.label}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'customer')}</dt>
                <dd className="mt-1 font-semibold">{detail.user ? `${detail.user.firstName || ''} ${detail.user.lastName || ''}`.trim() : '—'}</dd>
                <dd className="text-xs text-slate-500">{detail.user?.email || '—'}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'providerRef')}</dt>
                <dd className="mt-1 font-mono text-xs font-semibold">{detail.providerRefundId || text(language, 'noProviderRef')}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'alreadyRefunded')}</dt>
                <dd className="mt-1 font-semibold">{money(detail.proposal.alreadyRefundedAmount, detail.currency)}</dd>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'remaining')}</dt>
                <dd className="mt-1 font-semibold">{money(detail.proposal.remainingAmount, detail.currency)}</dd>
              </div>
            </dl>
            {detail.requestNote && <p className="rounded-xl bg-slate-50 p-3 text-sm"><strong>{text(language, 'savedNote')} :</strong> {detail.requestNote}</p>}
            {detail.target?.type === 'subscription_payment' && detail.target.withdrawn && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{text(language, 'withdrawalNotice')}</p>}
          </article>

          <article className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="flex items-center gap-2 text-lg font-bold"><Calculator size={18} aria-hidden="true" /> {text(language, 'usageTitle')}</h3>
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'daysElapsed')}</dt>
                <dd className="mt-1 font-bold">{detail.usage.daysElapsed}</dd>
              </div>
              {detail.usage.periodDays !== null && <div className="rounded-xl border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'periodDays')}</dt>
                <dd className="mt-1 font-bold">{detail.usage.periodDays}</dd>
              </div>}
              <div className="rounded-xl border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'downloads')}</dt>
                <dd className="mt-1 font-bold">{detail.usage.downloadsUsed} / {detail.usage.downloadLimit ?? '∞'}</dd>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'storiesRead')}</dt>
                <dd className="mt-1 font-bold">{detail.usage.storiesRead}</dd>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">{text(language, 'immediateConsent')}</dt>
                <dd className="mt-1 font-bold">{detail.usage.immediateAccessConsent ? text(language, 'yes') : text(language, 'no')}</dd>
              </div>
            </dl>
            <p className="text-xs text-slate-500">{text(language, 'noTracking')}</p>
          </article>

          <article className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="flex items-center gap-2 text-lg font-bold"><Calculator size={18} aria-hidden="true" /> {text(language, 'proposalTitle')}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <tbody>
                  {detail.proposal.lines.map((line) => <tr key={line.code} className="border-b border-slate-100 last:border-0">
                    <th scope="row" className="py-2 pe-3 text-start font-semibold text-slate-700">
                      {line.label}
                      {line.detail && <span className="mt-1 block text-xs font-normal text-slate-500">{line.detail}</span>}
                    </th>
                    <td className={`py-2 text-end font-mono font-bold ${line.amountMinor < 0 ? 'text-red-700' : 'text-slate-900'}`}>
                      {line.amountMinor < 0 ? `− ${line.amount.replace(/^-/, '')}` : line.amount}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>
            <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
              {text(language, 'proposalTitle')} : {money(detail.proposal.proposedAmount, detail.currency)}
              {detail.proposal.proposedMinor !== detail.proposal.paidMinor && <> · {text(language, 'deduction')} : {money(detail.proposal.deductionAmount, detail.currency)}</>}
            </p>

            {error && <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> {error}</p>}
            {statusMessage && <p role="status" className="flex items-start gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> {statusMessage}</p>}

            {detail.finalAmount !== null && !detail.canValidate && detail.status !== 'pending' && detail.status !== 'refund_failed' && <p className="text-sm text-slate-600">
              {text(language, 'finalAmount')} : <strong>{money(detail.finalAmount, detail.currency)}</strong>
              {detail.adjustmentReason && <> · {detail.adjustmentReason}</>}
            </p>}

            {(detail.canValidate || detail.status === 'refund_failed') && <form onSubmit={submitValidation} className="space-y-3 rounded-xl border border-slate-200 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">{text(language, 'finalAmount')} ({detail.currency})
                  <input
                    required
                    type="number"
                    min={0}
                    step="0.01"
                    dir="ltr"
                    value={finalAmount}
                    onChange={(event) => setFinalAmount(event.target.value)}
                    disabled={busy || !detail.canValidate}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-base font-bold"
                  />
                </label>
                <label className="block text-xs font-semibold text-slate-600">{text(language, 'adjustmentReason')}
                  <input
                    type="text"
                    maxLength={2000}
                    value={adjustmentReason}
                    onChange={(event) => setAdjustmentReason(event.target.value)}
                    disabled={busy || !detail.canValidate}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
              </div>
              {previewMinor === 0 && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{text(language, 'zeroWarning')}</p>}
              {detail.targetType === 'subscription_payment' && isFullWithdrawal && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{text(language, 'withdrawalNotice')}</p>}
              <div className="flex flex-wrap gap-4">
                {detail.targetType === 'subscription_payment' && !isFullWithdrawal && <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <input type="checkbox" checked={cancelSubscription} onChange={(event) => setCancelSubscription(event.target.checked)} disabled={busy || !detail.canValidate} className="h-4 w-4" />
                  {text(language, 'cancelSubscription')}
                </label>}
                {detail.targetType === 'order' && <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <input type="checkbox" checked={revokeAccess} onChange={(event) => setRevokeAccess(event.target.checked)} disabled={busy || !detail.canValidate} className="h-4 w-4" />
                  {text(language, 'revokeAccess')}
                </label>}
              </div>
              <button
                type="submit"
                disabled={busy || !detail.canValidate}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-900 px-5 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                {busy ? text(language, 'processing') : detail.canRetry ? text(language, 'retry') : text(language, 'validate')}
              </button>
            </form>}

            {(detail.status === 'pending' || detail.status === 'refund_failed') && <details className="rounded-xl border border-slate-200 p-3">
              <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-red-700"><XCircle size={15} aria-hidden="true" /> {text(language, 'reject')}</summary>
              <form onSubmit={submitRejection} className="mt-3 space-y-2">
                <label className="block text-xs font-semibold text-slate-600">{text(language, 'rejectReason')}
                  <textarea required minLength={3} maxLength={2000} rows={2} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm" />
                </label>
                <button type="submit" disabled={rejectBusy || rejectReason.trim().length < 3} className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-50">
                  {rejectBusy ? <Loader2 size={14} className="animate-spin" /> : text(language, 'rejectSubmit')}
                </button>
              </form>
            </details>}
          </article>

          <article className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="flex items-center gap-2 text-lg font-bold"><History size={18} aria-hidden="true" /> {text(language, 'historyTitle')}</h3>
            <ol className="space-y-2">
              {detail.history.map((event) => <li key={event.id} className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{eventTypeLabel(language, event.type)}</span>
                  <span className="text-xs text-slate-500">{formatDate(event.createdAt, language)}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {event.admin ? `${event.admin.firstName || ''} ${event.admin.lastName || ''} (${event.admin.email || '—'})` : actorTypeLabel(language, event.actorType)}
                  {typeof event.metadata?.providerRefundId === 'string' && event.metadata.providerRefundId ? ` · ${event.metadata.providerRefundId}` : ''}
                </p>
                {event.type !== 'refund_failed' && typeof event.metadata?.finalAmount === 'string' && event.metadata.finalAmount && <p className="mt-1 text-xs text-slate-600">
                  {text(language, 'finalAmount')} : {money(event.metadata.finalAmount, detail.currency)}
                  {typeof event.metadata?.newAmount === 'string' && event.metadata.amountModified ? ` (${String(event.metadata.oldAmount || '—')} → ${String(event.metadata.newAmount)})` : ''}
                </p>}
                {event.note && <p className="mt-1 text-xs text-slate-600">{event.note}</p>}
              </li>)}
            </ol>
          </article>
        </>}
      </section>
    </div>

    <ReasonsManager reasons={reasons} language={language} onChanged={async () => {
      await loadReasons();
      await loadList(filterStatus);
      if (selectedId !== null) await loadDetail(selectedId, false);
    }} />
  </div>;
}
