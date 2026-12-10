import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import * as locales from '../locales';

// Keep the document in sync: lang drives CSS casing (Turkish i/İ) and screen
// readers, dir flips the layout for Hebrew and Arabic.
// Use the language actually displayed: an unsupported browser language such as
// fa-IR falls back to English and must not get an RTL layout.
i18n.on('languageChanged', () => {
  const language = i18n.resolvedLanguage || 'en';
  document.documentElement.lang = language;
  document.documentElement.dir = i18n.dir(language);
});

i18n
  .use(initReactI18next)
  .use(LanguageDetector)
  .init({
    resources: Object.fromEntries(
      Object.entries(locales).map(([code, translation]) => [
        code,
        { translation },
      ]),
    ),
    fallbackLng: 'en',
    debug: false,

    interpolation: {
      escapeValue: false, // not needed for react as it escapes by default
    },

    detection: {
      convertDetectedLanguage: detected => {
        const [language, ...subtags] = detected.toLowerCase().split(/[-_]/);
        // Traditional Chinese serves zh-TW, zh-HK, zh-MO and zh-Hant; other
        // Chinese variants fall back to English rather than the wrong script.
        if (language === 'zh') {
          const traditional =
            !subtags.includes('hans') &&
            subtags.some(subtag => ['hant', 'tw', 'hk', 'mo'].includes(subtag));
          return traditional ? 'zh-TW' : language;
        }
        // Preserve preferences saved before Belarusian used its standard code.
        if (language === 'by') return 'be';
        // Some clients still report Hebrew with its legacy code.
        if (language === 'iw') return 'he';
        // Browsers report Norwegian as Bokmål (nb) or Nynorsk (nn), not "no".
        return language === 'nb' || language === 'nn' ? 'no' : language;
      },
      order: ['localStorage', 'navigator'],
      caches: [], // Don't cache auto-detected language
    },
  });

export default i18n;
