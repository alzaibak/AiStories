import type { PlatformUser, ReaderSubscription } from '@/lib/api';
import type { SiteLanguage } from '@/lib/localization';

/**
 * The subscription that currently opens the paid content.
 *
 * The API already computes `accessActive`; the expiry check here only protects
 * against a stale copy kept on the device after the plan ended.
 */
export function activeSubscription(user: PlatformUser | null | undefined): ReaderSubscription | null {
  const now = Date.now();
  const subscriptions = user?.subscriptions || [];
  return subscriptions.find((subscription) => {
    if (!subscription.accessActive) return false;
    if (!subscription.expiresAt) return true;
    return new Date(subscription.expiresAt).getTime() > now;
  }) || null;
}

export function subscriptionEndLabel(subscription: ReaderSubscription | null, language: SiteLanguage): string {
  if (!subscription?.expiresAt) return '';
  const date = new Date(subscription.expiresAt);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'long' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
