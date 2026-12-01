// Mirrors lib/manza/resources/webhook_endpoints.rb.

import type { Page } from "../page.js";
import type { ManzaResponse } from "../response.js";
import { type ListParams, ResourceBase } from "./base.js";

export interface WebhookEndpointCreateParams {
  url: string;
  events: string[];
  description?: string;
}

export class WebhookEndpoints extends ResourceBase {
  list(params: ListParams = {}): Promise<Page<unknown>> {
    const { limit, cursor } = params;
    return this.listPage("api/webhook_endpoints", {}, { limit, cursor });
  }

  get(id: string): Promise<ManzaResponse> {
    return this.httpGet(this.encodePath("api/webhook_endpoints", id));
  }

  create(params: WebhookEndpointCreateParams): Promise<ManzaResponse> {
    return this.httpPost("api/webhook_endpoints", params);
  }

  update(id: string, attributes: Record<string, unknown>): Promise<ManzaResponse> {
    return this.httpPatch(this.encodePath("api/webhook_endpoints", id), attributes);
  }

  delete(id: string): Promise<ManzaResponse> {
    return this.httpDelete(this.encodePath("api/webhook_endpoints", id));
  }

  test(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/webhook_endpoints", id, "test"));
  }

  regenerateSecret(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/webhook_endpoints", id, "regenerate_secret"));
  }

  enable(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/webhook_endpoints", id, "enable"));
  }

  // POST /api/webhook_endpoints/:id/retry_failed
  //
  // Queues the endpoint's failed deliveries of the last 7 days again (at
  // most 500): 202 `{status: "queued", count}`. A disabled endpoint
  // rejects with ManzaValidationError, `type` "state_error". One delivery:
  // WebhookDeliveries#retry.
  retryFailed(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/webhook_endpoints", id, "retry_failed"));
  }

  disable(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/webhook_endpoints", id, "disable"));
  }
}
