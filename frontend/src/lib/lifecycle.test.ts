import { describe, expect, it } from 'vitest';
import { effectivePhase, holdsCompute, isTransient } from './lifecycle';
import type { Workspace } from '@/types';

const ws = (phase: Workspace['phase'], paused: boolean): Workspace =>
  ({ phase, paused }) as Workspace;

describe('effectivePhase', () => {
  it('labels the gap between intent and status', () => {
    expect(effectivePhase(ws('Running', true))).toBe('Pausing');
    expect(effectivePhase(ws('Provisioning', true))).toBe('Pausing');
    expect(effectivePhase(ws('Paused', false))).toBe('Resuming');
  });

  it('keeps steady states steady', () => {
    expect(effectivePhase(ws('Running', false))).toBe('Running');
    expect(effectivePhase(ws('Paused', true))).toBe('Paused');
    // Cron-stopped with paused=false is the schedule holding it down,
    // NOT a pending resume.
    expect(effectivePhase(ws('Stopped', false))).toBe('Stopped');
    expect(effectivePhase(ws('Failed', true))).toBe('Failed');
    expect(effectivePhase(ws('Terminating', false))).toBe('Terminating');
  });
});

describe('a refused pause', () => {
  const pausing = (phase: Workspace['phase'], message: string) => ({ ...ws(phase, true), message });
  const refused = 'pause refused, the desktop is still running (configuration ab12): denied';

  it('is no transition: the desktop stays up', () => {
    expect(effectivePhase(pausing('Running', refused))).toBe('Running');
    expect(effectivePhase(pausing('Provisioning', refused))).toBe('Provisioning');
    expect(isTransient(pausing('Running', refused))).toBe(false);
  });

  it('is not any other refusal', () => {
    expect(effectivePhase(pausing('Running', 'reload refused, the desktop keeps running'))).toBe(
      'Pausing',
    );
  });
});

describe('holdsCompute', () => {
  it.each([
    ['Running', false, true],
    ['Stopped', false, true], // by its schedule
    ['Running', true, true], // still pausing
    ['Failed', true, true],
    ['Paused', true, false],
    ['Pending', true, false], // created paused
    ['Terminating', false, false],
  ] as const)('%s, paused %s: %s', (phase, paused, holds) => {
    expect(holdsCompute(ws(phase, paused))).toBe(holds);
  });
});

describe('isTransient', () => {
  it('covers converging states, not steady ones', () => {
    expect(isTransient(ws('Running', true))).toBe(true); // pausing
    expect(isTransient(ws('Paused', false))).toBe(true); // resuming
    expect(isTransient(ws('Provisioning', false))).toBe(true);
    expect(isTransient(ws('Terminating', false))).toBe(true);
    expect(isTransient(ws('Running', false))).toBe(false);
    expect(isTransient(ws('Stopped', false))).toBe(false);
  });
});
