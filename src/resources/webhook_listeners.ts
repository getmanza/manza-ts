// Mirrors lib/manza/resources/webhook_listeners.rb.
//
// Listen sessions (beta): a copy of the entity's webhook events (and, with
// `authorizer: true`, its transfer-authorization challenges) streamed to a
// local tool over server-sent events, with no public endpoint. The server
// sends bodies unsigned: sign each one when you forward it, with the
// session's `signing_secret` (Webhook.sign).
//
//   const listener = (await manza.webhookListeners.create({ events: ["payment_link.paid"] })).body;
//   for await (const item of manza.webhookListeners.stream(listener)) {
//     if (item instanceof ListenerEvent) {
//       // POST item.body to the local server, signed with listener.signing_secret
//     }
//   }
//   await manza.webhookListeners.close(listener.id);
//
// Needs the `webhook_listeners:write` scope. Beta: the API may change this
// surface in a minor release.

import { ManzaResponse } from "../response.js";
import {
  WebhookListenerStream,
  type WebhookListenerStreamOptions,
} from "../webhook_listener_stream.js";
import { ResourceBase } from "./base.js";

export interface WebhookListenerCreateParams {
  // Event names to receive; empty (the default) means every subscribable
  // event (WebhookEvents names some).
  events?: string[];
  // Also mirror each `payment.authorization_requested` challenge; needs
  // `transfers:authorize` on the same key.
  authorizer?: boolean;
}

// What `stream` reads the stream URL from: the create response, its body,
// or the `stream_url` itself.
export type WebhookListenerSource = ManzaResponse | { stream_url?: unknown } | string;

export class WebhookListeners extends ResourceBase {
  // The API key scope every listen call needs.
  static readonly SCOPE = "webhook_listeners:write";

  // POST /api/webhook_listeners
  //
  // 201 `{id, events, authorizer, expires_at, stream_url, signing_secret}`.
  // The session lasts 12 hours; `signing_secret` is the key's listen
  // secret, the same on every session of that key. An unknown event or a
  // tenth open session rejects with ManzaValidationError (`param`
  // "events"), more than 10 creates a minute ManzaRateLimitError, and a
  // missing scope ManzaForbiddenError (`insufficient_scope`).
  create(params: WebhookListenerCreateParams = {}): Promise<ManzaResponse> {
    return this.httpPost("api/webhook_listeners", {
      events: params.events ?? [],
      authorizer: params.authorizer ?? false,
    });
  }

  // DELETE /api/webhook_listeners/:id
  //
  // Closes the session (204); an open stream gets a final
  // `listener_closed` frame. Another key's session rejects with
  // ManzaNotFoundError.
  close(id: string): Promise<ManzaResponse> {
    return this.httpDelete(this.encodePath("api/webhook_listeners", id));
  }

  // GET {stream_url}: an async iterable over the session's server-sent
  // event stream. It yields a ListenerEvent per webhook (its `body` the
  // exact JSON text to forward), then a ListenerClosed when the session is
  // closed, revoked or its key changed, which ends the stream.
  //
  // `lastEventId` resumes after a ListenerEvent's `streamId` seen earlier
  // (the server keeps about 5 minutes of frames); `signal` stops it.
  //
  // A dropped connection is reopened with `Last-Event-ID`, backing off from
  // 0.5s to 10s (at least a 429's `Retry-After`), so no frame the server
  // still keeps is lost or repeated. It rejects, ending the stream, with:
  // - the ManzaError subclass for the status of a refused connect:
  //   ManzaForbiddenError for a 403 (how the API refuses a connect, a
  //   reconnect to an expired or closed session included: create a new
  //   one), ManzaNotFoundError for a 404, ManzaAuthenticationError for a
  //   401, and on the first connect also ManzaRateLimitError (429) or
  //   ManzaServerError (5xx); a 3xx (never followed) rejects with a plain
  //   ManzaError;
  // - ManzaConnectionError when the first connect fails;
  // - ManzaError for a 2xx that is not `text/event-stream`, a webhook frame
  //   without a non-empty `id`, `event_type`, `event_id` and `body`, or a
  //   `listener_closed` frame whose data is not a JSON object;
  // - ManzaArgumentError when `stream_url` is blank or has no path;
  // - the signal's reason once `signal` aborts.
  // The stream is always read on the client's base URL: an absolute
  // `stream_url` gives only its path and query, so the API key never leaves
  // the API host (staging answers with a legacy host). A 429, a 5xx or a
  // transport error after the stream first opened is retried. Breaking out
  // of the loop closes the connection.
  stream(
    listener: WebhookListenerSource,
    options: WebhookListenerStreamOptions = {},
  ): WebhookListenerStream {
    return new WebhookListenerStream(this.client, streamUrlOf(listener), options);
  }
}

function streamUrlOf(listener: WebhookListenerSource): string {
  const source = listener instanceof ManzaResponse ? listener.body : listener;
  if (typeof source === "string") return source;
  if (source && typeof source === "object") {
    const url = (source as { stream_url?: unknown }).stream_url;
    return typeof url === "string" ? url : "";
  }
  return "";
}
