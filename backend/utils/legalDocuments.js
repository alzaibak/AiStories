/*
 * Textes légaux de départ (France / UE). Les textes personnalisés sont lus dans
 * le fichier local `backend/data/legal-pages.json` (ou l'ancien fichier local
 * `site-settings.json`), jamais en base de données.
 *
 * Les textes contiennent des champs entre crochets à compléter par l'éditeur
 * (société, SIRET, adresse, hébergeur, médiateur…). Ils ne remplacent pas une
 * relecture juridique. Aucune donnée personnelle réelle n'est écrite ici.
 */

const LEGAL_DOCUMENTS = [
  {
    code: 'legal-notice',
    path: '/mentions-legales',
    translations: {
      ar: {
        title: 'الإشعارات القانونية',
        body: `معلومات الناشر
- اسم الشركة أو الناشر: [NOM DE LA SOCIÉTÉ]
- الشكل القانوني: [FORME JURIDIQUE]
- رأس المال: [CAPITAL]
- العنوان الكامل: [ADRESSE]
- رقم السجل التجاري: [SIRET / RCS]
- البريد الإلكتروني للتواصل: [EMAIL]
- الهاتف: [TÉLÉPHONE]
- المسؤول عن النشر: [NOM DU RESPONSABLE DE PUBLICATION]

الاستضافة
- اسم المستضيف: [HÉBERGEUR]
- عنوان المستضيف: [ADRESSE HÉBERGEUR]
- هاتف المستضيف: [TÉLÉPHONE HÉBERGEUR]

الملكية الفكرية
جميع النصوص والقصص والتصاميم والشعارات والملفات المنشورة على هذا الموقع محمية بحقوق الملكية الفكرية. لا يُسمح بأي نسخ أو إعادة نشر دون إذن كتابي مسبق، باستثناء الاستخدام الشخصي غير التجاري.

المسؤولية والروابط
يبذل الناشر جهدًا معقولًا لضمان دقة المعلومات، ولا يتحمل المسؤولية عن انقطاع الخدمة أو عن محتوى المواقع الخارجية التي تشير إليها الروابط.

الوساطة وحل النزاعات
[À COMPLÉTER : coordonnées du médiateur de la consommation, le cas échéant]
لأي سؤال أو شكوى: [EMAIL].`
      },
      en: {
        title: 'Legal notice',
        body: `Publisher information
- Company or publisher name: [NOM DE LA SOCIÉTÉ]
- Legal form: [FORME JURIDIQUE]
- Share capital: [CAPITAL]
- Full postal address: [ADRESSE]
- Trade and company register number: [SIRET / RCS]
- Contact email: [EMAIL]
- Phone: [TÉLÉPHONE]
- Publication manager: [NOM DU RESPONSABLE DE PUBLICATION]

Hosting provider
- Host name: [HÉBERGEUR]
- Host address: [ADRESSE HÉBERGEUR]
- Host phone: [TÉLÉPHONE HÉBERGEUR]

Intellectual property
All texts, stories, designs, logos and files published on this website are protected by intellectual property rights. No copying or redistribution is allowed without prior written permission, except for personal, non-commercial use.

Liability and links
The publisher makes reasonable efforts to keep information accurate and is not liable for service interruptions or for the content of third-party websites linked from this site.

Consumer mediation and disputes
[À COMPLÉTER : coordonnées du médiateur de la consommation, le cas échéant]
For any question or complaint: [EMAIL].`
      },
      fr: {
        title: 'Mentions légales',
        body: `Informations sur l’éditeur
- Nom de la société ou de l’éditeur : [NOM DE LA SOCIÉTÉ]
- Forme juridique : [FORME JURIDIQUE]
- Capital social : [CAPITAL]
- Adresse complète : [ADRESSE]
- Numéro SIRET / RCS : [SIRET / RCS]
- E-mail de contact : [EMAIL]
- Téléphone : [TÉLÉPHONE]
- Responsable de la publication : [NOM DU RESPONSABLE DE PUBLICATION]

Hébergeur
- Nom de l’hébergeur : [HÉBERGEUR]
- Adresse de l’hébergeur : [ADRESSE HÉBERGEUR]
- Téléphone de l’hébergeur : [TÉLÉPHONE HÉBERGEUR]

Propriété intellectuelle
L’ensemble des textes, histoires, créations graphiques, logos et fichiers publiés sur ce site est protégé par les droits de propriété intellectuelle. Toute reproduction ou diffusion sans autorisation écrite préalable est interdite, sauf usage personnel et non commercial.

Responsabilité et liens
L’éditeur met en œuvre des moyens raisonnables pour assurer l’exactitude des informations. Il ne peut être tenu responsable des interruptions de service ni du contenu des sites tiers accessibles par des liens.

Médiation et litiges
[À COMPLÉTER : coordonnées du médiateur de la consommation, le cas échéant]
Pour toute question ou réclamation : [EMAIL].`
      }
    }
  },
  {
    code: 'terms-of-sale',
    path: '/cgv',
    translations: {
      ar: {
        title: 'الشروط العامة للبيع',
        body: `1. مجال التطبيق
تنظم هذه الشروط العامة للبيع العلاقة بين [NOM DE LA SOCIÉTÉ] (المشار إليها فيما بعد بـ «البائع») وأي شخص يشتري منتجًا رقميًا أو كتابًا مطبوعًا أو خدمة عبر الموقع.

2. المنتجات والأسعار
تُعرض المنتجات مع وصفها وأسعارها بالعملة المعلنة. تُحسب الأسعار عند الدفع من طرف الخادم. لا يُقبل أي سعر أو إجمالي يرسله المستخدم.

3. الطلب والدفع
يُنشأ الطلب بعد التحقق من السلة والتوفر. يتم الدفع عبر مزودي الدفع المعلنين (Stripe و/أو PayPal). لا يُعتبر الدفع مكتملًا إلا بعد تأكيد موقّع من مزود الدفع. لا نحتفظ ببيانات البطاقة البنكية.

4. التسليم
- الكتب الإلكترونية: تُتاح عبر رابط تنزيل شخصي بعد تأكيد الدفع، ضمن الحد المعلن لكل شراء.
- الكتب المطبوعة: تُشحن إلى العنوان المُدخل في الطلب، إلى البلدان المعلنة فقط. مدة التسليم تقديرية.

5. حق التراجع لمدة 14 يومًا
للمشتري حق التراجع خلال 14 يومًا من استلام المنتج دون تقديم سبب، وفقًا للقانون المعمول به. يجب إبلاغ البائع قبل انتهاء المدة عبر [EMAIL] أو من حسابه.
استثناء: المحتوى الرقمي (الكتب الإلكترونية) يُسلَّم فورًا بموافقة صريحة من المشتري، ويسقط حق التراجع بعد بدء التنزيل.
تُطبَّق شروط الإرجاع والاسترداد المنشورة على صفحة سياسة الإرجاع.

6. الضمانات والمسؤولية
يستفيد المشتري من الضمانات القانونية المعمول بها. لا يتحمل البائع المسؤولية عن الاستخدام غير الصحيح للمنتجات الرقمية.

7. خدمة العملاء والنزاعات
لأي سؤال: [EMAIL]. في حال عدم التوصل إلى حل ودي: [À COMPLÉTER : médiateur de la consommation]. يسري القانون الفرنسي.`
      },
      en: {
        title: 'Terms of sale',
        body: `1. Scope
These terms of sale govern the relationship between [NOM DE LA SOCIÉTÉ] (the “Seller”) and any person buying a digital product, a printed book or a service on this website.

2. Products and prices
Products are shown with their description and price in the displayed currency. Prices are calculated by the server at checkout. No price or total sent by the user is accepted.

3. Orders and payment
An order is created after the cart and availability are checked. Payment is made through the displayed payment providers (Stripe and/or PayPal). Payment is complete only after a signed confirmation from the provider. We never store card data.

4. Delivery
- E-books: made available through a personal download link after payment confirmation, within the announced limit for each purchase.
- Printed books: shipped to the address entered in the order, only to the announced countries. Delivery times are estimates.

5. 14-day right of withdrawal
The buyer has the right to withdraw within 14 days of receiving the product without giving a reason, under applicable law. The Seller must be informed before the period ends through [EMAIL] or from the account area.
Exception: digital content (e-books) is delivered immediately with the buyer’s explicit consent, and the right of withdrawal ends once download starts.
The return and refund rules published on the returns policy page apply.

6. Warranties and liability
The buyer benefits from applicable legal warranties. The Seller is not liable for misuse of digital products.

7. Customer service and disputes
Questions: [EMAIL]. If no amicable solution is found: [À COMPLÉTER : médiateur de la consommation]. French law applies.`
      },
      fr: {
        title: 'Conditions générales de vente (CGV)',
        body: `1. Champ d’application
Les présentes conditions générales de vente régissent la relation entre [NOM DE LA SOCIÉTÉ] (le « Vendeur ») et toute personne achetant un produit numérique, un livre imprimé ou un service sur ce site.

2. Produits et prix
Les produits sont présentés avec leur description et leur prix dans la devise affichée. Les prix sont calculés par le serveur au moment du paiement. Aucun prix ni total envoyé par l’utilisateur n’est accepté.

3. Commande et paiement
La commande est créée après vérification du panier et des disponibilités. Le paiement passe par les prestataires affichés (Stripe et/ou PayPal). Le paiement n’est réputé complet qu’après confirmation signée du prestataire. Aucune donnée de carte n’est conservée.

4. Livraison
- Livres électroniques : mis à disposition par un lien de téléchargement personnel après confirmation du paiement, dans la limite annoncée pour chaque achat.
- Livres imprimés : expédiés à l’adresse indiquée dans la commande, uniquement vers les pays annoncés. Les délais sont indicatifs.

5. Droit de rétractation de 14 jours
L’acheteur dispose d’un délai de 14 jours à compter de la réception du produit pour se rétracter, sans avoir à motiver sa décision, conformément à la loi applicable. Le Vendeur doit être informé avant la fin du délai via [EMAIL] ou depuis son compte.
Exception : les contenus numériques (livres électroniques) sont fournis immédiatement avec l’accord exprès de l’acheteur ; le droit de rétractation s’éteint dès le début du téléchargement.
Les conditions de retour et de remboursement publiées sur la page politique de retour s’appliquent.

6. Garanties et responsabilité
L’acheteur bénéficie des garanties légales applicables. Le Vendeur ne peut être tenu responsable d’un usage impropre des produits numériques.

7. Service client et litiges
Questions : [EMAIL]. En cas d’échec d’une solution amiable : [À COMPLÉTER : médiateur de la consommation]. Le droit français s’applique.`
      }
    }
  },
  {
    code: 'privacy-policy',
    path: '/confidentialite',
    translations: {
      ar: {
        title: 'سياسة الخصوصية',
        body: `1. المسؤول عن معالجة البيانات
[NOM DE LA SOCIÉTÉ] — [ADRESSE] — [EMAIL]. مسؤول حماية البيانات: [À COMPLÉTER].

2. البيانات المجمّعة
- بيانات الحساب: الاسم، البريد الإلكتروني، اللغة، كلمة المرور المشفّرة.
- بيانات الطلبات والتبرعات: المنتجات، المبالغ، الحالة، عنوان التوصيل، سجل الدفع (دون بيانات بطاقة).
- بيانات الاستخدام: تقدّم القراءة، التقييمات، الملفات المحمّلة.
- بيانات تقنية: عنوان IP، سجلات الأمان والجلسات.

3. أغراض المعالجة والأساس القانوني
- تنفيذ العقد: الحساب، الطلبات، التنزيل، التوصيل.
- الالتزام القانوني: الفواتير والمحاسبة ومكافحة الاحتيال.
- الموافقة: رسائل التسويق (يمكن سحب الموافقة في أي وقت).
- المصلحة المشروعة: أمن الموقع ومنع إساءة الاستخدام.

4. مدة الحفظ
تُحفظ البيانات الحسابية ما دام الحساب نشطًا. عند حذف الحساب تُحذف البيانات الشخصية وتُجهَّل الطلبات والتبرعات اللازمة للمحاسبة. تحفظ السجلات القانونية للمدة التي يفرضها القانون.

5. المستفيدون
مزودو الدفع (Stripe وPayPal)، مزود البريد الإلكتروني، مزود الاستضافة، ومقدمو الخدمات التقنية. لا تُباع البيانات الشخصية.

6. الحقوق
لك حق الوصول والتصحيح والحذف والاعتراض والنقل والتقييد. يمكنك تنزيل بياناتك (ملف JSON) أو حذف حسابك من صفحة الحساب، أو مراسلتنا على [EMAIL]. يمكنك تقديم شكوى إلى السلطة المختصة (في فرنسا: CNIL).

7. ملفات تعريف الارتباط
راجع سياسة ملفات تعريف الارتباط. لا تُحمَّل أي ملفات غير ضرورية قبل موافقتك.`
      },
      en: {
        title: 'Privacy policy',
        body: `1. Data controller
[NOM DE LA SOCIÉTÉ] — [ADRESSE] — [EMAIL]. Data protection officer: [À COMPLÉTER].

2. Data collected
- Account data: name, email address, language, encrypted password.
- Orders and donations: products, amounts, status, shipping address, payment history (no card data).
- Usage data: reading progress, reviews, downloaded files.
- Technical data: IP address, security logs and sessions.

3. Purposes and legal bases
- Contract performance: account, orders, downloads, delivery.
- Legal obligations: invoices, accounting, fraud prevention.
- Consent: marketing emails (consent can be withdrawn at any time).
- Legitimate interest: website security and abuse prevention.

4. Retention
Account data is kept while the account is active. When the account is deleted, personal data is erased and orders and donations needed for accounting are anonymised. Legal records are kept for the period required by law.

5. Recipients
Payment providers (Stripe and PayPal), email provider, hosting provider and technical service providers. Personal data is never sold.

6. Your rights
You have the right to access, rectify, erase, object, port and restrict processing. You can download your data (JSON file) or delete your account from the account page, or contact us at [EMAIL]. You may lodge a complaint with a supervisory authority (in France: CNIL).

7. Cookies
See the cookie policy. No non-essential cookies are loaded before your consent.`
      },
      fr: {
        title: 'Politique de confidentialité',
        body: `1. Responsable du traitement
[NOM DE LA SOCIÉTÉ] — [ADRESSE] — [EMAIL]. Délégué à la protection des données : [À COMPLÉTER].

2. Données collectées
- Données de compte : nom, adresse e-mail, langue, mot de passe chiffré.
- Données de commandes et de dons : produits, montants, statut, adresse de livraison, historique de paiement (aucune donnée de carte).
- Données d’usage : progression de lecture, avis, fichiers téléchargés.
- Données techniques : adresse IP, journaux de sécurité et sessions.

3. Finalités et bases légales
- Exécution du contrat : compte, commandes, téléchargements, livraison.
- Obligations légales : factures, comptabilité, prévention de la fraude.
- Consentement : e-mails marketing (retirable à tout moment).
- Intérêt légitime : sécurité du site et prévention des abus.

4. Durées de conservation
Les données de compte sont conservées tant que le compte est actif. Lors de la suppression du compte, les données personnelles sont effacées et les commandes et dons nécessaires à la comptabilité sont anonymisés. Les documents légaux sont conservés pendant la durée imposée par la loi.

5. Destinataires
Prestataires de paiement (Stripe et PayPal), prestataire d’e-mail, hébergeur et prestataires techniques. Les données personnelles ne sont jamais vendues.

6. Vos droits
Vous disposez des droits d’accès, de rectification, d’effacement, d’opposition, de portabilité et de limitation. Vous pouvez télécharger vos données (fichier JSON) ou supprimer votre compte depuis la page compte, ou nous écrire à [EMAIL]. Vous pouvez saisir une autorité de contrôle (en France : la CNIL).

7. Cookies
Voir la politique de cookies. Aucun cookie non essentiel n’est chargé avant votre consentement.`
      }
    }
  },
  {
    code: 'cookie-policy',
    path: '/cookies',
    translations: {
      ar: {
        title: 'سياسة ملفات تعريف الارتباط',
        body: `1. ما هي ملفات تعريف الارتباط؟
ملفات صغيرة يخزنها الموقع أو التطبيق على جهازك لتشغيل الخدمة أو حفظ اختياراتك.

2. الملفات الضرورية (بدون موافقة)
- ملفات الجلسة (stories_sid) ورمز الحماية من طلبات المزيفة (stories_csrf).
- حفظ السلة المحلية، اللغة، المظهر، وتفضيل بلد التوصيل.
- حفظ اختيارك بشأن ملفات تعريف الارتباط.

3. الملفات غير الضرورية (بعد الموافقة فقط)
- إحصاءات الزيارات وقياس الأداء.
- التسويق والإعلانات.
لا يتم تحميل أي ملف أو نص برمجي من هذه الفئة قبل موافقتك الصريحة.

4. إدارة اختيارك
يمكنك قبول الكل أو الرفض أو التخصيص عبر الشريط الظاهر عند أول زيارة. يمكنك تغيير اختيارك في أي وقت بمسح بيانات الموقع من المتصفح أو التطبيق. رفض الملفات غير الضرورية لا يمنع الشراء أو القراءة.

5. التواصل
لأي سؤال: [EMAIL]. راجع أيضًا سياسة الخصوصية.`
      },
      en: {
        title: 'Cookie policy',
        body: `1. What are cookies?
Small files stored by the website or app on your device to run the service or remember your choices.

2. Essential cookies (no consent required)
- Session cookie (stories_sid) and anti-forgery token (stories_csrf).
- Local cart, language, theme and shipping country preference.
- Storage of your cookie choice.

3. Non-essential cookies (only after consent)
- Visit statistics and performance measurement.
- Marketing and advertising.
No cookie or script from this category is loaded before your explicit consent.

4. Managing your choice
You can accept all, refuse or customise from the banner shown on the first visit. You can change your choice at any time by clearing the site or app data in your browser. Refusing non-essential cookies never blocks reading or buying.

5. Contact
Questions: [EMAIL]. See also the privacy policy.`
      },
      fr: {
        title: 'Politique de cookies',
        body: `1. Qu’est-ce qu’un cookie ?
Un petit fichier enregistré par le site ou l’application sur votre appareil pour faire fonctionner le service ou mémoriser vos choix.

2. Cookies essentiels (sans consentement)
- Cookie de session (stories_sid) et jeton anti-falsification (stories_csrf).
- Panier local, langue, thème et pays de livraison préféré.
- Mémorisation de votre choix concernant les cookies.

3. Cookies non essentiels (après consentement uniquement)
- Statistiques de visite et mesure de performance.
- Marketing et publicité.
Aucun cookie ni script de cette catégorie n’est chargé avant votre consentement explicite.

4. Gérer votre choix
Vous pouvez accepter tout, refuser ou personnaliser depuis le bandeau affiché à la première visite. Vous pouvez changer votre choix à tout moment en effaçant les données du site ou de l’application dans votre navigateur. Refuser les cookies non essentiels ne bloque ni la lecture ni l’achat.

5. Contact
Questions : [EMAIL]. Voir aussi la politique de confidentialité.`
      }
    }
  }
];

