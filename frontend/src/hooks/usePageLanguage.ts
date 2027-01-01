import { useTranslation } from 'react-i18next';

/** The language displayed, fallback included: a browser in German reads the
 * page in English, and its dates with it. */
export function usePageLanguage(): string {
  const { i18n } = useTranslation();
  return i18n.resolvedLanguage ?? i18n.language;
}
