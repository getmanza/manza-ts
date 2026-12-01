// Mirrors lib/manza/webhook_listener_stream.rb: reads a listen session's
// server-sent event stream (beta). Built by WebhookListeners#stream; see
// there for the contract. Uses only fetch, ReadableStream, TextDecoder and
// timers, so it runs wherever the client does.

import type { Manza } from "./client.js";
import {
  ManzaArgumentError,
  ManzaConnectionError,
  ManzaError,
  ManzaRateLimitError,
  ManzaServerError,
} from "./errors.js";

// One `webhook` frame of a listen session's stream (beta). `id` is the
// delivery id, `body` the exact JSON text to forward (never re-serialize
// it: a signature covers these bytes), and `streamId` the frame's SSE id,
// which `lastEventId` resumes after.
export class ListenerEvent {
  readonly type = "webhook" as const;
  readonly id: string;
  readonly eventType: string;
  readonly eventId: string;
  readonly body: string;
  readonly streamId: string | null;

  constructor(fields: {
    id: string;
    eventType: string;
    eventId: string;
    body: string;
    streamId: string | null;
  }) {
    this.id = fields.id;
    this.eventType = fields.eventType;
    this.eventId = fields.eventId;
    this.body = fields.body;
    this.streamId = fields.streamId;
  }
}

// The `listener_closed` frame that ends a listen session's stream (beta).
// `reason` is an open string: `closed`, `revoked` or `key_changed` today.
export class ListenerClosed {
  readonly type = "listener_closed" as const;
  readonly id: string | null;
  readonly reason: string | null;

  constructor(fields: { id: string | null; reason: string | null }) {
    this.id = fields.id;
    this.reason = fields.reason;
  }
}

export type ListenerItem = ListenerEvent | ListenerClosed;

export interface WebhookListenerStreamOptions {
  // Resume after this ListenerEvent#streamId (sent as Last-Event-ID).
  lastEventId?: string | null | undefined;
  // Stops the stream: it rejects with the signal's reason, before yielding
  // any further frame.
  signal?: AbortSignal | undefined;
}

// Reconnect backoff in ms: doubles from BACKOFF_INITIAL up to BACKOFF_MAX,
// and resets after a connection delivered a webhook or stayed up for
// BACKOFF_MAX.
const BACKOFF_INITIAL = 500;
const BACKOFF_MAX = 10_000;
// The server sends a heartbeat comment every 15 seconds: a connection
// silent for this long is dead, and is reopened with Last-Event-ID.
const READ_TIMEOUT = 60_000;
const CONNECT_TIMEOUT_MAX = 10_000;

// Parses server-sent events from the chunks of one connection, one frame
// at a time. lastId advances only once a frame is complete and the
// consumer has asked for the next one, so a drop mid-frame, or a consumer
// that stops on a frame, gets it again on resume.
class FrameParser {
  lastId: string | null;
  #buffer = "";
  #afterCr = false;
  readonly #decoder = new TextDecoder();
  #event: string | null = null;
  #data: string[] = [];
  #id: string | null = null;

  constructor(lastId: string | null) {
    this.lastId = lastId;
  }

