// Minimal typings for guacamole-common-js (the package ships no types).
declare module 'guacamole-common-js' {
  namespace Guacamole {
    class WebSocketTunnel {
      constructor(url: string);
      /** Sends one instruction; first element '' is the tunnel-internal
       * opcode (used for the WaaS clipboard controls). */
      sendMessage(...elements: (string | number)[]): void;
      /** Set by the Client built on the tunnel. */
      oninstruction: ((opcode: string, args: string[]) => void) | null;
      onstatechange: ((state: number) => void) | null;
      onerror: ((status: Status) => void) | null;
    }

    interface Status {
      code: number;
      message?: string;
      isError(): boolean;
    }

    class Display {
      getElement(): HTMLElement;
      scale(scale: number): void;
      getScale(): number;
      getWidth(): number;
      getHeight(): number;
      onresize: ((width: number, height: number) => void) | null;
      /** Draws what is pending, then calls back: later, when an image is
       * still being decoded. */
      flush(callback: () => void): void;
    }

    class InputStream {
      onblob: ((data64: string) => void) | null;
      onend: (() => void) | null;
      sendAck(message: string, code: number): void;
    }

    class OutputStream {
      index: number;
      sendBlob(data64: string): void;
      sendEnd(): void;
      onack: ((status: Status) => void) | null;
    }

    class JSONReader {
      constructor(stream: InputStream);
      getJSON(): unknown;
      onprogress: ((length: number) => void) | null;
      onend: (() => void) | null;
    }

    /** Acknowledges each blob itself. */
    class BlobReader {
      constructor(stream: InputStream, mimetype: string);
      getBlob(): Blob;
      onprogress: ((length: number) => void) | null;
      onend: (() => void) | null;
    }

    /** A named set of streams guacd exposes; a filesystem is one. */
    class Object {
      static STREAM_INDEX_MIMETYPE: string;
      /** Replaces the library's dispatch to each request's bodyCallback. */
      onbody: (stream: InputStream, mimetype: string, name: string) => void;
      requestInputStream(
        name: string,
        bodyCallback?: (stream: InputStream, mimetype: string) => void,
      ): void;
      createOutputStream(mimetype: string, name: string): OutputStream;
    }

    class StringReader {
      constructor(stream: InputStream);
      ontext: ((text: string) => void) | null;
      onend: (() => void) | null;
    }

    class StringWriter {
      constructor(stream: OutputStream);
      sendText(text: string): void;
      sendEnd(): void;
    }

    class Client {
      constructor(tunnel: WebSocketTunnel);
      connect(data?: string): void;
      disconnect(): void;
      getDisplay(): Display;
      sendMouseState(state: Mouse.State): void;
      sendKeyEvent(pressed: number, keysym: number): void;
      createClipboardStream(mimetype: string): OutputStream;
      onstatechange: ((state: number) => void) | null;
      /** The end of each frame guacd sends. */
      onsync: ((timestamp: number, frames: number) => void) | null;
      onerror: ((status: Status) => void) | null;
      onclipboard: ((stream: InputStream, mimetype: string) => void) | null;
      onfilesystem: ((object: Object, name: string) => void) | null;
    }

    class Mouse {
      constructor(element: HTMLElement);
      onmousedown: ((state: Mouse.State) => void) | null;
      onmouseup: ((state: Mouse.State) => void) | null;
      onmousemove: ((state: Mouse.State) => void) | null;
    }

    namespace Mouse {
      class State {
        constructor(
          x: number,
          y: number,
          left: boolean,
          middle: boolean,
          right: boolean,
          up: boolean,
          down: boolean,
        );
        x: number;
        y: number;
        left: boolean;
        middle: boolean;
        right: boolean;
        up: boolean;
        down: boolean;
      }
    }

    class Keyboard {
      constructor(element: Document | HTMLElement);
      onkeydown: ((keysym: number) => void) | null;
      onkeyup: ((keysym: number) => void) | null;
      reset(): void;
    }
  }

  export default Guacamole;
}
