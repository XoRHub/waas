// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import Guacamole from 'guacamole-common-js';
import { sftpFiles } from './sftpFiles';

type GuacObject = InstanceType<typeof Guacamole.Object>;
type Ack = (status: { code: number; isError: () => boolean }) => void;

const INDEX = Guacamole.Object.STREAM_INDEX_MIMETYPE;
const ok = { code: 0, isError: () => false };

// A filesystem object answering each `get` with one JSON blob, the way
// guacd lists a folder, and recording what a `put` stream is sent.
function fakeFilesystem(listings: Record<string, Record<string, string>>) {
  const puts: { name: string; blobs: string[]; ended: boolean; ack: Ack }[] = [];
  const object = {
    requestInputStream: (
      name: string,
      body: (stream: InstanceType<typeof Guacamole.InputStream>, mimetype: string) => void,
    ) => {
      const stream = { onblob: null, onend: null, sendAck: vi.fn() } as unknown as InstanceType<
        typeof Guacamole.InputStream
      >;
      body(stream, INDEX);
      // guacd only sends the content once the body is acknowledged.
      setTimeout(() => {
        stream.onblob?.(btoa(JSON.stringify(listings[name])));
        stream.onend?.();
      }, 0);
    },
    createOutputStream: (_mimetype: string, name: string) => {
      const put = { name, blobs: [] as string[], ended: false, ack: (() => {}) as Ack };
      const stream = {
        onack: null as Ack | null,
        sendBlob: (data: string) => put.blobs.push(data),
        sendEnd: () => (put.ended = true),
      };
      put.ack = (status) => stream.onack?.(status);
      puts.push(put);
      return stream;
    },
  } as unknown as GuacObject;
  return { object, puts };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('sftpFiles', () => {
  it('lists a folder from its stream index, folders first', async () => {
    const { object } = fakeFilesystem({
      '/srv': { '/srv/b.txt': 'application/octet-stream', '/srv/data': INDEX, '/srv/a.txt': 'x' },
    });
    const files = sftpFiles(Promise.resolve(object));
    expect(await files.list('srv')).toEqual([
      { name: 'data', dir: true },
      { name: 'a.txt', dir: false },
      { name: 'b.txt', dir: false },
    ]);
  });

  it('uploads into the folder shown, one blob per acknowledgement', async () => {
    const { object, puts } = fakeFilesystem({});
    const done = sftpFiles(Promise.resolve(object)).upload([new File(['hello'], 'a.txt')], 'srv');
    await settle();
    expect(puts[0].name).toBe('/srv/a.txt');
    // Nothing is sent before guacd acknowledged the stream.
    expect(puts[0].blobs).toEqual([]);
    puts[0].ack(ok);
    await settle();
    expect(puts[0].blobs).toEqual([btoa('hello')]);
    puts[0].ack(ok);
    expect(await done).toEqual({ stored: 1, dir: 'srv' });
    expect(puts[0].ended).toBe(true);
  });

  it.each([
    [0x0303, 403],
    [0x030d, 413],
    [0x0200, 0],
  ])('ends a refused upload and reports status %i as %i', async (code, status) => {
    const { object, puts } = fakeFilesystem({});
    const done = sftpFiles(Promise.resolve(object)).upload([new File(['hello'], 'a.txt')], '');
    await settle();
    puts[0].ack({ code, isError: () => true });
    await expect(done).rejects.toBe(status);
    expect(puts[0].ended).toBe(true);
    expect(puts[0].blobs).toEqual([]);
  });
});
