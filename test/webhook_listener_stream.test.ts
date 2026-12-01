// Mirror of spec/manza/webhook_listener_stream_spec.rb (and the #stream
// example of spec/manza/resources/webhook_listeners_spec.rb).
//
// The listen stream against a real local socket (test/sse-stub-server.ts):
// VCR cannot record server-sent events, so only create and close have
// cassettes. No msw server runs in this file.

import { afterEach, describe, expect, test } from "bun:test";
import {
  ListenerClosed,
  ListenerEvent,
  type ListenerItem,
  Manza,
  ManzaArgumentError,
  ManzaConnectionError,
  ManzaError,
  ManzaForbiddenError,
  ManzaNotFoundError,
  ManzaResponse,
  WebhookListenerStream,
  type WebhookListenerStreamOptions,
} from "../src/index.js";
import { type Script, SseStubServer, STREAM_HEADER } from "./sse-stub-server.js";

const TOKEN_PATH = "/api/webhook_listeners/stream/signed-token";
const BODY_JSON = '{"event":"payment_link.paid","event_id":"evt_1","data":{"id":"pl_1"}}';
const WEBHOOK_DATA = {
  id: "dlv_1",
  event_type: "payment_link.paid",
  event_id: "evt_1",
  body: BODY_JSON,
};
const CLOSED_FRAME = SseStubServer.frame({
  event: "listener_closed",
  data: { id: "whl_1", reason: "closed" },
});

// Records the backoff waits instead of sleeping them.
class RecordingStream extends WebhookListenerStream {
  readonly waits: number[] = [];

  protected override async sleep(ms: number): Promise<void> {
    this.waits.push(ms);
  }
}

const servers: SseStubServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

async function serve(...scripts: Script[]): Promise<SseStubServer> {
  const server = await SseStubServer.start(...scripts);
  servers.push(server);
  return server;
}

function clientFor(server: SseStubServer, apiVersion?: string): Manza {
  return new Manza({
    apiKey: "sk_test_stream",
    baseUrl: server.baseUrl,
    apiVersion: apiVersion ?? undefined,
  });
}

function streamFor(
  server: SseStubServer,
  url: string = TOKEN_PATH,
  options: WebhookListenerStreamOptions = {},
): RecordingStream {
  return new RecordingStream(clientFor(server), url, options);
}

function webhookFrame(streamId: string, overrides: Record<string, unknown> = {}): string {
  return SseStubServer.frame({
    event: "webhook",
    id: streamId,
    data: { ...WEBHOOK_DATA, ...overrides },
  });
}

