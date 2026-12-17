// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useEffect, useState, FormEvent } from 'react';
import { BookOpen, CreditCard, ShieldCheck, ShoppingBag } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { ApiError, api } from '@/lib/api';
import { isNativeApp } from '@/lib/offline/runtime';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, Link, useLocalizedNavigate, bookLanguageLabel, Container, formatPrice, LoadingState, ErrorState, CartItem, CartPayload, GUEST_CART_KEY, readPreferredShippingCountry, storePreferredShippingCountry, readGuestCart, cartLinePath, emptyCart, countryLabel } from './StoryPlatform';

export function CartPage() {
  const language = useSiteLanguage();
  const navigate = useLocalizedNavigate();
  const { user, isLoading } = useStoryAuth();
  const [cart, setCart] = useState<CartPayload>(emptyCart);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyBook, setBusyBook] = useState<number | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'paypal'>('card');
  const [promoCode, setPromoCode] = useState('');
  const [digitalConsent, setDigitalConsent] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsError, setTermsError] = useState<string | null>(null);
  const [shippingAddress, setShippingAddress] = useState({ name: '', line1: '', city: '', postalCode: '', country: '', phone: '' });
  const [savedAddressSource, setSavedAddressSource] = useState<'profile' | 'order' | null>(null);

  // The profile address fills the empty fields; without one, the address of the
  // latest physical order is used. Anything the reader types always wins.
  useEffect(() => {
    if (!user || user.role !== 'READER') return;
    let active = true;
    api.get<{ address: Record<string, unknown> | null; source?: 'profile' | 'order' | null }>('/me/shipping-address')
      .then(({ address, source }) => {
        if (!active) return;
        const preferredCountry = readPreferredShippingCountry();
        if (!address) {
          if (preferredCountry) setShippingAddress((current) => ({ ...current, country: current.country || preferredCountry }));
          return;
        }
        const pick = (...keys: string[]) => {
          for (const key of keys) {
            const value = address[key];
            if (typeof value === 'string' && value.trim()) return value.trim();
          }
          return '';
        };
        const saved = {
          name: pick('name', 'fullName', 'recipient'),
          line1: pick('line1', 'address', 'line_1', 'addressLine1'),
          city: pick('city', 'town'),
          postalCode: pick('postalCode', 'postal_code', 'zip'),
          country: pick('country', 'countryCode', 'country_code').toUpperCase(),
          phone: pick('phone', 'phoneNumber', 'phone_number')
        };
        if (!Object.values(saved).some(Boolean)) return;
        setShippingAddress((current) => ({
          name: current.name || saved.name,
          line1: current.line1 || saved.line1,
          city: current.city || saved.city,
          postalCode: current.postalCode || saved.postalCode,
          // The country chosen on a book page wins over the stored profile one.
          country: current.country || preferredCountry || saved.country,
          phone: current.phone || saved.phone
        }));
        setSavedAddressSource(source === 'order' ? 'order' : 'profile');
      })
      .catch(() => { /* no saved address: the reader types it below */ });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (!user || user.role !== 'READER') { setLoading(false); return; }
    let active = true;
    setLoading(true);
    api.get<CartPayload>('/cart')
      .then((value) => { if (active) setCart(value); })
      .catch((caught) => { if (active) setError(caught instanceof Error ? caught.message : 'تعذر تحميل السلة.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (!user || user.role !== 'READER') return;
    const guestLines = readGuestCart();
    if (!guestLines.length) return;
    let active = true;
    api.post<CartPayload>('/cart/merge', { items: guestLines })
      .then((value) => {
        if (!active) return;
        window.localStorage.removeItem(GUEST_CART_KEY);
        setCart(value);
        setLoading(false);
        window.dispatchEvent(new Event('cart:changed'));
      })
      .catch(() => { /* The server cart still loads; guest lines stay for a retry. */ });
    return () => { active = false; };
  }, [user]);

  // PayPal can disappear between two cart loads (credentials removed): never
  // submit it when the server says it is unavailable, and fall back to Stripe.
  useEffect(() => {
    if (!cart.paypalEnabled && paymentMethod === 'paypal') setPaymentMethod('card');
  }, [cart.paypalEnabled, paymentMethod]);

  // The printed shipping fee depends on the destination country: refetch the
  // cart (debounced while typing) so the summary shows the real total.
  useEffect(() => {
    if (!user || user.role !== 'READER' || !cart.hasPrint) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const query = shippingAddress.country ? `?country=${encodeURIComponent(shippingAddress.country)}` : '';
      api.get<CartPayload>(`/cart${query}`)
        .then((value) => { if (active) setCart(value); })
        .catch(() => { /* the previous shipping estimate stays visible */ });
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [user, shippingAddress.country, cart.hasPrint]);

  async function updateQuantity(item: CartItem, quantity: number) {
    if (quantity < 1) return;
    setBusyBook(item.bookId);
    setError(null);
    try {
      setCart(await api.patch<CartPayload>(cartLinePath(item), { quantity }));
      window.dispatchEvent(new Event('cart:changed'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر تحديث الكمية.');
    } finally {
      setBusyBook(null);
    }
  }

  async function updateLanguage(item: CartItem, languageChoice: string) {
    setBusyBook(item.bookId);
    setError(null);
    try {
      setCart(await api.patch<CartPayload>(cartLinePath(item), { language: languageChoice }));
      window.dispatchEvent(new Event('cart:changed'));
    } catch (caught) {
      setError(caught instanceof ApiError && caught.code === 'LANGUAGE_IN_CART'
        ? 'هذه اللغة موجودة بالفعل في سلتك — احذف السطر الآخر أو اختر لغة مختلفة.'
        : (caught instanceof Error ? caught.message : t('تعذر تحديث لغة الكتاب.', language)));
    } finally {
      setBusyBook(null);
    }
  }

  async function removeItem(item: CartItem) {
    setBusyBook(item.mysteryBoxId ?? item.bookId);
    setError(null);
    try {
      setCart(await api.delete<CartPayload>(cartLinePath(item)));
      window.dispatchEvent(new Event('cart:changed'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر حذف الكتاب.');
    } finally {
      setBusyBook(null);
    }
  }

  async function checkout(event: FormEvent) {
    event.preventDefault();
    if (!cart.items.length) return;
    setTermsError(null);
    if (!termsAccepted) {
      setTermsError(t('يجب الموافقة على الشروط العامة للبيع قبل المتابعة.', language));
      return;
    }
    // No digital or physical order is paid inside the native shell: the store
    // billing rules apply to e-books and subscriptions, and a Stripe redirect
    // would leave the WebView for the website. The cart stays usable as a list.
    if (isNativeApp()) {
      setError('الدفع غير متاح داخل التطبيق.');
      return;
    }
    const hasEbook = cart.items.some((item) => item.format === 'ebook');
    const printItem = cart.items.some((item) => item.format === 'print');
    const boxItem = cart.items.find((item) => item.format === 'mystery_box');
    setConsentError(null);
    if (hasEbook && !digitalConsent) {
      setConsentError('يجب الموافقة على شروط التنزيل الرقمي قبل المتابعة.');
      return;
    }
    if (printItem && (!shippingAddress.name || !shippingAddress.line1 || !shippingAddress.city || !shippingAddress.postalCode || !shippingAddress.country || !shippingAddress.phone)) {
      setError('أكمل عنوان التوصيل للكتب المطبوعة.');
      return;
    }
    if (printItem && cart.shippingCountryAllowed === false) {
      setError(`لا نوصّل الكتب المطبوعة إلى ${countryLabel(shippingAddress.country, language)}. اختر بلدًا من الدول المتاحة.`);
      return;
    }
    // The mystery box keeps its own checkout: reservation, per-person limit and
    // destination-based shipping are already enforced there.
    if (boxItem) {
      if (boxItem.requiresDigitalConsent && !digitalConsent) {
        setConsentError('وافق على تسليم المحتوى الرقمي قبل متابعة الدفع.');
        return;
      }
      if (boxItem.requiresShipping && !shippingAddress.country) {
        setError('اختر بلد التوصيل للصندوق.');
        return;
      }
      setCheckingOut(true);
      setError(null);
      try {
        const response = await api.post<{ checkoutUrl: string }>(`/mystery-box/${boxItem.slug}/checkout`, {
          language,
          ...(boxItem.requiresShipping ? { country: shippingAddress.country } : {}),
          digitalContentConsent: boxItem.requiresDigitalConsent ? digitalConsent : false
        });
        await api.delete<CartPayload>(cartLinePath(boxItem)).catch(() => undefined);
        window.dispatchEvent(new Event('cart:changed'));
        window.location.assign(response.checkoutUrl);
      } catch (caught) {
        const code = caught instanceof ApiError ? String(caught.code || '') : '';
        setError(/PER_USER|LIMIT/i.test(code)
          ? 'الحد الأقصى لشراء هذا الصندوق لكل عميل تم بلوغه.'
          : /SOLD_OUT|STOCK/i.test(code)
            ? 'نُفدت كمية الصندوق. لم يُخصم منك شيء.'
            : (caught instanceof Error ? caught.message : 'تعذر بدء الدفع.'));
        setCheckingOut(false);
      }
      return;
    }
    if (paymentMethod === 'paypal' && promoCode.trim()) {
      setError('رموز الخصم غير مدعومة مع PayPal حاليًا. أزل الرمز أو اختر البطاقة.');
      return;
    }
    setCheckingOut(true);
    setError(null);
    try {
      const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
      const response = await api.post<{ checkoutUrl: string; orderId: number; paymentProvider?: 'stripe' | 'paypal' }>('/payments/books/checkout', {
        items: cart.items.map((item) => ({
          bookId: item.bookId,
          quantity: item.quantity,
          format: item.format,
          ...(item.format === 'ebook' && item.language ? { language: item.language } : {})
        })),
        language,
        method: paymentMethod,
        digitalConsent: hasEbook ? digitalConsent : false,
        ...(promoCode.trim() ? { promoCode: promoCode.trim() } : {}),
        ...(cart.hasPhysical ? { shippingAddress } : {})
      }, { headers: { 'Idempotency-Key': key } });
      window.location.assign(response.checkoutUrl);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر بدء الدفع.');
      setCheckingOut(false);
    }
  }

  const cartHasPrint = cart.items.some((item) => item.format === 'print');
  const cartBox = cart.items.find((item) => item.format === 'mystery_box');
  const cartBoxNeedsShipping = Boolean(cartBox?.requiresShipping);

  if (isLoading || loading) return <SiteLayout><Container className="py-16"><LoadingState /></Container></SiteLayout>;
  if (!user) {
    const guestCount = readGuestCart().reduce((sum, line) => sum + line.quantity, 0);
    return <SiteLayout><Container className="max-w-2xl py-16"><div className="rounded-3xl border border-line bg-surface p-8 text-center"><ShoppingBag className="mx-auto text-brand-ink" size={36} /><h1 className="mt-4 text-2xl font-semibold text-brand-ink">سلة المشتريات</h1><p className="mt-2 text-ink-muted">{guestCount ? `لديك ${guestCount} كتاب في السلة المؤقتة. سجّل الدخول لدمجها وإتمام الشراء.` : 'سجّل الدخول لعرض سلتك وإتمام الشراء بأمان.'}</p><button onClick={() => navigate('/login')} className="mt-6 rounded-full bg-brand px-6 py-3 font-semibold text-brand-on">تسجيل الدخول</button></div></Container></SiteLayout>;
  }

  return <SiteLayout><main><Container className="max-w-6xl py-12 sm:py-16">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-sm font-semibold text-brand-ink">متجر الحكايات</p><h1 className="mt-2 text-3xl font-semibold text-brand-ink">سلة المشتريات</h1></div><Link to="/books" className="font-semibold text-brand-ink underline">متابعة التسوق</Link></div>
    {error && <div className="mt-5"><ErrorState message={error} /></div>}
    {!cart.items.length ? <div className="mt-8 rounded-3xl border border-line bg-surface p-10 text-center"><ShoppingBag className="mx-auto text-brand-ink" size={38} /><h2 className="mt-4 text-xl font-semibold text-brand-ink">سلتك فارغة</h2><p className="mt-2 text-ink-muted">أضف كتابًا إلكترونيًا أو نسخة مطبوعة للبدء.</p><Link to="/books" className="mt-6 inline-block rounded-full bg-brand px-6 py-3 font-semibold text-brand-on">تصفح الكتب</Link></div> :
    <div className="mt-8 grid gap-8 lg:grid-cols-[1.4fr_0.8fr]">
      <section className="space-y-4">{cart.items.map((item) => <article key={item.format === 'mystery_box' ? `box-${item.mysteryBoxId}` : `${item.bookId}-${item.format}-${item.language || 'print'}`} className="flex gap-4 rounded-2xl border border-line bg-surface p-4 sm:p-5">
        <div className="h-28 w-20 shrink-0 overflow-hidden rounded-xl bg-surface-soft">{item.cover ? <img src={item.cover} alt="" className="h-full w-full object-cover" /> : <BookOpen className="m-5 text-brand-ink" size={28} />}</div>
        <div className="min-w-0 flex-1"><h2 className="font-semibold text-brand-ink">{item.title}</h2><p className="mt-1 text-sm text-ink-muted">{item.format === 'mystery_box' ? 'صندوق غامض · يُكشف محتواه بعد الشراء' : item.format === 'ebook' ? `كتاب إلكتروني · ${item.language ? bookLanguageLabel(item.language) : ''} · تنزيل فوري` : 'نسخة مطبوعة'}</p><p className="mt-2 font-semibold text-brand-ink">{formatPrice(item.unitPrice, item.currency, language)}</p>
          {!item.available && <p className="mt-1 text-xs font-semibold text-danger">الكمية المطلوبة غير متوفرة حاليًا.</p>}
          {item.format === 'ebook' && item.languages.length > 1 && <label className="mt-2 block text-xs font-semibold text-ink">{t('لغة ملف الكتاب:', language)}
            <select value={item.language || item.languages[0]} onChange={(event) => void updateLanguage(item, event.target.value)} disabled={busyBook === item.bookId} className="mt-1 w-full rounded-xl border border-line px-3 py-2 text-sm font-normal disabled:opacity-50">{item.languages.map((code) => <option key={code} value={code}>{bookLanguageLabel(code)}</option>)}</select>
          </label>}
          {item.format === 'ebook' && item.languages.length === 1 && <p className="mt-1 text-xs font-semibold text-brand-ink">{t('نسخة PDF:', language)} {bookLanguageLabel(item.language)}</p>}
          {item.alreadyOwned && <p className="mt-1 text-xs font-semibold text-brand-ink">{t('لديك نسخة سابقة من هذا الكتاب — يمكنك شراؤه مرة أخرى والحصول على تنزيل جديد.', language)}{item.ownedLanguages.length ? ` (${item.ownedLanguages.map((code) => bookLanguageLabel(code)).join(' · ')})` : ''}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {item.format === 'print' ? <div className="inline-flex items-center rounded-full border border-line"><button type="button" onClick={() => void updateQuantity(item, item.quantity - 1)} disabled={busyBook === item.bookId || item.quantity <= 1} className="px-3 py-1.5 disabled:opacity-40">−</button><span className="min-w-8 text-center text-sm font-semibold">{item.quantity}</span><button type="button" onClick={() => void updateQuantity(item, item.quantity + 1)} disabled={busyBook === item.bookId || (item.stockQuantity !== null && item.quantity >= item.stockQuantity)} className="px-3 py-1.5 disabled:opacity-40">+</button></div> : <span className="rounded-full bg-surface-soft px-3 py-1.5 text-xs font-semibold text-ink-muted">{item.format === 'mystery_box' ? 'صندوق واحد لكل طلب' : 'الكمية: 1'}</span>}
            <button type="button" onClick={() => void removeItem(item)} disabled={busyBook === (item.bookId ?? item.mysteryBoxId ?? null)} className="text-sm font-semibold text-danger underline disabled:opacity-40">حذف</button>
          </div>
        </div>
      </article>)}</section>
      <form onSubmit={checkout} className="h-fit space-y-4 rounded-3xl border border-line bg-surface p-6 lg:sticky lg:top-24">
        <h2 className="text-xl font-semibold text-brand-ink">ملخص الطلب</h2>
        <div className="space-y-2 border-b border-line pb-4 text-sm"><div className="flex justify-between"><span>المجموع الفرعي</span><span>{formatPrice(cart.subtotal, cart.currency, language)}</span></div>{cart.hasPhysical && <div className="flex justify-between"><span>{cart.shippingCountry ? `الشحن إلى ${countryLabel(cart.shippingCountry, language)}` : 'الشحن'}</span><span>{cart.shippingAtCheckout ? 'يُحسب عند الدفع' : formatPrice(cart.shipping, cart.currency, language)}</span></div>}
        {!!cart.shippingCountries?.length && <div className="rounded-xl bg-surface-soft px-3 py-2 text-[11px] leading-5 text-ink-muted">
          <p className="font-semibold text-ink">الدول التي نوصّل إليها: {cart.shippingCountries.map((code) => countryLabel(code, language)).join(' · ')}</p>
          {cart.shippingCountry && cart.shippingCountryAllowed
            ? <p className="mt-1">سعر التوصيل إلى {countryLabel(cart.shippingCountry, language)}: <span className="font-semibold text-brand-ink">{formatPrice(cart.shipping, cart.currency, language)}</span></p>
            : <p className="mt-1">اختر بلد التوصيل لاحتساب الشحن في الإجمالي.</p>}
        </div>}
        {cart.hasPrint && cart.shippingCountry && cart.shippingCountryAllowed === false && <p role="alert" className="rounded-xl bg-danger-soft p-3 text-xs font-semibold leading-5 text-danger">
          لا نوصّل الكتب المطبوعة إلى {countryLabel(cart.shippingCountry, language)}. اختر إحدى الدول المتاحة أعلاه أو احذف الكتب المطبوعة من السلة.
        </p>}{promoCode.trim() && <p className="text-xs text-brand-ink">يُطبّق رمز الخصم عند إنشاء الطلب ويُتحقق منه على الخادم.</p>}<div className="flex justify-between text-lg font-semibold text-brand-ink"><span>الإجمالي</span><span>{formatPrice(cart.total, cart.currency, language)}</span></div></div>
        {!cart.hasMysteryBox && <fieldset className="space-y-2 rounded-2xl border border-line p-4">
          <legend className="px-2 text-sm font-semibold text-brand-ink">طريقة الدفع</legend>
          <label className={`flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-sm font-semibold ${paymentMethod === 'card' ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line'}`}><input type="radio" name="book-payment-method" value="card" checked={paymentMethod === 'card'} onChange={() => setPaymentMethod('card')} />بطاقة عبر Stripe</label>
          {cart.paypalEnabled && <label className={`flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-sm font-semibold ${paymentMethod === 'paypal' ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line'}`}><input type="radio" name="book-payment-method" value="paypal" checked={paymentMethod === 'paypal'} onChange={() => setPaymentMethod('paypal')} />PayPal</label>}
          <p className="text-[11px] leading-5 text-ink-muted">{paymentMethod === 'paypal' ? 'تُتمّ الموافقة على PayPal ثم تعود إلى هذه الصفحة؛ يُتحقق من المبلغ ويُسجل الطلب على الخادم.' : 'دفع آمن عبر Stripe. لا نحتفظ ببيانات البطاقة.'}</p>
        </fieldset>}
        {!cart.hasMysteryBox && <label className="block text-sm font-semibold text-ink">رمز الخصم (اختياري)<input value={promoCode} onChange={(event) => setPromoCode(event.target.value.toUpperCase())} maxLength={64} dir="ltr" disabled={paymentMethod === 'paypal'} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5 text-left disabled:opacity-50" />{paymentMethod === 'paypal' && <span className="mt-1 block text-[11px] font-normal leading-5 text-ink-muted">رموز الخصم متاحة مع البطاقة فقط حاليًا.</span>}</label>}
        {!cartHasPrint && cartBoxNeedsShipping && <fieldset className="space-y-3"><legend className="text-sm font-semibold text-brand-ink">بلد توصيل الصندوق</legend>
          <input required placeholder="رمز الدولة (FR)" minLength={2} maxLength={2} value={shippingAddress.country} onChange={(event) => setShippingAddress({ ...shippingAddress, country: event.target.value.toUpperCase() })} className="w-full rounded-xl border border-line px-3 py-2.5 uppercase" />
          <p className="text-[11px] leading-5 text-ink-muted">يُحسب الشحن حسب هذا البلد، ويُجمع العنوان الكامل أثناء الدفع الآمن.</p>
        </fieldset>}
        {cartHasPrint && <fieldset className="space-y-3"><legend className="text-sm font-semibold text-brand-ink">عنوان التوصيل</legend>
          {savedAddressSource && <p className="rounded-xl bg-brand-soft px-3 py-2 text-[11px] font-semibold leading-5 text-brand-ink">
            {t(savedAddressSource === 'profile'
              ? 'عنوانك المحفوظ مستخدم في السلة — يمكنك تعديله قبل الدفع.'
              : 'استخدمنا العنوان المحفوظ من طلبك السابق — يمكنك تعديله قبل الدفع.', language)}
          </p>}
          <input required placeholder="الاسم الكامل" value={shippingAddress.name} onChange={(event) => setShippingAddress({ ...shippingAddress, name: event.target.value })} className="w-full rounded-xl border border-line px-3 py-2.5" /><input required placeholder="العنوان" value={shippingAddress.line1} onChange={(event) => setShippingAddress({ ...shippingAddress, line1: event.target.value })} className="w-full rounded-xl border border-line px-3 py-2.5" /><div className="grid grid-cols-2 gap-3"><input required placeholder="المدينة" value={shippingAddress.city} onChange={(event) => setShippingAddress({ ...shippingAddress, city: event.target.value })} className="rounded-xl border border-line px-3 py-2.5" /><input required placeholder="الرمز البريدي" value={shippingAddress.postalCode} onChange={(event) => setShippingAddress({ ...shippingAddress, postalCode: event.target.value })} className="rounded-xl border border-line px-3 py-2.5" />{cart.shippingCountries?.length
              ? <select required value={shippingAddress.country} onChange={(event) => { storePreferredShippingCountry(event.target.value); setShippingAddress({ ...shippingAddress, country: event.target.value }); }} className="rounded-xl border border-line px-3 py-2.5">
                <option value="">بلد التوصيل…</option>
                {cart.shippingCountries.map((code) => <option key={code} value={code}>{countryLabel(code, language)}</option>)}
              </select>
              : <input required placeholder="رمز الدولة (FR)" minLength={2} maxLength={2} value={shippingAddress.country} onChange={(event) => { const country = event.target.value.toUpperCase(); storePreferredShippingCountry(country); setShippingAddress({ ...shippingAddress, country }); }} className="rounded-xl border border-line px-3 py-2.5 uppercase" />}<input required placeholder="الهاتف" value={shippingAddress.phone} onChange={(event) => setShippingAddress({ ...shippingAddress, phone: event.target.value })} className="rounded-xl border border-line px-3 py-2.5" /></div></fieldset>}
        {cart.items.some((item) => item.format === 'ebook' || (item.format === 'mystery_box' && item.requiresDigitalConsent)) && <div><label className={`flex items-start gap-2 rounded-xl border p-3 text-xs leading-6 text-brand-ink ${consentError ? 'border-danger bg-danger-soft' : 'border-transparent bg-brand-soft'}`}><input type="checkbox" checked={digitalConsent} onChange={(event) => { setDigitalConsent(event.target.checked); if (event.target.checked) setConsentError(null); }} className="mt-1" />أوافق على البدء الفوري في تنزيل الكتب الإلكترونية، وأعلم أن حق التراجع عن المحتوى الرقمي يسقط بعد بدء التنزيل.</label>{consentError && <p role="alert" className="mt-2 text-sm font-semibold text-danger">{consentError}</p>}</div>}
        <div>
          <label className={`flex items-start gap-2 rounded-xl border p-3 text-xs leading-6 text-brand-ink ${termsError ? 'border-danger bg-danger-soft' : 'border-transparent bg-brand-soft'}`}>
            <input type="checkbox" checked={termsAccepted} onChange={(event) => { setTermsAccepted(event.target.checked); if (event.target.checked) setTermsError(null); }} className="mt-1" />
            <span>{t('أوافق على الشروط العامة للبيع (CGV) وأقرّ بأنني اطلعت على سياسة الإرجاع.', language)} <Link to="/cgv" className="font-semibold underline">{t('قراءة الشروط العامة', language)}</Link></span>
          </label>
          {termsError && <p role="alert" className="mt-2 text-sm font-semibold text-danger">{termsError}</p>}
        </div>
        <button type="submit" disabled={checkingOut || !cart.items.length} className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-brand px-5 py-3.5 font-semibold text-brand-on disabled:opacity-50"><CreditCard size={17} /> {checkingOut ? 'جارٍ تحويلك للدفع…' : paymentMethod === 'paypal' ? 'الدفع عبر PayPal' : 'إتمام الدفع الآمن'}</button>
        <p className="text-center text-xs leading-6 text-ink-muted"><ShieldCheck size={13} className="inline" /> {paymentMethod === 'paypal' ? 'يُحوَّل المبلغ ويُؤكَّد على الخادم بعد موافقة PayPal.' : 'دفع آمن عبر Stripe. لا نحتفظ ببيانات البطاقة.'}</p>
      </form>
    </div>}
  </Container></main></SiteLayout>;
}

