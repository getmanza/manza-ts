// Mirrors lib/manza/resources/invoices.rb.

import type { Page } from "../page.js";
import type { ManzaResponse } from "../response.js";
import { type ListParams, ResourceBase } from "./base.js";

export interface InvoiceListParams extends ListParams {
  // draft, pending_approval, declined, approved, sent, paid, overdue or
  // cancelled.
  status?: string;
  customer_id?: string;
}

export class Invoices extends ResourceBase {
  list(params: InvoiceListParams = {}): Promise<Page<unknown>> {
    const { limit, cursor, ...rest } = params;
    return this.listPage("api/invoices", rest, { limit, cursor });
  }

  get(id: string): Promise<ManzaResponse> {
    return this.httpGet(this.encodePath("api/invoices", id));
  }

  // POST /api/invoices
  //
  // Required: customer_id, account_id (the entity's account the invoice
  // is paid into, from Accounts#list; without one the API answers 422
  // `state_error`, and an account that is not the entity's 422 with
  // `param` "account_id"), issue_date, due_date and items. Optional:
  // currency_code, reference, notes, payment_terms, send_to_email,
  // discounts, delivery_date (MA only) and generate_payment_link.
  //
  // `generate_payment_link: true` asks for a card payment link, made
  // from the invoice's account when the invoice is approved; it needs
  // the `payment_links:write` scope and is taken only while payment
  // links are enabled for the entity. A boolean, null (no link) or the
  // strings "true", "false", "1" and "0" are taken; any other value
  // rejects with ManzaValidationError (400) and nothing is created. It
  // replaces the removed createPaymentLink.
  //
  // The response carries `generate_payment_link`, the embedded
  // `account` (`id`, `name`, `currency_code`, and `rib` in Morocco or
  // `account_number` in South Africa) and `payment_link` once one
  // exists. A plan that caps invoices rejects with
  // ManzaPlanLimitReachedError. A `reference` over 64 characters rejects
  // with ManzaValidationError (`param` "reference").
  //
  // A key holding `invoices:auto_approve` gets the invoice `approved` at
  // once; with a `send_to_email` it is also sent (`sent`, `sent_at` set),
  // without one it stays `approved` with `sent_at` null.
  create(attributes: Record<string, unknown>): Promise<ManzaResponse> {
    return this.httpPost("api/invoices", attributes);
  }

  // PATCH /api/invoices/:id
  //
  // Takes the create fields, account_id and generate_payment_link
  // included (the same scope and entity rule apply), on an invoice that
  // is still editable.
  update(id: string, attributes: Record<string, unknown>): Promise<ManzaResponse> {
    return this.httpPatch(this.encodePath("api/invoices", id), attributes);
  }

  // DELETE /api/invoices/:id
  //
  // Only a `draft`, `pending_approval` or `declined` invoice that has no
  // number yet; any other rejects with ManzaValidationError
  // (`state_error`).
  delete(id: string): Promise<ManzaResponse> {
    return this.httpDelete(this.encodePath("api/invoices", id));
  }

  // POST /api/invoices/:id/send
  //
  // Emails an `approved` or `overdue` invoice (an overdue one stays
  // `overdue` and gets `sent_at`). An invoice without a usable
  // `send_to_email` rejects with ManzaValidationError (422, `param`
  // "send_to_email") and is left as it was. The address can be set only
  // while the invoice is editable (draft, pending_approval or declined: on
  // create or update); an approved or overdue one without it can only be
  // marked as paid or cancelled.
  send(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/invoices", id, "send"));
  }

  // POST /api/invoices/:id/mark_as_paid
  //
  // Takes a `sent`, `overdue` or unsent `approved` invoice. A credit note
  // rejects with ManzaValidationError (`state_error`).
  markAsPaid(id: string, attributes: Record<string, unknown> = {}): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/invoices", id, "mark_as_paid"), attributes);
  }

  cancel(id: string): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/invoices", id, "cancel"));
  }

  // POST /api/invoices/:id/credit_note
  //
  // A credit note's `due_date` is always null (an update that sets one
  // rejects with ManzaValidationError), and its `status` is one of draft,
  // pending_approval, declined, approved, sent or cancelled. Cancelling one
  // in `pending_approval` rejects with ManzaValidationError (`state_error`).
  creditNote(id: string, attributes: Record<string, unknown> = {}): Promise<ManzaResponse> {
    return this.httpPost(this.encodePath("api/invoices", id, "credit_note"), attributes);
  }
}
