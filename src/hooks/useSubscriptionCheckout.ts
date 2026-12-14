import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { translateText, type SiteLanguage } from '@/lib/localization';
import { isNativeApp } from '@/lib/offline/runtime';

type Options = {
  language: SiteLanguage;
  /** Only readers may pay for a plan; everyone else is sent to sign in. */
  isReader: boolean;
  onRequireLogin: () => void;
  /** Discount code offered by the surface, when it has one. */
  promoCode?: string;
};

/**
 * One entry point for starting a subscription payment (profile, pricing page
 * and the in-page plans dialog). It owns the pending plan, the 409 copy and the
 * redirect to Stripe, so the three surfaces cannot drift apart.
 */
export function useSubscriptionCheckout({ language, isReader, onRequireLogin, promoCode = '' }: Options) {
  const [checkoutPlanId, setCheckoutPlanId] = useState<number | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  async function startCheckout(planId: number) {
    if (!isReader) {
      onRequireLogin();
      return;
    }
    /*
     * Apple (3.1.1) and Google (Play Payments) require their own billing for a
     * digital subscription sold inside the app. Opening the Stripe page in the
     * WebView would both break the flow and fail review, so the native shell
     * never starts a checkout. The reader can still sign in and use a plan
     * bought outside the app.
     */
    if (isNativeApp()) {
      setCheckoutError(translateText('الاشتراك غير متاح داخل التطبيق. يمكنك إدارة اشتراكك من حسابك.', language));
      return;
    }
    setCheckoutPlanId(planId);
    setCheckoutError(null);
    try {
      const code = promoCode.trim();
      const response = await api.post<{ checkoutUrl: string }>('/payments/subscriptions/checkout', {
        planId,
        language,
        ...(code ? { promoCode: code } : {})
      });
      window.location.assign(response.checkoutUrl);
    } catch (caught) {
      setCheckoutError(caught instanceof ApiError && caught.status === 409
        ? translateText('لديك اشتراك نشط بالفعل. يمكنك إدارته من حسابك.', language)
        : caught instanceof Error ? caught.message : translateText('تعذر بدء الاشتراك.', language));
      setCheckoutPlanId(null);
    }
  }

  return { checkoutPlanId, checkoutError, setCheckoutError, startCheckout };
}
