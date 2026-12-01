// The names a caller matches webhook payloads and listen sessions against.

import { describe, expect, test } from "bun:test";
import { Reversal, WebhookDeliveries, WebhookEvents } from "../src/index.js";

describe("WebhookEvents", () => {
  test("names the six reversal events by their wire names", () => {
    expect(WebhookEvents).toEqual({
      PAYMENT_LINK_REFUNDED: "payment_link.refunded",
      PAYMENT_LINK_CHARGED_BACK: "payment_link.charged_back",
      PAYMENT_LINK_DISPUTE_OPENED: "payment_link.dispute_opened",
      CHECKOUT_SESSION_REFUNDED: "checkout_session.refunded",
      CHECKOUT_SESSION_CHARGED_BACK: "checkout_session.charged_back",
      CHECKOUT_SESSION_DISPUTE_OPENED: "checkout_session.dispute_opened",
    });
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
