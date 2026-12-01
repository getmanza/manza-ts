// Mirrors lib/manza/resources/webhook_deliveries.rb (method names follow
// manza-go's WebhookDeliveries).
//
// The deliveries of webhooks to an endpoint, and their retries. A row
// carries `id`, `endpoint_id`, `event_type`, `event_id` (null when the
// payload has none), `status`, `attempts`, `max_attempts`,
// `response_code`, `response_time_ms`, `next_attempt_at` (pending only),
// `last_attempted_at`, `completed_at` and `created_at`.

import type { Page } from "../page.js";
import type { ManzaResponse } from "../response.js";
import { type ListParams, ResourceBase } from "./base.js";

export interface WebhookDeliveryListParams extends ListParams {
  // failed, pending or succeeded (WebhookDeliveries.STATUSES).
  status?: string;
}

export class WebhookDeliveries extends ResourceBase {
  // Delivery `status` values.
  static readonly STATUSES = ["pending", "succeeded", "failed"] as const;

  // GET /api/webhook_endpoints/:endpoint_id/deliveries
  //
  // `status`: failed, pending or succeeded; any other rejects with
  // ManzaValidationError (400, `param` "status"). A deleted endpoint
  // rejects with ManzaNotFoundError. Needs `webhook_endpoints:read`.
  list(endpointId: string, params: WebhookDeliveryListParams = {}): Promise<Page<unknown>> {
    const { limit, cursor, status } = params;
    return this.listPage(
      this.encodePath("api/webhook_endpoints", endpointId, "deliveries"),
      { status },
      { limit, cursor },
    );
  }

  // GET /api/webhook_deliveries/:id
  //
  // The row plus `payload` (the JSON sent; null for a
  // `payment.authorization_requested` delivery unless the key holds
  // `transfers:authorize`) and `response_body`.
  get(id: string): Promise<ManzaResponse> {
    return this.httpGet(this.encodePath("api/webhook_deliveries", id));
  }

  // POST /api/webhook_deliveries/:id/retry
  //
  // Queues one more attempt of a failed delivery: 202
  // `{delivery_id, status: "queued"}`. A delivery that is not failed, whose
  // endpoint is disabled, or whose transfer-authorization challenge can no
  // longer be answered rejects with ManzaValidationError, `type`
  // "state_error", the reason in its message. Needs
  // `webhook_endpoints:write`.
  retry(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/webhook_deliveries", id, "retry"));
  }
}
