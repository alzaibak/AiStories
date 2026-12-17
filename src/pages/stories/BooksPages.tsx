// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, BookOpen, Check, ShoppingBag } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { ApiError, api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { deliverEbook, fetchEbookBlob, getOfflineEbook, hasOfflineEbook, saveEbookOffline } from '@/lib/offline/ebooks';
import { isNativeApp } from '@/lib/offline/runtime';
import { SiteLayout, Link, useLocalizedNavigate, BookFormat, BookSummary, bookFormats, bookLanguageLabel, useRemote, Container, BookCard, formatPrice, LoadingState, BookGridSkeleton, ErrorState, EmptyState, readPreferredShippingCountry, storePreferredShippingCountry, readGuestCart, writeGuestCart, countryLabel } from './StoryPlatform';
import { FavoriteButton } from '@/components/FavoriteButton';

export function BooksPage() {
  const { data: books, loading, error } = useRemote<BookSummary[]>('/books?limit=100');
  return (
    <SiteLayout><main><Container className="py-12 sm:py-16">
      <p className="text-sm font-semibold tracking-widest text-brand-ink">متجر الحكايات</p>
      <h1 className="mt-3 text-3xl font-semibold text-brand-ink sm:text-4xl">كتب تختارها العائلة معًا</h1>
      <p className="mt-3 max-w-2xl leading-8 text-ink-muted">إصدارات مطبوعة ورقمية مستوحاة من مكتبتنا القصصية، لتبقى الحكاية قريبة منكم.</p>
      <p className="mt-6 text-sm leading-6 text-brand-ink">اختر أي كتاب ثم تابع إلى صفحة التفاصيل لإتمام الدفع الآمن عند تفعيل إعدادات Stripe.</p>
      <div className="mt-10">{loading && <BookGridSkeleton count={3} />}{error && <ErrorState message={error} />}{!loading && !error && !books?.length && <EmptyState>لا توجد كتب منشورة حاليًا. ستُضاف الكتب الجديدة إلى المتجر قريبًا.</EmptyState>}{!!books?.length && <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{books.map((book) => <BookCard key={book.id} book={book} />)}</div>}</div>
    </Container></main></SiteLayout>
  );
}


