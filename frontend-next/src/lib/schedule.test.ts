import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { describeSchedule } from './schedule';

const say = (uptime?: string[], downtime?: string[], language = 'en') =>
  describeSchedule(
    { timezone: 'Europe/Paris', uptime, downtime },
    i18n.getFixedT(language),
    language,
  );

describe('describeSchedule', () => {
  it('names a start and a stop on the same days', () => {
    expect(say(['0 8 * * 1-5'], ['30 20 * * 1-5'], 'fr')).toBe('08:00 à 20:30, lun.-ven.');
    expect(say(['0 8 * * *'], ['0 20 * * *'], 'fr')).toBe('08:00 à 20:00, chaque jour');
  });

  it('names one side alone, a weekend included', () => {
    expect(say(undefined, ['0 20 * * *'], 'fr')).toBe('Arrêt 20:00, chaque jour');
    expect(say(['0 9 * * 6,0'], undefined, 'fr')).toBe('Démarrage 09:00, sam., dim.');
  });

  it('calls manual what has no cron, and custom what a few words cannot hold', () => {
    expect(describeSchedule(undefined, i18n.getFixedT('en'), 'en')).toBe('Manual');
    expect(say([], [])).toBe('Manual');
    expect(say(['*/5 * * * *'])).toBe('Custom');
    expect(say(['0 8 1 * *'])).toBe('Custom');
    expect(say(['0 8 * * 1-5'], ['0 20 * * *'])).toBe('Custom');
    expect(say(['0 8 * * *', '0 14 * * *'])).toBe('Custom');
    expect(say(['nope'])).toBe('Custom');
  });
});