  // Yields a ListenerEvent per webhook frame and a ListenerClosed for
  // listener_closed; skips comments (heartbeats) and any other event.
  *feed(chunk: Uint8Array): Generator<ListenerItem, void, undefined> {
    this.#buffer += this.#decoder.decode(chunk, { stream: true });
    // A line ends at CRLF, LF or a bare CR (the SSE spec allows all three).
    // A CR that ended the last chunk may be the first half of a CRLF split
    // across chunks: its LF is not a second (empty) line.
    if (this.#afterCr && this.#buffer !== "") {
      if (this.#buffer.startsWith("\n")) this.#buffer = this.#buffer.slice(1);
      this.#afterCr = false;
    }
    for (;;) {
      const end = /\r\n|\r|\n/.exec(this.#buffer);
      if (!end) return;
      if (end[0] === "\r" && end.index === this.#buffer.length - 1) this.#afterCr = true;
      const line = this.#buffer.slice(0, end.index);
      this.#buffer = this.#buffer.slice(end.index + end[0].length);
      if (line === "") yield* this.#dispatch();
      else this.#field(line);
    }
  }

  #field(line: string): void {
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const name = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (name === "event") this.#event = value;
    else if (name === "data") this.#data.push(value);
    else if (name === "id" && !value.includes("\0")) this.#id = value;
  }

  // A frame without its own id line carries the last one (the SSE
  // last-event-ID rule).
  *#dispatch(): Generator<ListenerItem, void, undefined> {
    const streamId = this.#id ?? this.lastId;
    if (this.#event === "webhook") yield this.#webhookEvent(streamId);
    else if (this.#event === "listener_closed") yield this.#listenerClosed();
    this.lastId = streamId;
    this.#event = null;
    this.#data = [];
    this.#id = null;
  }

  // A frame without a body would be forwarded as an empty POST.
  #webhookEvent(streamId: string | null): ListenerEvent {
    const frame = this.#parseData();
    const { id, event_type: eventType, event_id: eventId, body } = frame;
    const present = (v: unknown): v is string => typeof v === "string" && v.length > 0;
    if (!present(id) || !present(eventType) || !present(eventId) || !present(body)) {
      throw new ManzaError(
        `malformed webhook frame ${JSON.stringify(streamId)}: missing id, event_type, event_id or body`,
      );
    }
    return new ListenerEvent({ id, eventType, eventId, body, streamId });
  }

  #listenerClosed(): ListenerClosed {
    const frame = this.#parseData();
    const text = (v: unknown) => (typeof v === "string" ? v : null);
    return new ListenerClosed({ id: text(frame.id), reason: text(frame.reason) });
  }

  #parseData(): Record<string, unknown> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.#data.join("\n"));
    } catch (err) {
      throw new ManzaError(`malformed frame: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ManzaError("malformed frame: data is not a JSON object");
    }
    return parsed as Record<string, unknown>;
  }
}

// An async iterable over a listen session's stream: iterate it with
// `for await`. Each iteration opens its own connection and resumes after
// the last frame an earlier one saw, so run one loop at a time per
// instance (two at once would share that resume point).
export class WebhookListenerStream implements AsyncIterable<ListenerItem> {
  readonly #client: Manza;
  readonly #streamUrl: string;
  readonly #signal: AbortSignal | undefined;
  #lastId: string | null;

  constructor(client: Manza, streamUrl: string, options: WebhookListenerStreamOptions = {}) {
    this.#client = client;
    this.#streamUrl = streamUrl;
    this.#lastId = options.lastEventId ?? null;
    this.#signal = options.signal;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ListenerItem, void, undefined> {
    const path = this.#targetPath();
    let backoff = BACKOFF_INITIAL;
    let opened = false;
    for (;;) {
      this.#signal?.throwIfAborted();
      let wait = backoff;
      let delivered = false;
      let connectedAt = 0;
      try {
        const onOpen = () => {
          opened = true;
          connectedAt = performance.now();
        };
        for await (const item of this.#readConnection(path, onOpen)) {
          if (item instanceof ListenerEvent) delivered = true;
          yield item;
          if (item instanceof ListenerClosed) return;
        }
        // Only a healthy connection resets the backoff: one that opens and
        // drops at once is retried more slowly each time.
        if (delivered || performance.now() - connectedAt >= BACKOFF_MAX) {
          backoff = BACKOFF_INITIAL;
          wait = BACKOFF_INITIAL;
        }
      } catch (err) {
        this.#signal?.throwIfAborted();
        const retriable =
          err instanceof ManzaConnectionError ||
          err instanceof ManzaRateLimitError ||
          err instanceof ManzaServerError;
        if (!retriable || !opened) throw err;
        if (err instanceof ManzaRateLimitError && err.retryAfter && err.retryAfter > 0) {
          wait = Math.max(wait, err.retryAfter * 1000);
        }
      }

      await this.sleep(wait);
      backoff = Math.min(backoff * 2, BACKOFF_MAX);
    }
  }

  /** @internal The reconnect wait; tests override it. Not public API. */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const signal = this.#signal;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  // One connection. Ends when the connection drops; rejects with a
  // ManzaError for a refused connect and ManzaConnectionError when it never
  // opened. Its `finally` aborts the request, so a consumer that stops
  // iterating closes the connection.
  async *#readConnection(
    path: string,
    onOpen: () => void,
  ): AsyncGenerator<ListenerItem, void, undefined> {
    const controller = new AbortController();
    const onAbort = () => controller.abort(this.#signal?.reason);
    this.#signal?.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), ms);
    };
    let parser: FrameParser | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      arm(Math.min(this.#client.timeoutMs, CONNECT_TIMEOUT_MAX));
      const response = await this.#client.openStream(path, this.#headers(), controller.signal);
      assertEventStream(response);
      onOpen();
      parser = new FrameParser(this.#lastId);
      if (!response.body) return;
      reader = response.body.getReader();
      for (;;) {
        arm(READ_TIMEOUT);
        let chunk: Uint8Array | undefined;
        try {
          const read = await reader.read();
          if (read.done) return;
          chunk = read.value;
        } catch {
          // A dropped or silent connection: the caller reconnects.
          this.#signal?.throwIfAborted();
          return;
        }
        for (const item of parser.feed(chunk)) {
          // A slow consumer is not a silent connection.
          clearTimeout(timer);
          this.#signal?.throwIfAborted();
          yield item;
          if (item instanceof ListenerClosed) return;
        }
      }
    } finally {
      clearTimeout(timer);
      this.#signal?.removeEventListener("abort", onAbort);
      if (parser) this.#lastId = parser.lastId;
      controller.abort();
      reader?.cancel().catch(() => undefined);
    }
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
      "Cache-Control": "no-cache",
      // A compressed stream would be buffered by the decoder.
      "Accept-Encoding": "identity",
    };
    if (this.#lastId) headers["Last-Event-ID"] = this.#lastId;
    return headers;
  }

  // The stream_url's path and query, read on the client's base URL. An
  // absolute stream_url's own scheme and host are ignored, so the API key
  // never leaves the API host: staging answers with a legacy host
  // (staging.zazu.ma) while clients talk to ma.manza.dev, the same app.
  #targetPath(): string {
    if (!this.#streamUrl) throw new ManzaArgumentError("webhook listener has no stream_url");
    let ref: URL;
    try {
      ref = new URL(this.#streamUrl, "http://stream-url.invalid");
    } catch {
      throw new ManzaArgumentError("webhook listener stream_url is not a URL");
    }
    if (ref.pathname.replace(/^\/+/, "") === "") {
      throw new ManzaArgumentError("webhook listener stream_url has no path");
    }
    return `${ref.pathname}${ref.search}`;
  }
}

// Not a ManzaConnectionError: a misrouted answer is not retried.
function assertEventStream(response: Response): void {
  const contentType = response.headers.get("content-type");
  const mediaType = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType === "text/event-stream") return;
  response.body?.cancel().catch(() => undefined);
  throw new ManzaError(
    `Stream answered ${response.status} with Content-Type ${JSON.stringify(contentType)}, not text/event-stream`,
    { status: response.status },
  );
}
