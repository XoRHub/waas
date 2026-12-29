// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import i18n from './index';

describe('document language', () => {
  it('follows the displayed language, fallback included', async () => {
    expect(document.documentElement.lang).toBe(i18n.resolvedLanguage);
    await i18n.changeLanguage('fr-FR');
    expect(document.documentElement.lang).toBe('fr');
    await i18n.changeLanguage('de');
    expect(document.documentElement.lang).toBe('en');
  });
});
