// Mirror of spec/manza/resources/webhook_deliveries_spec.rb.
//
// The seed sends a test ping to MANZA_FIXTURE_WEBHOOK_ID (an example.com
// URL) and keeps its delivery id. A delivery fails only after its last
// retry, about 28h later, so at record time it is pending or succeeded: the
// retry cassette records the refusal, not the 202.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Manza, ManzaValidationError, Page } from "../../src/index.js";
import { startServer } from "../cassette-replay.js";
import { CASSETTE_BASE_URL, FIXTURE_IDS, TEST_API_KEY } from "../fixture-ids.js";

const CASSETTES = [
  "webhook_deliveries/list",
  "webhook_deliveries/list_invalid_status",
  "webhook_deliveries/get",
  "webhook_deliveries/retry_not_failed",
];

interface DeliveryBody {
  id: string;
  endpoint_id: string;
  event_type: string;
  status: string;
  attempts: number;
  max_attempts: number;
}

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
};

describe("WebhookDeliveries (cassette replay)", () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let manza: Manza;

  beforeAll(async () => {
    server = await startServer(CASSETTES);
    manza = new Manza({ apiKey: TEST_API_KEY, baseUrl: CASSETTE_BASE_URL });
  });

  afterAll(() => server?.close());

  test("#list returns a Page of the endpoint's deliveries", async () => {
    const page = await manza.webhookDeliveries.list(FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_ID, {
      limit: 10,
    });

    expect(page).toBeInstanceOf(Page);
    const delivery = (page.data as DeliveryBody[]).find(
      (d) => d.id === FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_DELIVERY_ID,
    );
    expect(delivery).toBeDefined();
    expect(delivery?.endpoint_id).toBe(FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_ID);
    expect(typeof delivery?.event_type).toBe("string");
    expect(typeof delivery?.status).toBe("string");
    expect(Number.isInteger(delivery?.attempts)).toBe(true);
    expect(Number.isInteger(delivery?.max_attempts)).toBe(true);
    expect(delivery).not.toHaveProperty("payload");
  });

  test("#list with an unknown status rejects with param status", async () => {
    const e = await rejection(
      manza.webhookDeliveries.list(FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_ID, { status: "bounced" }),
    );

    expect(e).toBeInstanceOf(ManzaValidationError);
    const error = e as ManzaValidationError;
    expect(error.status).toBe(400);
    expect(error.param).toBe("status");
  });

  test("#get returns the delivery with its payload and response body", async () => {
    const response = await manza.webhookDeliveries.get(
      FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_DELIVERY_ID,
    );

    const body = response.body as { id: string; payload: unknown };
    expect(body.id).toBe(FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_DELIVERY_ID);
    expect(typeof body.payload).toBe("object");
    expect(body.payload).not.toBeNull();
    expect(body).toHaveProperty("response_body");
  });

  test("#retry on a delivery that has not failed rejects with type state_error", async () => {
    const e = await rejection(
      manza.webhookDeliveries.retry(FIXTURE_IDS.MANZA_FIXTURE_WEBHOOK_DELIVERY_ID),
    );

    expect(e).toBeInstanceOf(ManzaValidationError);
    const error = e as ManzaValidationError;
    expect(error.status).toBe(422);
    expect(error.type).toBe("state_error");
    expect(error.message).toBe("Only failed deliveries can be retried");
  });
});

// A failed delivery cannot be recorded (see above); the request shape and
// the 202 body follow getmanza/app spec/requests/api/webhook_deliveries_spec.rb.
// Answered through the client's `fetch` option, like client.test.ts.
describe("WebhookDeliveries#retry", () => {
  test("posts to the delivery's retry path and returns the queued answer", async () => {
    const seen: { method: string; url: string }[] = [];
    const manza = new Manza({
      apiKey: "k",
      baseUrl: "https://staging.manza.example",
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ method: String(init.method), url: String(url) });
        return new Response(JSON.stringify({ delivery_id: "dlv 1", status: "queued" }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });

    const response = await manza.webhookDeliveries.retry("dlv 1");

    expect(seen).toEqual([
      { method: "POST", url: "https://staging.manza.example/api/webhook_deliveries/dlv%201/retry" },
    ]);
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ delivery_id: "dlv 1", status: "queued" });
  });
});