function findLegalDocument(code) {
  const normalized = String(code || '').trim().toLowerCase();
  return LEGAL_DOCUMENTS.find((document) => document.code === normalized) || null;
}

function pickLanguage(language) {
  return ['ar', 'en', 'fr'].includes(language) ? language : 'ar';
}

const LEGAL_PLACEHOLDERS = [
  ['[NOM DE LA SOCIÉTÉ]', 'publisherName'],
  ['[FORME JURIDIQUE]', 'legalForm'],
  ['[CAPITAL]', 'capital'],
  ['[ADRESSE]', 'address'],
  ['[SIRET / RCS]', 'siret'],
  ['[TÉLÉPHONE]', 'phone'],
  ['[NOM DU RESPONSABLE DE PUBLICATION]', 'publicationManager'],
  ['[HÉBERGEUR]', 'hostName'],
  ['[ADRESSE HÉBERGEUR]', 'hostAddress'],
  ['[TÉLÉPHONE HÉBERGEUR]', 'hostPhone']
];
const MEDIATOR_PLACEHOLDERS = [
  '[À COMPLÉTER : coordonnées du médiateur de la consommation, le cas échéant]',
  '[À COMPLÉTER : médiateur de la consommation]'
];

/**
 * Remplace les champs entre crochets des textes légaux par les informations
 * saisies dans les réglages du site. Un champ vide laisse le marqueur en place
 * pour que l'éditeur sache ce qu'il reste à compléter.
 */