async function collect(stream: AsyncIterable<ListenerItem>): Promise<ListenerItem[]> {
  const items: ListenerItem[] = [];
  for await (const item of stream) items.push(item);
  return items;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

describe("WebhookListenerStream", () => {
  test("yields webhook frames with the raw body, skipping heartbeats and other events", async () => {
    const server = await serve(
      SseStubServer.stream(
        ": heartbeat\n\n",
        SseStubServer.frame({ event: "pgbus:connected", data: { queue: "whl_x" } }),
        webhookFrame("41"),
        CLOSED_FRAME,
      ),
    );

    const items = await collect(streamFor(server));

    expect(items).toHaveLength(2);
    expect(items[0]).toBeInstanceOf(ListenerEvent);
    expect(items[0]).toEqual(
      new ListenerEvent({
        id: "dlv_1",
        eventType: "payment_link.paid",
        eventId: "evt_1",
        body: BODY_JSON,
        streamId: "41",
      }),
    );
    expect(items[1]).toBeInstanceOf(ListenerClosed);
    expect(items[1]).toEqual(new ListenerClosed({ id: "whl_1", reason: "closed" }));
  });

  test("sends the API key and asks for an event stream, with no Last-Event-ID on a fresh start", async () => {
    const server = await serve(SseStubServer.stream(CLOSED_FRAME));

    await collect(new WebhookListenerStream(clientFor(server, "2026-11-13"), TOKEN_PATH));

    const request = server.requests[0];
    expect(request?.path).toBe(TOKEN_PATH);
    expect(request?.authorization).toBe("Bearer sk_test_stream");
    expect(request?.accept).toBe("text/event-stream");
    expect(request?.["manza-version"]).toBe("2026-11-13");
    expect(request?.["accept-encoding"]).toBe("identity");
    expect(request?.["user-agent"]).toMatch(/^manza-ts\//);
    expect(request).not.toHaveProperty("last-event-id");
  });

  test("resumes after a given lastEventId", async () => {
    const server = await serve(SseStubServer.stream(CLOSED_FRAME));

    await collect(streamFor(server, TOKEN_PATH, { lastEventId: "17" }));

    expect(server.requests[0]?.["last-event-id"]).toBe("17");
  });

  test("yields each frame as it arrives, before the connection ends, even when split across writes", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const frame = webhookFrame("1");
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER);
      socket.write(frame.slice(0, 20));
      await new Promise((resolve) => setTimeout(resolve, 50));
      socket.write(frame.slice(20));
      await gate;
      socket.write(CLOSED_FRAME);
    });

    const seen: string[] = [];
    for await (const item of streamFor(server)) {
      seen.push(item.type);
      if (item instanceof ListenerEvent) release();
    }

    expect(seen).toEqual(["webhook", "listener_closed"]);
  });

  test("decodes a multi-byte character split across chunks, and CRLF line endings", async () => {
    const body = '{"name":"Café"}';
    const bytes = Buffer.from(
      `id: 5\r\nevent: webhook\r\ndata: ${JSON.stringify({ ...WEBHOOK_DATA, body })}\r\n\r\n`,
    );
    const split = bytes.indexOf(Buffer.from("é")) + 1;
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER);
      socket.write(bytes.subarray(0, split));
      await new Promise((resolve) => setTimeout(resolve, 20));
      socket.write(bytes.subarray(split));
      socket.write(CLOSED_FRAME);
    });

    const items = await collect(streamFor(server));

    expect(items[0]).toMatchObject({ body, streamId: "5" });
  });

  test("parses bare-CR line endings, a CRLF split across chunks included", async () => {
    const bareCr = `id: 7\revent: webhook\rdata: ${JSON.stringify(WEBHOOK_DATA)}\r\r`;
    const crlf = `id: 8\r\nevent: webhook\r\ndata: ${JSON.stringify({ ...WEBHOOK_DATA, id: "dlv_2" })}\r\n\r\n`;
    // Split between the CR and LF of the `event:` line: an LF read as a
    // second line would end the frame there, with no data.
    const split = crlf.indexOf("\r\n", crlf.indexOf("event:")) + 1;
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER);
      for (const part of [
        bareCr.slice(0, 6),
        bareCr.slice(6),
        crlf.slice(0, split),
        crlf.slice(split),
      ]) {
        socket.write(part);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      socket.write(CLOSED_FRAME.replaceAll("\n", "\r"));
    });

    const items = await collect(streamFor(server));

    expect(
      items.map((item) => (item instanceof ListenerEvent ? item.streamId : item.type)),
    ).toEqual(["7", "8", "listener_closed"]);
  });

  test("ends with the listener_closed frame and does not reconnect", async () => {
    const server = await serve(SseStubServer.stream(CLOSED_FRAME));

    const items = await collect(streamFor(server));

    expect(items).toEqual([new ListenerClosed({ id: "whl_1", reason: "closed" })]);
    expect(server.requests).toHaveLength(1);
  });

  test("reconnects after a drop with the last complete frame's id, re-delivering a frame cut off mid-way", async () => {
    const server = await serve(
      SseStubServer.stream(webhookFrame("1"), 'id: 2\nevent: webhook\ndata: {"id":'),
      SseStubServer.stream(webhookFrame("2", { id: "dlv_2" }), CLOSED_FRAME),
    );
    const stream = streamFor(server);

    const items = await collect(stream);

    const ids = items.flatMap((item) => (item instanceof ListenerEvent ? [item.streamId] : []));
    expect(ids).toEqual(["1", "2"]);
    expect(server.requests.map((r) => r["last-event-id"])).toEqual([undefined, "1"]);
    // The first connection delivered a webhook, so the backoff stays at its start.
    expect(stream.waits).toEqual([500]);
  });

  test("backs off, doubling, through drops, a 429's Retry-After and a 5xx once the stream has opened", async () => {
    const server = await serve(
      SseStubServer.stream(": heartbeat\n\n"),
      SseStubServer.stream(": heartbeat\n\n"),
      SseStubServer.status(429, {
        body: { error: { type: "rate_limit_error", message: "Slow down" } },
        headers: { "Retry-After": "3" },
      }),
      SseStubServer.status(503, { body: { error: { message: "Unavailable" } } }),
      SseStubServer.stream(CLOSED_FRAME),
    );
    const stream = streamFor(server);

    await collect(stream);

    // A connection that drops at once, with no webhook, does not reset it.
    expect(stream.waits).toEqual([500, 1000, 3000, 4000]);
    expect(server.requests).toHaveLength(5);
  });

  test("rejects with the mapped error when the first connect is refused, without retrying", async () => {
    const server = await serve(
      SseStubServer.status(403, {
        body: { error: { type: "forbidden_error", message: "Stream refused" } },
      }),
    );

    const e = await rejection(collect(streamFor(server)));

    expect(e).toBeInstanceOf(ManzaForbiddenError);
    expect((e as ManzaForbiddenError).status).toBe(403);
    expect((e as ManzaForbiddenError).message).toBe("Stream refused");
    expect(server.requests).toHaveLength(1);
  });

  test("rejects with the mapped error when a reconnect is refused", async () => {
    const server = await serve(
      SseStubServer.stream(webhookFrame("1")),
      SseStubServer.status(404, {
        body: { error: { type: "not_found_error", message: "Not found" } },
      }),
    );

    const e = await rejection(collect(streamFor(server)));

    expect(e).toBeInstanceOf(ManzaNotFoundError);
  });

  test("rejects with ManzaConnectionError when the first connect fails", async () => {
    const server = await serve();
    const { baseUrl } = server;
    await server.stop();
    servers.splice(servers.indexOf(server), 1);
    const client = new Manza({ apiKey: "sk_test_stream", baseUrl });

    const e = await rejection(collect(new WebhookListenerStream(client, TOKEN_PATH)));

    expect(e).toBeInstanceOf(ManzaConnectionError);
  });

  // fetch must not re-send the request by itself: a silent re-send would
  // drop Last-Event-ID and the backoff, and repeat frames.
  test("never re-sends the request on its own", async () => {
    const hangUp: Script = () => undefined;
    const server = await serve(hangUp, hangUp);

    const e = await rejection(collect(streamFor(server)));

    expect(e).toBeInstanceOf(ManzaConnectionError);
    expect(server.requests).toHaveLength(1);
  });

  test("refuses a 2xx that is not an event stream, without retrying", async () => {
    const server = await serve(SseStubServer.status(200, { body: { ok: true } }));

    const e = await rejection(collect(streamFor(server)));

    expect(e).toBeInstanceOf(ManzaError);
    expect(e).not.toBeInstanceOf(ManzaConnectionError);
    expect((e as ManzaError).message).toMatch(/not text\/event-stream/);
    expect(server.requests).toHaveLength(1);
  });

  test("never follows a redirect, so the key never reaches its Location", async () => {
    const elsewhere = await serve(SseStubServer.stream(CLOSED_FRAME));
    const server = await serve(
      SseStubServer.status(302, { headers: { Location: `${elsewhere.baseUrl}${TOKEN_PATH}` } }),
    );

    const e = await rejection(collect(streamFor(server)));

    expect(e).toBeInstanceOf(ManzaError);
    expect((e as ManzaError).status).toBe(302);
    expect(server.requests).toHaveLength(1);
    expect(elsewhere.requests).toHaveLength(0);
  });

  test("rejects on a webhook frame without a body", async () => {
    const { body: _body, ...withoutBody } = WEBHOOK_DATA;
    const server = await serve(
      SseStubServer.stream(SseStubServer.frame({ event: "webhook", id: "9", data: withoutBody })),
    );

    const e = await rejection(collect(streamFor(server)));

    expect((e as ManzaError).message).toMatch(/malformed webhook frame "9"/);
  });

  test("rejects on a webhook frame with an empty body", async () => {
    const server = await serve(
      SseStubServer.stream(
        SseStubServer.frame({ event: "webhook", id: "9", data: { ...WEBHOOK_DATA, body: "" } }),
      ),
    );

    const e = await rejection(collect(streamFor(server)));

    expect((e as ManzaError).message).toMatch(/malformed webhook frame "9"/);
    expect(server.requests).toHaveLength(1);
  });

  test("rejects on a listener_closed frame whose data is not JSON", async () => {
    const server = await serve(
      SseStubServer.stream(SseStubServer.frame({ event: "listener_closed", data: "not json" })),
    );

    const e = await rejection(collect(streamFor(server)));

    expect(e).toBeInstanceOf(ManzaError);
    expect((e as ManzaError).message).toMatch(/malformed frame/);
  });

  test("accepts an absolute stream_url on the API host", async () => {
    const server = await serve(SseStubServer.stream(CLOSED_FRAME));

    await collect(streamFor(server, `${server.baseUrl}${TOKEN_PATH}`));

    expect(server.requests[0]?.path).toBe(TOKEN_PATH);
  });

  test("an absolute stream_url on another host: the key goes only to the API host", async () => {
    const elsewhere = await serve(SseStubServer.stream(CLOSED_FRAME));
    const server = await serve(SseStubServer.stream(CLOSED_FRAME));

    await collect(streamFor(server, `${elsewhere.baseUrl}${TOKEN_PATH}?resume=1`));

    expect(elsewhere.requests).toHaveLength(0);
    expect(server.requests[0]?.path).toBe(`${TOKEN_PATH}?resume=1`);
    expect(server.requests[0]?.authorization).toBe("Bearer sk_test_stream");
  });

  test("refuses a stream_url with only a query", async () => {
    const server = await serve();

    for (const url of ["https://elsewhere.example?token=1", "?token=1"]) {
      const e = await rejection(collect(streamFor(server, url)));
      expect(e).toBeInstanceOf(ManzaArgumentError);
    }
    expect(server.requests).toHaveLength(0);
  });

  test("refuses a stream_url without a path, or none at all", async () => {
    const server = await serve();

    for (const url of ["https://elsewhere.example", ""]) {
      const e = await rejection(collect(streamFor(server, url)));
      expect(e).toBeInstanceOf(ManzaArgumentError);
    }
    expect(server.requests).toHaveLength(0);
  });

  test("lets an exception from the loop body propagate as it is, without reconnecting", async () => {
    const server = await serve(SseStubServer.stream(webhookFrame("1")));

    const e = await rejection(
      (async () => {
        for await (const _item of streamFor(server)) throw new TypeError("local forward failed");
      })(),
    );

    expect(e).toBeInstanceOf(TypeError);
    expect((e as TypeError).message).toBe("local forward failed");
    expect(server.requests).toHaveLength(1);
  });

  test("closes the connection when the loop breaks, without reconnecting", async () => {
    let hungUp!: () => void;
    const closed = new Promise<void>((resolve) => {
      hungUp = resolve;
    });
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER);
      socket.write(webhookFrame("1"));
      await new Promise<void>((resolve) => socket.once("close", () => resolve()));
      hungUp();
    });

    for await (const _item of streamFor(server)) break;

    await closed;
    expect(server.requests).toHaveLength(1);
  });

  // The plain stream, with its real backoff sleep: an abort must not wait
  // out the 0.5s reconnect wait.
  test("rejects with the signal's reason, at once, when the signal aborts during a read", async () => {
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER);
      socket.write(webhookFrame("1"));
      await new Promise<void>((resolve) => socket.once("close", () => resolve()));
    });
    const controller = new AbortController();
    const stream = new WebhookListenerStream(clientFor(server), TOKEN_PATH, {
      signal: controller.signal,
    });
    let abortedAt = 0;

    const e = await rejection(
      (async () => {
        for await (const _item of stream) {
          setTimeout(() => {
            abortedAt = performance.now();
            controller.abort();
          }, 10);
        }
      })(),
    );

    expect((e as Error).name).toBe("AbortError");
    expect(performance.now() - abortedAt).toBeLessThan(400);
    expect(server.requests).toHaveLength(1);
  });

  test("rejects with the signal's reason, at once, when the signal aborts during the reconnect wait", async () => {
    const server = await serve(SseStubServer.stream(webhookFrame("1")));
    const controller = new AbortController();
    const stream = new WebhookListenerStream(clientFor(server), TOKEN_PATH, {
      signal: controller.signal,
    });
    const startedAt = performance.now();

    const e = await rejection(
      (async () => {
        for await (const _item of stream) setTimeout(() => controller.abort(), 100);
      })(),
    );

    expect((e as Error).name).toBe("AbortError");
    // The connection drops right after the frame; the wait is 500ms.
    expect(performance.now() - startedAt).toBeLessThan(450);
    expect(server.requests).toHaveLength(1);
  });

  test("yields no further frame of the current chunk once the signal aborts", async () => {
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER + webhookFrame("1") + webhookFrame("2", { id: "dlv_2" }));
      await new Promise<void>((resolve) => socket.once("close", () => resolve()));
    });
    const controller = new AbortController();
    const seen: string[] = [];

    const e = await rejection(
      (async () => {
        for await (const item of streamFor(server, TOKEN_PATH, { signal: controller.signal })) {
          if (item instanceof ListenerEvent) seen.push(item.id);
          controller.abort();
        }
      })(),
    );

    expect((e as Error).name).toBe("AbortError");
    expect(seen).toEqual(["dlv_1"]);
  });

  test("yields a valid frame before rejecting on a malformed one in the same chunk", async () => {
    const malformed = SseStubServer.frame({ event: "listener_closed", data: "not json" });
    const server = await serve(async (socket) => {
      socket.write(STREAM_HEADER + webhookFrame("1") + malformed);
    });

    const seen: ListenerItem[] = [];
    const e = await rejection(
      (async () => {
        for await (const item of streamFor(server)) seen.push(item);
      })(),
    );

    expect(seen.map((item) => item.type)).toEqual(["webhook"]);
    expect((e as ManzaError).message).toMatch(/malformed frame/);
  });

  // Frames replayed on resume often share a chunk: a loop that stops on
  // one must not skip the rest when the stream is iterated again. As in
  // manza-ruby, a frame counts as seen once the loop asks for the next one,
  // so the frame it stopped on comes again too.
  test("a loop that stops mid-chunk gets the frame it stopped on, and every later one, on the next iteration", async () => {
    const server = await serve(
      async (socket) => {
        socket.write(STREAM_HEADER + webhookFrame("1") + webhookFrame("2", { id: "dlv_2" }));
        await new Promise<void>((resolve) => socket.once("close", () => resolve()));
      },
      SseStubServer.stream(webhookFrame("2", { id: "dlv_2" }), CLOSED_FRAME),
    );
    const stream = streamFor(server);

    const first: string[] = [];
    for await (const item of stream) {
      if (item instanceof ListenerEvent) first.push(item.id);
      if (first.length === 2) break;
    }
    const second = await collect(stream);

    expect(first).toEqual(["dlv_1", "dlv_2"]);
    expect(server.requests.map((r) => r["last-event-id"])).toEqual([undefined, "1"]);
    expect(second.map((item) => item.type)).toEqual(["webhook", "listener_closed"]);
  });

  test("reads the stream_url of the create response, as a body, a ManzaResponse or the URL itself", async () => {
    const revoked = SseStubServer.frame({
      event: "listener_closed",
      data: { id: "whl_1", reason: "revoked" },
    });
    const server = await serve(...Array.from({ length: 3 }, () => SseStubServer.stream(revoked)));
    const manza = clientFor(server);
    const response = new ManzaResponse(new Response(null, { status: 201 }), {
      stream_url: TOKEN_PATH,
    });

    const results: ListenerItem[][] = [];
    for (const listener of [{ stream_url: TOKEN_PATH }, response, TOKEN_PATH]) {
      results.push(await collect(manza.webhookListeners.stream(listener)));
    }

    for (const items of results) {
      expect(items).toEqual([new ListenerClosed({ id: "whl_1", reason: "revoked" })]);
    }
    expect(server.requests.map((r) => r.path)).toEqual([TOKEN_PATH, TOKEN_PATH, TOKEN_PATH]);
  });
});