export function BookDetailPage() {
  const { slug = '' } = useParams();
  const language = useSiteLanguage();
  const navigate = useLocalizedNavigate();
  const { user } = useStoryAuth();
  const { data: book, loading, error } = useRemote<BookSummary>(`/books/${encodeURIComponent(slug)}`);
  const [quantity, setQuantity] = useState(1);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartNotice, setCartNotice] = useState<string | null>(null);
  const [canDownload, setCanDownload] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  // PDF version the reader is buying: the site language when it exists, else the first available.
  const [languageChoice, setLanguageChoice] = useState<string>('');
  const [entitlementLanguage, setEntitlementLanguage] = useState<string | null>(null);
  const offeredFormats = bookFormats(book);
  const hasPrint = offeredFormats.includes('print');
  const hasDigital = offeredFormats.includes('ebook');
  const [purchaseFormat, setPurchaseFormat] = useState<BookFormat>('print');
  const purchaseFormatRef = useRef<BookFormat>('print');
  const bookLanguages = hasDigital ? (book?.languages || []) : [];
  const bookLanguagesKey = bookLanguages.join(',');
  const selectedPrice = book
    ? (purchaseFormat === 'ebook'
      ? (book.prices?.digital ?? (book.digitalPrice ?? book.price))
      : (book.prices?.print ?? book.price))
    : null;
  const printSoldOut = hasPrint && book?.stockQuantity !== null && book?.stockQuantity !== undefined && Number(book.stockQuantity) <= 0;
  const unavailable = Boolean(book) && offeredFormats.length === 0;
  // Delivery options shown before the cart, so the reader knows the fee up front.
  const shippingCountries = hasPrint
    ? [...new Set((book?.shippingCountries || []).filter((code): code is string => typeof code === 'string' && code.length === 2))]
    : [];
  const shippingFees = book?.shippingFees || {};
  const shippingFreeOver = book?.shippingFreeOver === null || book?.shippingFreeOver === undefined || book?.shippingFreeOver === ''
    ? null
    : Number(book.shippingFreeOver);
  const shippingCountriesKey = shippingCountries.join(',');
  const [deliveryCountry, setDeliveryCountry] = useState('');

  // Default the delivery country to the one saved in the reader's profile (or
  // the last one picked on a book page), and let the reader change it here.
  useEffect(() => {
    if (!shippingCountries.length) { setDeliveryCountry(''); return; }
    const preferred = readPreferredShippingCountry();
    if (preferred && shippingCountries.includes(preferred)) { setDeliveryCountry(preferred); return; }
    if (!user || user.role !== 'READER') { setDeliveryCountry(shippingCountries[0]); return; }
    let active = true;
    api.get<{ address: Record<string, unknown> | null }>('/me/shipping-address')
      .then(({ address }) => {
        if (!active) return;
        const country = String(address?.country || address?.countryCode || '').trim().toUpperCase();
        setDeliveryCountry(shippingCountries.includes(country) ? country : shippingCountries[0]);
      })
      .catch(() => { if (active) setDeliveryCountry(shippingCountries[0]); });
    return () => { active = false; };
    // The country list itself is the dependency; it is stable per book.
  }, [shippingCountriesKey, user]);

  function chooseDeliveryCountry(country: string) {
    setDeliveryCountry(country);
    storePreferredShippingCountry(country);
  }

  // Default to the format that is actually offered (and keep the reader's pick).
  useEffect(() => {
    if (!book) return;
    const available = bookFormats(book);
    const next = available.includes(purchaseFormatRef.current) ? purchaseFormatRef.current : (available[0] || 'print');
    purchaseFormatRef.current = next;
    setPurchaseFormat(next);
  }, [book]);

  function chooseFormat(format: BookFormat) {
    purchaseFormatRef.current = format;
    setPurchaseFormat(format);
  }

  useEffect(() => {
    if (!bookLanguagesKey) { setLanguageChoice(''); return; }
    const available = bookLanguagesKey.split(',');
    setLanguageChoice((current) => (current && available.includes(current)
      ? current
      : (available.includes(language) ? language : available[0])));
  }, [bookLanguagesKey, language]);

  // A purchased PDF already saved on this phone stays readable offline.
  useEffect(() => {
    if (!book?.slug) { setOfflineReady(false); return; }
    let active = true;
    void hasOfflineEbook(book.slug, user?.id ?? null).then((saved) => { if (active) setOfflineReady(saved); });
    return () => { active = false; };
  }, [book?.slug, user?.id]);

  useEffect(() => {
    if (!book || !hasDigital || !user) {
      setCanDownload(false);
      setCheckingAccess(false);
      return;
    }
    let active = true;
    setCanDownload(false);
    setCheckingAccess(true);
    setDownloadError(null);
    api.get<{ canDownload: boolean; downloaded?: boolean; language?: string | null }>(`/books/${encodeURIComponent(book.slug)}/access`)
      .then(({ canDownload: access, downloaded: alreadyDownloaded, language: ownedLanguage }) => {
        if (!active) return;
        setCanDownload(access);
        setDownloaded(!access && Boolean(alreadyDownloaded));
        setEntitlementLanguage(ownedLanguage || null);
      })
      .catch((caught: unknown) => {
        if (active) setDownloadError(caught instanceof Error ? caught.message : 'تعذر التحقق من صلاحية التنزيل.');
      })
      .finally(() => { if (active) setCheckingAccess(false); });
    return () => { active = false; };
  }, [book, user, hasDigital]);

  async function openOfflineCopy() {
    if (!book) return;
    const saved = await getOfflineEbook(book.slug, user?.id ?? null, entitlementLanguage || undefined);
    if (!saved) { setOfflineReady(false); return; }
    await deliverEbook(saved.blob, `${book.slug}.pdf`, book.title);
  }

  async function downloadEbook() {
    if (!book) return;
    setDownloadBusy(true);
    setDownloadError(null);
    try {
      // Already saved on this device: open it without spending the quota again.
      const saved = await getOfflineEbook(book.slug, user?.id ?? null, entitlementLanguage || undefined);
      if (saved) {
        await deliverEbook(saved.blob, `${book.slug}.pdf`, book.title);
        setOfflineReady(true);
        setDownloaded(true);
        return;
      }
      const result = await api.get<{ url: string; requiresAuth?: boolean }>(`/books/${encodeURIComponent(book.slug)}/download`);
      let file: Blob;
      try {
        file = await fetchEbookBlob(result.url);
      } catch (error) {
        // A signed external URL can refuse a cross-origin fetch: open it in the
        // system browser rather than failing the download.
        if (/^https?:/i.test(result.url)) { window.location.assign(result.url); return; }
        throw error;
      }
      const stored = await saveEbookOffline(book.slug, file, {
        title: book.title,
        ownerId: user?.id ?? null,
        language: entitlementLanguage || null
      });
      setOfflineReady(stored);
      await deliverEbook(file, `${book.slug}.pdf`, book.title);
      // The purchase is spent: the button disappears everywhere right away.
      setCanDownload(false);
      setDownloaded(true);
    } catch (caught) {
      setDownloadError(caught instanceof Error ? caught.message : 'تعذر تنزيل الكتاب الإلكتروني.');
    } finally {
      setDownloadBusy(false);
    }
  }

  async function addToCart() {
    if (!book || unavailable) return;
    // Store rule: a native app must not sell digital content through Stripe.
    if (isNativeApp()) {
      setCheckoutError('الشراء غير متاح داخل التطبيق.');
      return;
    }
    if (!user) {
      const lines = readGuestCart();
      const lineLanguage = purchaseFormat === 'ebook' ? (languageChoice || bookLanguages[0]) : undefined;
      const sameLine = lines.find((line) => line.bookId === book.id
        && (line.format || 'print') === purchaseFormat
        && (purchaseFormat === 'ebook' ? (line.language || bookLanguages[0]) === lineLanguage : true));
      if (sameLine) {
        if (purchaseFormat === 'ebook') {
          setCheckoutError('هذه النسخة موجودة بالفعل في سلتك.');
          return;
        }
        sameLine.quantity = Math.min(20, sameLine.quantity + quantity);
        writeGuestCart(lines);
        setCheckoutError(null);
        setCartNotice('أُضيف الكتاب إلى سلتك. ستُدمج السلة بعد تسجيل الدخول.');
        return;
      }
      // A single line of this book switches format (historical behaviour); another
      // PDF language becomes a second line so both versions can be bought together.
      const singleLine = lines.length === 1 && lines[0].bookId === book.id ? lines[0] : null;
      if (singleLine && (singleLine.format || 'print') !== purchaseFormat) {
        singleLine.format = purchaseFormat;
        singleLine.quantity = purchaseFormat === 'ebook' ? 1 : quantity;
        if (purchaseFormat === 'ebook' && lineLanguage) singleLine.language = lineLanguage;
        else delete singleLine.language;
        writeGuestCart(lines);
        setCheckoutError(null);
        setCartNotice(t('حُدّثت نسخة الكتاب في سلتك.', language));
        return;
      }
      lines.push({
        bookId: book.id,
        quantity: purchaseFormat === 'ebook' ? 1 : quantity,
        format: purchaseFormat,
        ...(purchaseFormat === 'ebook' && lineLanguage ? { language: lineLanguage } : {})
      });
      writeGuestCart(lines);
      setCheckoutError(null);
      setCartNotice('أُضيف الكتاب إلى سلتك. ستُدمج السلة بعد تسجيل الدخول.');
      return;
    }
    if (user.role !== 'READER') { navigate('/login'); return; }
    setCartBusy(true);
    setCheckoutError(null);
    setCartNotice(null);
    try {
      await api.post('/cart/items', {
        bookId: book.id,
        format: purchaseFormat,
        quantity: purchaseFormat === 'print' ? quantity : 1,
        ...(purchaseFormat === 'ebook' && languageChoice ? { language: languageChoice } : {})
      });
      setCartNotice(t('تمت إضافة الكتاب إلى السلة.', language));
      window.dispatchEvent(new Event('cart:changed'));
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'ALREADY_IN_CART') {
        setCheckoutError('هذه النسخة موجودة بالفعل في سلتك. اختر لغة أخرى لإضافتها بشكل منفصل.');
      } else {
        setCheckoutError(caught instanceof Error ? caught.message : 'تعذر إضافة الكتاب إلى السلة.');
      }
    } finally {
      setCartBusy(false);
    }
  }

  return <SiteLayout><main><Container className="py-10 sm:py-16">
    {loading && <LoadingState />}{error && <ErrorState message={error} />}
    {book && <div className="grid gap-9 md:grid-cols-[0.8fr_1.2fr]">
      <div className="overflow-hidden rounded-3xl border border-line bg-surface-soft">
        {book.cover ? <img src={book.cover} alt="" className="aspect-[0.9] h-full w-full object-cover" /> : <div className="grid aspect-[0.9] place-items-center bg-gradient-to-br from-gold-soft via-surface-soft to-brand"><BookOpen size={54} strokeWidth={1.2} className="text-brand-ink/70" /></div>}
      </div>
      <div className="self-center">
        <p className="text-sm font-semibold text-brand-ink">من متجر الحكايات</p>
        <h1 className="mt-3 text-3xl font-semibold leading-relaxed text-brand-ink">{book.title}</h1>
        <div className="mt-3"><FavoriteButton targetType="book" targetId={book.id} language={language} /></div>
        {book.description && <div className="mt-5">
          <p className="text-sm font-semibold text-brand-ink">عن الكتاب</p>
          <p className="mt-2 whitespace-pre-line leading-8 text-ink-muted">{book.description}</p>
        </div>}
        <p className="mt-5 text-xl font-semibold text-brand-ink">{formatPrice(selectedPrice ?? book.price, book.currency, language)}</p>
        {hasPrint && (() => {
          const selectedFee = Number(shippingFees[deliveryCountry]);
          const hasFee = Number.isFinite(selectedFee) && selectedFee >= 0;
          const printSubtotal = Number(selectedPrice ?? book.price) * quantity;
          const freeDelivery = hasFee && shippingFreeOver !== null && Number.isFinite(shippingFreeOver) && printSubtotal >= shippingFreeOver;
          const payableFee = hasFee ? (freeDelivery ? 0 : selectedFee) : 0;
          return <div className="mt-5 rounded-2xl border border-line bg-surface-soft p-4">
            <p className="text-sm font-semibold text-brand-ink">الشحن والتوصيل</p>
            {shippingCountries.length > 0 ? <>
              <label className="mt-2 block text-xs font-semibold text-ink-muted">بلد التوصيل
                <select
                  value={deliveryCountry}
                  onChange={(event) => chooseDeliveryCountry(event.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm font-normal text-ink"
                >
                  {shippingCountries.map((code) => <option key={code} value={code}>{countryLabel(code, language)}</option>)}
                </select>
              </label>
              <p className="mt-2 text-xs leading-6 text-ink-muted">
                {hasFee ? <>سعر التوصيل إلى {countryLabel(deliveryCountry, language)}: <span className="font-semibold text-brand-ink">{formatPrice(freeDelivery ? 0 : selectedFee, book.currency, language)}</span>{freeDelivery ? ' (مجاني)' : ''}.</> : 'سعر التوصيل إلى هذا البلد غير متاح بعد.'}
              </p>
              {hasFee && <p className="text-xs leading-6 text-ink-muted">إجمالي النسخة المطبوعة مع الشحن: <span className="font-semibold text-brand-ink">{formatPrice(printSubtotal + payableFee, book.currency, language)}</span>.</p>}
              {shippingFreeOver !== null && Number.isFinite(shippingFreeOver) && shippingFreeOver > 0 && <p className="mt-2 text-xs font-semibold text-brand-ink">توصيل مجاني ابتداءً من {formatPrice(shippingFreeOver, book.currency, language)}.</p>}
            </> : <p className="mt-1 text-xs leading-6 text-ink-muted">تُحسب رسوم الشحن حسب بلد التوصيل في السلة قبل الدفع.</p>}
          </div>;
        })()}
        {hasPrint && hasDigital && (
          <div className="mt-4 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t('صيغة الكتاب', language)}>
            <button
              type="button"
              role="radio"
              aria-checked={purchaseFormat === 'print'}
              onClick={() => chooseFormat('print')}
              className={`rounded-2xl border p-4 text-start transition ${purchaseFormat === 'print' ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:border-line-strong'}`}
            >
              <span className="block text-sm font-semibold text-brand-ink">{t('نسخة مطبوعة', language)}</span>
              <span className="mt-1 block text-sm text-ink-muted">{formatPrice(book.prices?.print ?? book.price, book.currency, language)}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={purchaseFormat === 'ebook'}
              onClick={() => chooseFormat('ebook')}
              className={`rounded-2xl border p-4 text-start transition ${purchaseFormat === 'ebook' ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:border-line-strong'}`}
            >
              <span className="block text-sm font-semibold text-brand-ink">{t('كتاب إلكتروني (PDF)', language)}</span>
              <span className="mt-1 block text-sm text-ink-muted">{formatPrice(book.prices?.digital ?? book.digitalPrice ?? book.price, book.currency, language)}</span>
            </button>
          </div>
        )}
        {hasDigital && purchaseFormat === 'ebook' && <p className="mt-2 text-sm leading-6 text-ink-muted">{t('يُشترى هذا الكتاب الإلكتروني بشكل منفصل، ولا يشمله الاشتراك.', language)}</p>}
        {hasDigital && purchaseFormat === 'ebook' && bookLanguages.length === 1 && <div className="mt-4 rounded-2xl border border-line bg-surface p-4">
          <p className="text-sm font-semibold text-brand-ink">{t('نسخة PDF:', language)} {bookLanguageLabel(bookLanguages[0])}</p>
        </div>}
        {hasDigital && purchaseFormat === 'ebook' && bookLanguages.length > 1 && <div className="mt-4 rounded-2xl border border-line bg-surface p-4">
          <label className="block text-sm font-semibold text-brand-ink">{t('اختر لغة الكتاب الإلكتروني (PDF)', language)}
            <select value={languageChoice || bookLanguages[0]} onChange={(event) => setLanguageChoice(event.target.value)} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5">{bookLanguages.map((code) => <option key={code} value={code}>{bookLanguageLabel(code)}</option>)}</select>
          </label>
          <p className="mt-2 text-xs leading-6 text-ink-muted">{t('يتوفر هذا الكتاب بالنسخ التالية فقط. تُنزّل النسخة التي تختارها.', language)}</p>
        </div>}
        {purchaseFormat === 'print' && book.stockQuantity !== null && book.stockQuantity !== undefined && <p className="mt-2 text-sm text-ink-muted">المتوفر: {book.stockQuantity}</p>}
        {!user && <p className="mt-5 text-sm text-ink-muted">أكمل الطلب بعد <Link to="/login" className="font-semibold text-brand-ink underline">تسجيل الدخول</Link>.</p>}
        {checkoutError && <div className="mt-5"><ErrorState message={checkoutError} /></div>}
        {cartNotice && <p role="status" className="mt-5 rounded-xl bg-brand-soft p-3 text-sm font-semibold text-brand-ink">{cartNotice} <Link to="/cart" className="underline">عرض السلة</Link></p>}
        {downloadError && <div className="mt-5"><ErrorState message={downloadError} /></div>}
        {hasDigital && offlineReady && !downloaded && !canDownload && <div className="mt-6 rounded-2xl border border-line bg-brand-soft p-5">
          <p className="flex items-center justify-center gap-2 text-center text-sm font-semibold text-brand-ink"><Check size={16} aria-hidden="true" /> {t('متاح للقراءة دون اتصال', language)}</p>
          <button type="button" onClick={() => void openOfflineCopy()} className="mx-auto mt-3 flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm font-semibold text-brand-ink">{t('فتح النسخة المحفوظة', language)}</button>
        </div>}
        {hasDigital && canDownload ? <div className="mt-6 space-y-2">
          <button type="button" onClick={downloadEbook} disabled={downloadBusy || checkingAccess} className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-brand px-5 py-3 font-semibold text-brand-on disabled:opacity-50"><BookOpen size={17} /> {t(downloadBusy ? 'جارٍ تجهيز التنزيل…' : 'تنزيل الكتاب الإلكتروني', language)}</button>
          {offlineReady && <p className="flex items-center justify-center gap-1 text-xs font-semibold text-brand-ink"><Check size={14} aria-hidden="true" /> {t('متاح للقراءة دون اتصال', language)}</p>}
          {entitlementLanguage && <p className="text-center text-xs font-semibold text-ink-muted">{t('نسخة PDF:', language)} {bookLanguageLabel(entitlementLanguage)}</p>}
        </div> :
        <>
        {hasDigital && downloaded && <div className="mt-6 rounded-2xl border border-line bg-surface p-5">
          <p className="flex items-center justify-center gap-2 text-center text-sm font-semibold text-brand-ink"><Check size={16} aria-hidden="true" /> {t('لقد نزّلت هذا الكتاب بالفعل. لا يُسمح بتنزيله مرة أخرى.', language)}</p>
          <p className="mt-2 text-center text-xs leading-6 text-ink-muted">{t('يمكنك شراء الكتاب مرة أخرى لتحصل على تنزيل جديد، باللغة التي تختارها.', language)}</p>
          {offlineReady && <button type="button" onClick={() => void openOfflineCopy()} className="mx-auto mt-3 flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-semibold text-brand-ink"><Check size={15} aria-hidden="true" /> {t('فتح النسخة المحفوظة', language)}</button>}
        </div>}
        <div className="mt-6 space-y-4 rounded-2xl border border-line bg-surface p-5">
          {purchaseFormat === 'print' && book.stockQuantity !== null && book.stockQuantity !== undefined && book.stockQuantity > 0 && <label className="block text-sm font-semibold text-ink">الكمية<select value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5">{Array.from({ length: Math.min(book.stockQuantity, 10) }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{count}</option>)}</select></label>}
          <button type="button" onClick={() => void addToCart()} disabled={cartBusy || unavailable || (purchaseFormat === 'print' && printSoldOut)} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-brand px-5 py-3 font-semibold text-brand-on transition hover:bg-brand disabled:cursor-not-allowed disabled:border disabled:border-line disabled:bg-surface-soft disabled:text-ink-muted">
            <ShoppingBag size={17} /> {cartBusy ? 'جارٍ الإضافة…' : unavailable || (purchaseFormat === 'print' && printSoldOut) ? 'غير متوفر حاليًا' : downloaded && purchaseFormat === 'ebook' ? t('اشترِ مرة أخرى', language) : 'أضف إلى السلة'}
          </button>
          <p className="text-center text-xs leading-6 text-ink-muted">الشحن والعنوان (المحفوظ من حسابك) والدفع الآمن عبر Stripe تُكمَل في السلة.</p>
        </div>
        </>
        }
        <Link to="/books" className="mt-6 inline-flex items-center gap-2 font-semibold text-brand-ink"><ArrowLeft size={17} /> العودة إلى المتجر</Link>
      </div>
    </div>}
  </Container></main></SiteLayout>;
}

