// 独立于 i18n.js，后台 SW 只需校验语言设置，不必加载全部语言包
export const SUPPORTED_LANGUAGES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'es', 'fr', 'de'];

export const SUPPORTED_LOCALE_SET = new Set(SUPPORTED_LANGUAGES);

export function normalizeLanguageSetting(language) {
  if (language === 'auto' || SUPPORTED_LOCALE_SET.has(language)) {
    return language;
  }
  return 'auto';
}
