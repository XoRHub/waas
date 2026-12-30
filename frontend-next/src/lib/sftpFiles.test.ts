// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import Guacamole from 'guacamole-common-js';
import { sftpFiles, type SftpFiles } from './sftpFiles';

type GuacObject = InstanceType<typeof Guacamole.Object>;
type InputStream = InstanceType<typeof Guacamole.InputStream>;
type Status = { code: number; isError: () => boolean; message?: string };
type Stream = { onack: ((status: Status) => void) | null };

const INDEX = Guacamole.Object.STREAM_INDEX_MIMETYPE;
const ok = { code: 0, isError: () => false };

// A filesystem object answering each `get` with one JSON blob, the way
// guacd lists a folder (a path without a listing gets no answer, like a
// `get` guacd refuses), and recording what a `put` stream is sent. Like
// the library it gives every stream the one free index, forgets a stream
// at its `end`, and hands an ack to the stream then on the index.
function fakeFilesystem(listings: Record<string, Record<string, string>>) {
  const puts: { name: string; blobs: string[]; ended: boolean }[] = [];
  let current: Stream | null = null;
  const object = {
    requestInputStream: (name: string) => {
      if (!listings[name]) return;
      const stream = { onblob: null, onend: null, sendAck: vi.fn() } as unknown as InputStream;
      object.onbody(stream, INDEX, name);
      // guacd only sends the content once the body is acknowledged.
      setTimeout(() => {
        stream.onblob?.(btoa(JSON.stringify(listings[name])));
        stream.onend?.();
      }, 0);
    },
    createOutputStream: (_mimetype: string, name: string) => {
      const put = { name, blobs: [] as string[], ended: false };
      const stream = {
        index: 0,
        onack: null,
        sendBlob: (data: string) => put.blobs.push(data),
        sendEnd: () => {
          put.ended = true;
          current = null;
        },
      };
      current = stream;
      puts.push(put);
      return stream;
    },
  } as unknown as GuacObject;
  const files: SftpFiles = sftpFiles(Promise.resolve(object));
  // The viewer's tap, then the library's own dispatch.
  const ack = (status: Status = ok) => {
    files.ack(0, status.code);
    current?.onack?.(status);
  };
  return { files, object, puts, ack };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.useRealTimers());

describe('sftpFiles', () => {
  it('lists a folder from its stream index, folders first', async () => {
    const { files } = fakeFilesystem({
      '/srv': { '/srv/b.txt': 'application/octet-stream', '/srv/data': INDEX, '/srv/a.txt': 'x' },
    });
    expect(await files.list('srv')).toEqual([
      { name: 'data', dir: true },
      { name: 'a.txt', dir: false },
      { name: 'b.txt', dir: false },
    ]);
  });

  it('gives a body to the latest request for its path, not to one that timed out', async () => {
    vi.useFakeTimers();
    const listings: Record<string, Record<string, string>> = {};
    const { files, object } = fakeFilesystem(listings);
    const unanswered = files.list('srv');
    const failed = expect(unanswered).rejects.toBe(0);
    await vi.advanceTimersByTimeAsync(15_000);
    await failed;

    listings['/srv'] = { '/srv/a.txt': 'x' };
    const listed = files.list('srv');
    await vi.advanceTimersByTimeAsync(0);
    expect(await listed).toEqual([{ name: 'a.txt', dir: false }]);

    // A body nobody asked for (any more) is refused, not left open.
    const sendAck = vi.fn();
    object.onbody({ sendAck } as unknown as InputStream, INDEX, '/srv');
    expect(sendAck).toHaveBeenCalledWith('Unwanted', 0x0300);
  });

  it('uploads into the folder shown, one blob per acknowledgement', async () => {
    const { files, puts, ack } = fakeFilesystem({});
    const done = files.upload([new File(['hello'], 'a.txt')], 'srv');
    await settle();
    expect(puts[0].name).toBe('/srv/a.txt');
    // Nothing is sent before guacd acknowledged the stream.
    expect(puts[0].blobs).toEqual([]);
    ack();
    await settle();
    expect(puts[0].blobs).toEqual([btoa('hello')]);
    ack();
    expect(puts[0].ended).toBe(true);
    // guacd acknowledges the end too.
    ack();
    expect(await done).toEqual({ stored: 1, dir: 'srv' });
  });

  // The ack of a file's `end` arrives once its index is free again: taken
  // by the next file's stream, it would pass for that stream's opening.
  it('waits for the ack of a file`s end before the next file takes its index', async () => {
    const { files, puts, ack } = fakeFilesystem({});
    const done = files.upload([new File(['one'], 'a.txt'), new File(['two'], 'b.txt')], '');
    await settle();
    ack(); // a.txt opened
    await settle();
    ack(); // its blob
    await settle();
    expect(puts[0].ended).toBe(true);
    expect(puts).toHaveLength(1);
    ack(); // its end
    await settle();
    expect(puts[1].name).toBe('/b.txt');
    expect(puts[1].blobs).toEqual([]);
    // The second file's opening is refused: reported, not taken for a success.
    ack({ code: 0x0303, isError: () => true, message: 'upload disabled by policy' });
    await expect(done).rejects.toBe(403);
    expect(puts[1].blobs).toEqual([]);
  });

  it('reports a file guacd could not close', async () => {
    const { files, ack } = fakeFilesystem({});
    const done = files.upload([new File([], 'empty')], '');
    await settle();
    ack();
    ack({ code: 0x0200, isError: () => true });
    await expect(done).rejects.toBe(0);
  });

  it.each([
    [0x0303, 403],
    [0x030d, 413],
    [0x0200, 0],
  ])('ends a refused upload and reports status %i as %i', async (code, status) => {
    const { files, puts, ack } = fakeFilesystem({});
    const done = files.upload([new File(['hello'], 'a.txt')], '');
    await settle();
    ack({ code, isError: () => true, message: 'refused by policy' });
    // An opening that was refused has no end to wait for.
    await expect(done).rejects.toBe(status);
    expect(puts[0].ended).toBe(true);
    expect(puts[0].blobs).toEqual([]);
  });

  // 771 is also guacd's answer when the machine itself refuses the file.
  it('does not blame the policy for the machine`s own refusal', async () => {
    const { files, ack } = fakeFilesystem({});
    const done = files.upload([new File(['x'], 'a.txt')], 'etc');
    await settle();
    ack({ code: 0x0303, isError: () => true, message: 'SFTP: Open failed' });
    await expect(done).rejects.toBe(0);
  });
});
