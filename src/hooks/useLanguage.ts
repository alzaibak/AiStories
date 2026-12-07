import { useParams } from 'react-router-dom';
import { isSiteLanguage, type SiteLanguage } from '@/lib/localization';

/** Active locale from the `:locale` route param, falling back to Arabic. */
export function useSiteLanguage(): SiteLanguage {
  const { locale } = useParams();
  return isSiteLanguage(locale) ? locale : 'ar';
}

/** The admin build mounts the same `:locale` routes as the public site. */
export const useAdminLanguage = useSiteLanguage;
