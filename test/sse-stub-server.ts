// A local HTTP server for the listen stream tests, mirroring manza-ruby's
// spec/support/sse_stub_server.rb. msw cannot model a server-sent event
// stream (a drop mid-frame, a hang-up before any answer), so these tests
// talk to a real socket. Each connection runs the next script, which
// writes the raw response to the socket; the connection closes when the
// script's promise settles (a dropped stream). Requests are recorded as
// header maps (lowercase names) with `path`.

import { createServer, type Server, type Socket } from "node:net";

export type Script = (socket: Socket) => void | Promise<void>;
export type RecordedRequest = Record<string, string> & { path: string };

export const STREAM_HEADER =
  "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function write(socket: Socket, text: string): Promise<void> {
  return new Promise((resolve) => socket.write(text, () => resolve()));
}

export class SseStubServer {
  readonly requests: RecordedRequest[] = [];
  readonly #server: Server;
  readonly #scripts: Script[];
  readonly #sockets = new Set<Socket>();

  // A script that opens an event stream and writes each part, letting the
  // client read between them, then drops the connection.
  static stream(...parts: string[]): Script {
    return async (socket) => {
      await write(socket, STREAM_HEADER);
      for (const part of parts) {
        await write(socket, part);
        await pause(5);
      }
    };
  }

  // A script that answers with a status and a JSON body.
  static status(
    code: number,
    options: { body?: unknown; headers?: Record<string, string> } = {},
  ): Script {
    return async (socket) => {
      const payload = options.body === undefined ? "" : JSON.stringify(options.body);
      const lines = [
        `HTTP/1.1 ${code} Status`,
        "Content-Type: application/json",
        `Content-Length: ${Buffer.byteLength(payload)}`,
        "Connection: close",
      ];
      for (const [name, value] of Object.entries(options.headers ?? {})) {
        lines.push(`${name}: ${value}`);
      }
      await write(socket, `${lines.join("\r\n")}\r\n\r\n${payload}`);
    };
  }

  static frame(frame: { event: string; data: unknown; id?: string }): string {
    const lines: string[] = [];
    if (frame.id !== undefined) lines.push(`id: ${frame.id}`);
    lines.push(`event: ${frame.event}`);
    lines.push(`data: ${typeof frame.data === "string" ? frame.data : JSON.stringify(frame.data)}`);
    return `${lines.join("\n")}\n\n`;
  }

  static async start(...scripts: Script[]): Promise<SseStubServer> {
    const server = new SseStubServer(scripts);
    await new Promise<void>((resolve) => server.#server.listen(0, "127.0.0.1", resolve));
    return server;
  }

  private constructor(scripts: Script[]) {
    this.#scripts = [...scripts];
    this.#server = createServer((socket) => this.#handle(socket));
  }

  get baseUrl(): string {
    const address = this.#server.address();
    if (!address || typeof address === "string") throw new Error("server not listening");
    return `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #handle(socket: Socket): void {
    this.#sockets.add(socket);
    socket.on("close", () => this.#sockets.delete(socket));
    socket.on("error", () => undefined);
    const script = this.#scripts.shift();
    let head = "";
    const onData = (chunk: Buffer) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.off("data", onData);
      this.requests.push(parseRequest(head.slice(0, end)));
      if (!script) {
        socket.destroy();
        return;
      }
      Promise.resolve()
        .then(() => script(socket))
        .catch(() => undefined)
        .finally(() => socket.end());
    };
    socket.on("data", onData);
  }
}

function parseRequest(head: string): RecordedRequest {
  const [requestLine = "", ...headerLines] = head.split("\r\n");
  const path = requestLine.split(" ")[1] ?? "";
  const request: RecordedRequest = { path };
  for (const line of headerLines) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    request[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return request;
}
