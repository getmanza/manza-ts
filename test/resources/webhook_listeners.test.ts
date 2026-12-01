// Mirror of spec/manza/resources/webhook_listeners_spec.rb.
//
// Listen sessions (beta). There is no list endpoint, so teardown cannot
// find a session: every example that opens one closes it in the same
// cassette. The stream itself is tested against a local socket in
// test/webhook_listener_stream.test.ts (this file runs an msw server,
// which refuses any unhandled request).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Manza, WebhookListeners } from "../../src/index.js";
import { startServer } from "../cassette-replay.js";
import { CASSETTE_BASE_URL, TEST_API_KEY } from "../fixture-ids.js";

const CASSETTES = ["webhook_listeners/create", "webhook_listeners/close"];

interface ListenerBody {
  id: string;
  events: string[];
  authorizer: boolean;
  expires_at: string;
  stream_url: string;
  signing_secret: string;
}

describe("WebhookListeners (cassette replay)", () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let manza: Manza;

  beforeAll(async () => {
    server = await startServer(CASSETTES);
    manza = new Manza({ apiKey: TEST_API_KEY, baseUrl: CASSETTE_BASE_URL });
  });

  afterAll(() => server?.close());

  test("#create opens a listen session with a stream URL and the key's listen secret", async () => {
    const response = await manza.webhookListeners.create({
      events: ["payment_link.paid"],
      authorizer: false,
    });

    try {
      expect(response.status).toBe(201);
      const body = response.body as ListenerBody;
      expect(typeof body.id).toBe("string");
      expect(body.events).toEqual(["payment_link.paid"]);
      expect(body.authorizer).toBe(false);
      expect(typeof body.expires_at).toBe("string");
      // Recording sees the real secret and token; the cassette holds placeholders.
      expect(typeof body.signing_secret).toBe("string");
      expect(body.stream_url).toMatch(/\/api\/webhook_listeners\/stream\/.+$/);
    } finally {
      await manza.webhookListeners.close((response.body as ListenerBody).id);
    }
  });

  test("#close closes the session", async () => {
    const created = await manza.webhookListeners.create();
    const id = (created.body as ListenerBody).id;

    const closed = await manza.webhookListeners.close(id);

    expect(closed.status).toBe(204);
  });
});

describe("WebhookListeners", () => {
  test("names the API key scope every listen call needs", () => {
    expect(WebhookListeners.SCOPE).toBe("webhook_listeners:write");
  });

  test("#create sends an empty events list (every event) and authorizer false by default", async () => {
    const bodies: string[] = [];
    const manza = new Manza({
      apiKey: "k",
      baseUrl: "https://staging.manza.example",
      fetch: (async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return new Response("{}", { status: 201, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    });

    await manza.webhookListeners.create();

    expect(bodies).toEqual([JSON.stringify({ events: [], authorizer: false })]);
  });
});
