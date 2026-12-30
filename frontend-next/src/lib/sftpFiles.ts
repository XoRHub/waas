import Guacamole from 'guacamole-common-js';
import type { FileEntry, FilesTransport } from '@/lib/sessionFiles';

type GuacObject = InstanceType<typeof Guacamole.Object>;
type Body = [InstanceType<typeof Guacamole.InputStream>, string];

// guacd answers neither a `get` it refuses (a file it cannot open, a
// download its parameters deny) nor, without SFTP, anything at all: a
// request that got no answer in this long has failed, and so has a
// transfer that received nothing for as long.
const ANSWER_TIMEOUT_MS = 15_000;
// The size of one blob, in bytes: the library's own (ArrayBufferWriter),
// which keeps an instruction under the protocol's 8 KiB.
const BLOB_BYTES = 6048;

// Guacamole status codes: every one from STATUS_ERROR up is a failure.
const STATUS_ERROR = 0x0100;
const STATUS_BAD_REQUEST = 0x0300;
const STATUS_FORBIDDEN = 0x0303;
const STATUS_OVERRUN = 0x030d;

// A refusal's Guacamole status, as the HTTP status the Files section words.
const httpStatus = (code: number) =>
  code === STATUS_FORBIDDEN ? 403 : code === STATUS_OVERRUN ? 413 : 0;

const absolute = (path: string) => `/${path}`;

const base64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

const answered = <T>(pending: Promise<T>) =>
  Promise.race([
    pending,
    new Promise<never>((_, reject) => setTimeout(() => reject(0), ANSWER_TIMEOUT_MS)),
  ]);

// Resolves once the reader got its whole stream, rejects when the stream
// stalls: guacd reports no failure once a body has started.
const received = (
  reader: { onprogress: ((length: number) => void) | null; onend: (() => void) | null },
  onprogress?: () => void,
) =>
  new Promise<void>((resolve, reject) => {
    let stall: ReturnType<typeof setTimeout>;
    const alive = () => {
      clearTimeout(stall);
      stall = setTimeout(() => reject(0), ANSWER_TIMEOUT_MS);
    };
    reader.onprogress = () => {
      alive();
      onprogress?.();
    };
    reader.onend = () => {
      clearTimeout(stall);
      resolve();
    };
    alive();
  });

export interface SftpFiles extends FilesTransport {
  /** Every `ack` the tunnel receives, before the library handles it. */
  ack: (stream: number, code: number) => void;
}

/**
 * The Files transport of a guacd session whose remote endpoint enabled
 * SFTP: the `filesystem` object guacd exposes on the session's own tunnel
 * (client.onfilesystem), so every transfer passes wwt's stream filter.
 * `filesystem` resolves once guacd announced the object; it never does on
 * a session without SFTP, which the timeout turns into a failure.
 *
 * Known limits: the protocol carries no file size, so a download that
 * guacd ends early is saved truncated without a warning (one that stops
 * coming fails on the stall timeout); an upload cut by the policy's limit
 * leaves its first bytes on the machine.
 */
export function sftpFiles(filesystem: Promise<GuacObject>): SftpFiles {
  // The request awaiting its body, one per path: guacd names a body after
  // its path alone and never answers a `get` it refuses, so the library's
  // own queue would hand a later request's body to one that timed out.
  const bodies = new Map<string, (body: Body) => void>();
  const ready = filesystem.then((object) => {
    object.onbody = (stream, mimetype, name) => {
      const wanted = bodies.get(name);
      bodies.delete(name);
      // Nobody waits for it any more: refused, so that guacd closes it.
      if (!wanted) return stream.sendAck('Unwanted', STATUS_BAD_REQUEST);
      stream.sendAck('Ready', 0);
      wanted([stream, mimetype]);
    };
    return object;
  });

  // The body of one of the object's streams, already acknowledged.
  const open = (path: string) =>
    answered(
      ready.then(
        (object) =>
          new Promise<Body>((resolve) => {
            bodies.set(absolute(path), resolve);
            object.requestInputStream(absolute(path));
          }),
      ),
    );

  // The uploads whose `end` guacd has yet to acknowledge, by stream index.
  // The library forgets a stream and frees its index as it sends the
  // `end`: the next stream on that index would take the late ack for its
  // own, and count one acknowledgement too many.
  const ending = new Map<number, (code: number) => void>();

  const put = (object: GuacObject, file: File, path: string) =>
    new Promise<void>((resolve, reject) => {
      const stream = object.createOutputStream(
        file.type || 'application/octet-stream',
        absolute(path),
      );
      let offset = 0;
      let opened = false;
      const finish = (failure?: number) => {
        stream.onack = null;
        // Frees the stream on both ends, a refused one included.
        stream.sendEnd();
        const settle = (code: number) => {
          const status = failure ?? (code >= STATUS_ERROR ? httpStatus(code) : undefined);
          if (status === undefined) resolve();
          else reject(status);
        };
        // guacd acknowledges the end of a stream it opened, and of no
        // other: that ack also tells whether the file was closed.
        if (!opened) return settle(0);
        answered(new Promise<number>((acked) => ending.set(stream.index, acked))).then(settle, () =>
          reject(failure ?? 0),
        );
      };
      // One blob per acknowledgement, the first one being the answer to
      // the stream's opening: a refusal (guacd's, or wwt's on the policy
      // or its upload limit) stops the transfer where it is.
      stream.onack = (status) => {
        // 771 is also what guacd answers when the machine itself refuses the file:
        // only the gateway's refusals name the policy.
        if (status.isError())
          return finish(
            status.code === STATUS_FORBIDDEN && !status.message?.includes('policy')
              ? 0
              : httpStatus(status.code),
          );
        opened = true;
        if (offset >= file.size) return finish();
        const chunk = file.slice(offset, offset + BLOB_BYTES);
        offset += BLOB_BYTES;
        chunk.arrayBuffer().then(
          (buffer) => stream.sendBlob(base64(new Uint8Array(buffer))),
          () => finish(0),
        );
      };
    });

  return {
    sftp: true,
    ack: (stream, code) => {
      const acked = ending.get(stream);
      ending.delete(stream);
      acked?.(code);
    },
    list: async (dir) => {
      const [stream, mimetype] = await open(dir);
      if (mimetype !== Guacamole.Object.STREAM_INDEX_MIMETYPE) throw 0;
      const reader = new Guacamole.JSONReader(stream);
      // guacd sends the next blob on each acknowledgement.
      await received(reader, () => stream.sendAck('Received', 0));
      // The index maps each entry's absolute path to its mimetype, the
      // index's own for a folder.
      const index = reader.getJSON() as Record<string, string>;
      return Object.entries(index)
        .map(([path, type]): FileEntry => ({
          name: path.slice(path.lastIndexOf('/') + 1),
          dir: type === Guacamole.Object.STREAM_INDEX_MIMETYPE,
        }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    },
    // shortcut: the file is held in the page's memory before the browser
    // saves it; stream it to disk (File System Access API) if large
    // downloads matter.
    download: async (path, name) => {
      const [stream, mimetype] = await open(path);
      const reader = new Guacamole.BlobReader(stream, mimetype);
      await received(reader);
      const url = URL.createObjectURL(reader.getBlob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      // Not at once: the browser may not have started reading it yet.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    upload: async (files, dir) => {
      const object = await answered(ready);
      // One at a time: each file is its own stream, capped on its own.
      for (const f of files) await put(object, f, dir ? `${dir}/${f.name}` : f.name);
      return { stored: files.length, dir };
    },
  };
}
