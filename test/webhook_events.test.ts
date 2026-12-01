// The names a caller matches webhook payloads and listen sessions against.

import { describe, expect, test } from "bun:test";
import { Reversal, WebhookDeliveries, WebhookEvents } from "../src/index.js";

describe("WebhookEvents", () => {
  test("names the six reversal events by their wire names", () => {
    expect(Object.values(WebhookEvents).sort()).toEqual([
      "checkout_session.charged_back",
      "checkout_session.dispute_opened",
      "checkout_session.refunded",
      "payment_link.charged_back",
      "payment_link.dispute_opened",
      "payment_link.refunded",
    ]);
    expect(WebhookEvents.PAYMENT_LINK_REFUNDED).toBe("payment_link.refunded");
    expect(WebhookEvents.CHECKOUT_SESSION_DISPUTE_OPENED).toBe("checkout_session.dispute_opened");
  });
});

describe("Reversal", () => {
  test("names the kind, status and resolution values known today", () => {
    expect(Reversal).toEqual({
      KIND_REFUND: "refund",
      KIND_CHARGEBACK: "chargeback",
      STATUS_PENDING: "pending",
      STATUS_COMPLETED: "completed",
      STATUS_CANCELLED: "cancelled",
      RESOLUTION_WON: "won",
    });
  });
});

describe("WebhookDeliveries.STATUSES", () => {
  test("lists the delivery statuses the list filter takes", () => {
    expect([...WebhookDeliveries.STATUSES].sort()).toEqual(["failed", "pending", "succeeded"]);
  });
});
