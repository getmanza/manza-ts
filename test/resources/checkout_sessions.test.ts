// Mirror of spec/manza/resources/checkout_sessions_spec.rb.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Manza } from "../../src/index.js";
import { startServer } from "../cassette-replay.js";
import { CASSETTE_BASE_URL, FIXTURE_IDS, TEST_API_KEY } from "../fixture-ids.js";

const CASSETTES = ["checkout_sessions/create", "checkout_sessions/get"];

describe("CheckoutSessions (cassette replay)", () => {
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let manza: Manza;

  beforeAll(async () => {
    server = await startServer(CASSETTES);
    manza = new Manza({ apiKey: TEST_API_KEY, baseUrl: CASSETTE_BASE_URL });
  });

  afterAll(() => server?.close());

  test("#create creates a checkout session", async () => {
    const response = await manza.checkoutSessions.create({
      account_id: FIXTURE_IDS.MANZA_FIXTURE_ACCOUNT_ID,
      amount: "100.00",
      success_url: "https://example.com/zazu-fixture-success?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: "https://example.com/zazu-fixture-cancel",
      description: "Created by zazu-ruby fixture spec",
      customer_email: "fixture@example.com",
      metadata: { order_id: "ORD-FIXTURE" },
    });
    expect(response.status).toBe(201);
    expect(typeof (response.body as { id: unknown }).id).toBe("string");
    expect((response.body as { status: unknown }).status).toBe("open");
  });

  test("#get returns a single checkout session", async () => {
    const response = await manza.checkoutSessions.get(
      FIXTURE_IDS.MANZA_FIXTURE_CHECKOUT_SESSION_ID,
    );
    expect(typeof (response.body as { id: unknown }).id).toBe("string");
    expect(typeof (response.body as { status: unknown }).status).toBe("string");
  });

  // Read-only, so it shares the get cassette. The fixture session is never
  // paid: its `transaction`, and so `transaction.reversals`, is null.
  test("#get passes reversed_amount through", async () => {
    const response = await manza.checkoutSessions.get(
      FIXTURE_IDS.MANZA_FIXTURE_CHECKOUT_SESSION_ID,
    );
    expect(typeof (response.body as { reversed_amount: unknown }).reversed_amount).toBe("string");
  });
});
