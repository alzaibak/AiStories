import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { translateText, type SiteLanguage } from '@/lib/localization';

export type ReturnPolicyReason = {
  code: string;
  label: string;
  isSellerFault: boolean;
  requiresDetails: boolean;
  requiresPhotos: boolean;
};

export type ReturnPolicy = {
  returnsEnabled: boolean;
  defaultReturnWindowDays: number;
  legalWithdrawalDays: number;
  applyLegalWithdrawalRules: boolean;
  deliveryDeductionMode: 'defined_fee' | 'fee_paid';
  returnShippingPayer: 'customer' | 'prepaid_label';
  shipBackDeadlineDays: number;
  refundDeadlineDays: number;
  defaultDeliveryEstimateDays: number;
  returnAddressText: string;
  policyText: Record<SiteLanguage, string>;
  conditionText: Record<SiteLanguage, string>;
  instructions: string;
  reasons: ReturnPolicyReason[];
};

export function useReturnPolicy(language: SiteLanguage) {
  const [policy, setPolicy] = useState<ReturnPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.get<ReturnPolicy>(`/returns/policy?lang=${language}`)
      .then((payload) => { if (active) setPolicy(payload); })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : translateText('تعذر تحميل سياسة الإرجاع.', language));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [language]);

  return { policy, loading, error };
}
