import { describe, expect, it } from 'vitest';
import { formatSetting, parseSetting } from './selkiesEnv';

const ENC = ['h264enc', 'vp8enc', 'jpeg'];

describe('selkiesEnv', () => {
  it('reads and writes a bool with its lock', () => {
    expect(parseSetting('bool', 'true')).toEqual({ value: 'true', locked: false });
    expect(parseSetting('bool', 'false|locked')).toEqual({ value: 'false', locked: true });
    expect(formatSetting('bool', { value: 'true', locked: true })).toBe('true|locked');
    expect(formatSetting('bool', { value: 'false', locked: false })).toBe('false');
  });

  it('reads a range initial value, limits and lock, and keeps limits on edit', () => {
    expect(parseSetting('range', '60')).toEqual({
      value: '60',
      locked: false,
      min: undefined,
      max: undefined,
    });
    expect(parseSetting('range', '8-120')).toMatchObject({ value: '', min: '8', max: '120' });
    const both = parseSetting('range', '60,8-120')!;
    expect(both).toMatchObject({ value: '60', locked: false, min: '8', max: '120' });
    expect(formatSetting('range', { ...both, value: '30' })).toBe('30,8-120');
    expect(parseSetting('range', '60-60')).toMatchObject({ value: '60', locked: true });
    expect(formatSetting('range', { value: '60', locked: true })).toBe('60-60');
    expect(formatSetting('range', { value: '60', locked: false })).toBe('60');
  });

  it('locks an enum by writing one value, and keeps the choice list otherwise', () => {
    expect(parseSetting('enum', 'vp8enc', ENC)).toEqual({ value: 'vp8enc', locked: true });
    expect(parseSetting('enum', 'vp8enc,h264enc,jpeg', ENC)).toEqual({
      value: 'vp8enc',
      locked: false,
    });
    expect(formatSetting('enum', { value: 'vp8enc', locked: true }, ENC)).toBe('vp8enc');
    expect(formatSetting('enum', { value: 'vp8enc', locked: false }, ENC)).toBe(
      'vp8enc,h264enc,jpeg',
    );
  });

  it('never writes a range with an empty bound, and clearing a locked value removes it', () => {
    const locked = parseSetting('range', '30-30')!;
    expect(formatSetting('range', { ...locked, value: '' })).toBe('');
    expect(formatSetting('range', { value: '', locked: true })).toBe('');
    expect(formatSetting('range', { value: '', locked: false, min: '8', max: '120' })).toBe(
      '8-120',
    );
    expect(formatSetting('range', { value: '', locked: false, min: '8' })).toBe('');
  });

  it('round-trips lock and unlock of a range', () => {
    const open = parseSetting('range', '60,8-120')!;
    expect(formatSetting('range', open)).toBe('60,8-120'); // untouched until Lock
    expect(formatSetting('range', { ...open, locked: true })).toBe('60-60');
    const lockedBack = parseSetting('range', '60-60')!;
    expect(
      formatSetting('range', { ...lockedBack, locked: false, min: undefined, max: undefined }),
    ).toBe('60');
  });

  it('does not read a value that differs from a degenerate span', () => {
    expect(parseSetting('range', '30,60-60')).toBeNull();
    expect(parseSetting('range', '60,60-60')).toMatchObject({ value: '60', locked: true });
  });

  it('treats empty as the image default', () => {
    for (const kind of ['bool', 'enum', 'range', 'flag', 'text'] as const) {
      expect(parseSetting(kind, '')).toEqual({ value: '', locked: false });
      expect(formatSetting(kind, { value: '', locked: false })).toBe('');
    }
  });

  it('returns null for syntax it cannot read, so the raw text is kept', () => {
    expect(parseSetting('bool', '1')).toBeNull();
    expect(parseSetting('bool', 'true|sticky')).toBeNull();
    expect(parseSetting('enum', 'h264enc,vp8enc', ENC)).toBeNull();
    expect(parseSetting('enum', 'av1enc', ENC)).toBeNull();
    expect(parseSetting('range', '60,')).toBeNull();
    expect(parseSetting('range', 'fast')).toBeNull();
    expect(parseSetting('flag', 'yes')).toBeNull();
  });
});