function applyLegalPlaceholders(text, settings) {
  if (typeof text !== 'string' || !settings || typeof settings !== 'object') return text;
  const legal = settings.legal && typeof settings.legal === 'object' ? settings.legal : {};
  const contactEmail = typeof settings.contactEmail === 'string' ? settings.contactEmail.trim() : '';
  let result = text;
  for (const [placeholder, key] of LEGAL_PLACEHOLDERS) {
    const value = typeof legal[key] === 'string' ? legal[key].trim() : '';
    if (value) result = result.split(placeholder).join(value);
  }
  if (contactEmail) result = result.split('[EMAIL]').join(contactEmail);
  const mediator = typeof legal.mediator === 'string' ? legal.mediator.trim() : '';
  if (mediator) {
    for (const placeholder of MEDIATOR_PLACEHOLDERS) result = result.split(placeholder).join(mediator);
  }
  return result;
}

function applyLegalPlaceholdersToDocument(document, settings) {
  if (!settings) return document;
  return {
    ...document,
    title: applyLegalPlaceholders(document.title, settings),
    body: applyLegalPlaceholders(document.body, settings)
  };
}

/**
 * Retourne le texte affiché pour un document légal : la version enregistrée
 * par l'administration quand elle existe et n'est pas vide, sinon le modèle
 * par défaut dans la langue demandée (repli arabe puis français puis anglais).
 * Si `settings` est fourni, les champs entre crochets sont remplacés par les
 * informations légales des réglages du site.
 */
