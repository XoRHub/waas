import { describe, expect, it } from 'vitest';
import {
  displayCpu,
  displayMemory,
  formatCpu,
  formatMemory,
  parseCpu,
  parseMemory,
  showSizing,
} from './quantity';

describe('cpu quantities', () => {
  it('parses millicores and whole cores', () => {
    expect(parseCpu('500m')).toBe(500);
    expect(parseCpu('2')).toBe(2000);
    expect(parseCpu(' 1.5 ')).toBe(1500);
    expect(parseCpu('1k')).toBe(1_000_000);
  });

  it('formats back to the tightest form', () => {
    expect(formatCpu(2000)).toBe('2');
    expect(formatCpu(1500)).toBe('1500m');
  });

  it('displays in cores', () => {
    expect(displayCpu(1500)).toBe('1.5');
  });
});

describe('memory quantities', () => {
  it('parses binary suffixes, decimal suffixes and bare bytes', () => {
    expect(parseMemory('512Mi')).toBe(512 * 1024 ** 2);
    expect(parseMemory('2Gi')).toBe(2 * 1024 ** 3);
    expect(parseMemory('1K')).toBe(1000);
    expect(parseMemory('500k')).toBe(500_000);
    expect(parseMemory('1073741824')).toBe(1024 ** 3);
    expect(parseMemory('1Pi')).toBe(1024 ** 5);
    expect(parseMemory('2P')).toBe(2 * 1000 ** 5);
  });

  it('rejects garbage and unknown units as NaN', () => {
    expect(parseMemory('lots')).toBeNaN();
    expect(parseMemory('5Zi')).toBeNaN();
  });

  it('formats into the tightest binary suffix', () => {
    expect(formatMemory(2 * 1024 ** 3)).toBe('2Gi');
    expect(formatMemory(1536 * 1024 ** 2)).toBe('1536Mi');
    expect(formatMemory(3 * 1024)).toBe('3Ki');
    expect(formatMemory(1024 + 512)).toBe('1536');
  });

  it('displays in Gi with one decimal', () => {
    expect(displayMemory(1.5 * 1024 ** 3)).toBe('1.5 Gi');
    expect(displayMemory(1024 ** 3)).toBe('1 Gi');
  });

  it('never rounds a non-zero quantity down to zero', () => {
    expect(showSizing({ cpu: '50m', memory: '32Mi' })).toBe('0.05 vCPU, 32 Mi');
    expect(displayMemory(3 * 1024)).toBe('3 Ki');
    expect(displayMemory(0)).toBe('0 Gi');
  });
});
