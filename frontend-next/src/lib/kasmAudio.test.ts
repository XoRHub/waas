import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CaptureRefused,
  DESKTOP_GESTURE,
  float32ToInt16,
  int16ToFloat32,
  resampleLinear,
  startMicrophone,
  startPlayback,
  wsUrl,
} from './kasmAudio';
import { PcmQueue } from './pcmWorklet.js';

vi.mock('@/lib/annexCookie', () => ({ refreshAgentCookie: () => Promise.resolve(0) }));

describe('wsUrl', () => {
  it("addresses the sidecar's audio routes under the session's agent route", () => {
    vi.stubGlobal('location', { protocol: 'https:', host: 'portal.test' });
    try {
      expect(wsUrl('s 1', 'audio')).toBe('wss://portal.test/p/agent/s%201/waas/audio');
      expect(wsUrl('s1', 'mic')).toBe('wss://portal.test/p/agent/s1/waas/mic');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('PCM conversion', () => {
  it('round-trips s16le through float and clamps out-of-range samples', () => {
    const pcm = new Int16Array([0, 1, -1, 32767, -32768, 12345]);
    const f = int16ToFloat32(pcm.buffer);
    expect(f[0]).toBe(0);
    expect(f[3]).toBeCloseTo(0.99997, 4);
    expect(f[4]).toBe(-1);
    expect(Array.from(float32ToInt16(f))).toEqual(Array.from(pcm));
    expect(Array.from(float32ToInt16(new Float32Array([2, -2])))).toEqual([32767, -32768]);
  });

  it('ignores a trailing odd byte', () => {
    expect(int16ToFloat32(new Uint8Array([0, 0, 1]).buffer)).toHaveLength(1);
  });
});

describe('resampleLinear', () => {
  it('returns the input untouched at equal rates', () => {
    const x = new Float32Array([1, 2]);
    expect(resampleLinear(x, 48000, 48000)).toBe(x);
  });

  it('scales the frame count by the rate ratio and interpolates per channel', () => {
    // 44.1 kHz mono → 48 kHz: 441 frames become 480.
    expect(resampleLinear(new Float32Array(441), 44100, 48000)).toHaveLength(480);
    // Stereo ramp halved in rate: frames interleave L/R and sit midway.
    const stereo = new Float32Array([0, 10, 1, 11, 2, 12, 3, 13]);
    const out = resampleLinear(stereo, 48000, 24000, 2);
    expect(Array.from(out)).toEqual([0, 10, 2, 12]);
    const up = resampleLinear(new Float32Array([0, 1]), 24000, 48000);
    expect(Array.from(up)).toEqual([0, 0.5, 1, 1]);
  });
});

describe('PcmQueue (jitter buffer)', () => {
  const pull = (q: PcmQueue, frames: number, channels = 2) => {
    const outs = Array.from({ length: channels }, () => new Float32Array(frames));
    const n = q.pull(outs, frames);
    return { n, outs };
  };

  it('de-interleaves across chunk boundaries and zero-fills an underrun', () => {
    const q = new PcmQueue(2, 1000);
    q.push(new Float32Array([1, -1, 2, -2]));
    q.push(new Float32Array([3, -3]));
    expect(q.frames).toBe(3);
    const { n, outs } = pull(q, 4);
    expect(n).toBe(3);
    expect(Array.from(outs[0])).toEqual([1, 2, 3, 0]);
    expect(Array.from(outs[1])).toEqual([-1, -2, -3, 0]);
    expect(q.frames).toBe(0);
  });

  it('drops the oldest chunks once too far behind the live edge', () => {
    const q = new PcmQueue(1, 4);
    q.push(new Float32Array([1, 2]));
    q.push(new Float32Array([3, 4]));
    q.push(new Float32Array([5, 6]));
    expect(q.frames).toBe(4);
    expect(Array.from(pull(q, 4, 1).outs[0])).toEqual([3, 4, 5, 6]);
  });

  it('never drops the only chunk, even when it exceeds the ceiling', () => {
    const q = new PcmQueue(1, 2);
    q.push(new Float32Array([1, 2, 3]));
    expect(q.frames).toBe(3);
  });
});

describe('link setup failures', () => {
  // An AudioContext whose worklet never loads, and a live capture track.
  const close = vi.fn(() => Promise.resolve());
  const stopTrack = vi.fn();
  const stub = (getUserMedia: () => Promise<unknown>) => {
    vi.stubGlobal(
      'AudioContext',
      class {
        sampleRate = 48000;
        audioWorklet = { addModule: () => Promise.reject(new DOMException('no', 'AbortError')) };
        close = close;
      },
    );
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    close.mockClear();
    stopTrack.mockClear();
  });

  it('releases the microphone and closes the context when the worklet fails', async () => {
    stub(() => Promise.resolve({ getTracks: () => [{ stop: stopTrack }] }));
    const err = await startMicrophone('w1', 's1', vi.fn()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect(err).not.toBeInstanceOf(CaptureRefused);
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('wraps a refused capture in CaptureRefused', async () => {
    stub(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    await expect(startMicrophone('w1', 's1', vi.fn())).rejects.toBeInstanceOf(CaptureRefused);
  });

  it('releases a microphone granted after the link was given up, opening no socket', async () => {
    stub(() => Promise.resolve({ getTracks: () => [{ stop: stopTrack }] }));
    const socket = vi.fn();
    vi.stubGlobal('WebSocket', socket);
    await expect(startMicrophone('w1', 's1', vi.fn(), AbortSignal.abort())).rejects.toBeDefined();
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(socket).not.toHaveBeenCalled();
  });

  it('closes the playback context when the worklet fails', async () => {
    stub(() => Promise.reject(new Error('unused')));
    await expect(startPlayback('w1', 's1', vi.fn())).rejects.toBeInstanceOf(DOMException);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('desktop gesture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([startPlayback, startMicrophone])(
    'resumes a suspended context until the link stops (%o)',
    async (start) => {
      const resume = vi.fn(() => Promise.resolve());
      vi.stubGlobal(
        'AudioContext',
        class {
          state = 'suspended';
          sampleRate = 48000;
          audioWorklet = { addModule: () => Promise.resolve() };
          resume = resume;
          close = () => Promise.resolve();
          createMediaStreamSource = () => ({ connect: () => undefined });
        },
      );
      vi.stubGlobal(
        'AudioWorkletNode',
        class {
          port = {};
          connect = () => undefined;
        },
      );
      vi.stubGlobal(
        'WebSocket',
        class {
          close = () => undefined;
        },
      );
      vi.stubGlobal('navigator', {
        mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [] }) },
      });
      vi.stubGlobal('location', { protocol: 'https:', host: 'portal.test' });
      vi.stubGlobal('window', new EventTarget());

      const link = await start('w1', 's1', vi.fn());
      window.dispatchEvent(new Event(DESKTOP_GESTURE));
      expect(resume).toHaveBeenCalledOnce();

      link.stop();
      window.dispatchEvent(new Event(DESKTOP_GESTURE));
      expect(resume).toHaveBeenCalledOnce();
    },
  );
});