function resolveLegalDocument(code, { language = 'ar', stored = null, settings = null } = {}) {
  const document = findLegalDocument(code);
  if (!document) return null;
  const requested = pickLanguage(language);
  const fallbackOrder = [requested, 'ar', 'fr', 'en'];
  const storedTranslations = stored && typeof stored === 'object' ? stored : {};
  for (const candidate of fallbackOrder) {
    const value = storedTranslations[candidate];
    if (!value || typeof value.title !== 'string' || !value.title.trim()) continue;
    const isHtml = value.html === true || typeof value.contentHtml === 'string';
    const body = typeof value.body === 'string'
      ? value.body
      : (typeof value.contentHtml === 'string' ? value.contentHtml : '');
    if (!body.trim()) continue;
    return {
      ...applyLegalPlaceholdersToDocument(
        { code: document.code, path: document.path, language: requested, title: value.title, body },
        settings
      ),
      html: isHtml
    };
  }
  for (const candidate of fallbackOrder) {
    const value = document.translations[candidate];
    if (value && value.title && value.body) {
      return {
        ...applyLegalPlaceholdersToDocument(
          { code: document.code, path: document.path, language: requested, title: value.title, body: value.body },
          settings
        ),
        html: false
      };
    }
  }
  return null;
}

/** Copie complète des modèles (les trois langues) pour l'écran d'administration. */
function legalDocumentDefaults() {
  return LEGAL_DOCUMENTS.map((document) => ({
    code: document.code,
    path: document.path,
    translations: {
      ar: { ...document.translations.ar },
      en: { ...document.translations.en },
      fr: { ...document.translations.fr }
    }
  }));
}

module.exports = {
  LEGAL_DOCUMENTS,
  LEGAL_CODES: LEGAL_DOCUMENTS.map((document) => document.code),
  findLegalDocument,
  resolveLegalDocument,
  applyLegalPlaceholders,
  legalDocumentDefaults
};
