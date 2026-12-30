import { region } from "./region.ts";
import type { Store } from "./store.ts";
import type { Effect, JsonObject } from "./types.ts";

/**
 * Practice services that behave like well-built outside APIs: they remember
 * idempotency keys, answer a repeat with the first answer, and refuse a late
 * call whose key was already reversed. Nothing here reaches the internet.
 */
export interface Action {
  id: string;
  service: string;
  title: string;
  writes: boolean;
  /** What reversing it is called. Null when it cannot be reversed. */
  undo: string | null;
  body: Record<string, string>;
  returns: string[];
  respond: (body: JsonObject, ref: string) => JsonObject;
}

const pct = (ref: string) => parseInt(ref.slice(0, 4), 36) % 100;

export const ACTIONS: Action[] = [
  { id: "orders.get", service: "Orders", title: "Look up an order", writes: false, undo: null, body: { order: "{{ trigger.order }}" }, returns: ["order", "status", "payment", "days_since_delivery"],
    respond: (b, r) => ({ order: b.order ?? null, status: "delivered", payment: `pay_${r}`, days_since_delivery: 3 + (pct(r) % 20) }) },
  { id: "payments.refund", service: "Payments", title: "Refund a payment", writes: true, undo: "Take the refund back", body: { payment: "", amount: "{{ trigger.amount }}" }, returns: ["refund", "amount", "state"],
    respond: (b, r) => ({ refund: `rf_${r}`, amount: b.amount ?? null, state: "sent" }) },
  { id: "payments.schedule", service: "Payments", title: "Schedule a payment", writes: true, undo: "Cancel the payment", body: { to: "", amount: "{{ trigger.amount }}" }, returns: ["payment", "amount", "state"],
    respond: (b, r) => ({ payment: `out_${r}`, amount: b.amount ?? null, state: "scheduled" }) },
  { id: "email.send", service: "Email", title: "Send an email", writes: true, undo: null, body: { to: "{{ trigger.email }}", subject: "", text: "" }, returns: ["message", "to"],
    respond: (b, r) => ({ message: `msg_${r}`, to: b.to ?? null }) },
  { id: "chat.post", service: "Team chat", title: "Post to a channel", writes: true, undo: "Delete the post", body: { channel: "#ops", text: "" }, returns: ["post", "channel"],
    respond: (b, r) => ({ post: `post_${r}`, channel: b.channel ?? null }) },
  { id: "company.lookup", service: "Company data", title: "Look up a company", writes: false, undo: null, body: { domain: "{{ trigger.domain }}" }, returns: ["domain", "employees", "industry"],
    respond: (b, r) => ({ domain: b.domain ?? null, employees: 40 + pct(r) * 6, industry: ["Logistics", "Retail", "Software", "Health"][pct(r) % 4]! }) },
  { id: "crm.deal", service: "CRM", title: "Create a deal", writes: true, undo: "Delete the deal", body: { company: "{{ trigger.company }}", owner: "" }, returns: ["deal", "owner"],
    respond: (b, r) => ({ deal: `deal_${r}`, owner: b.owner ?? null }) },
  { id: "crm.nurture", service: "CRM", title: "Add to a mailing list", writes: true, undo: "Remove from the list", body: { email: "{{ trigger.email }}", list: "newsletter" }, returns: ["member", "list"],
    respond: (b, r) => ({ member: `mem_${r}`, list: b.list ?? null }) },
  { id: "calendar.book", service: "Calendar", title: "Book a call", writes: true, undo: "Cancel the call", body: { with: "{{ trigger.email }}", owner: "" }, returns: ["event", "slot"],
    respond: (_b, r) => ({ event: `evt_${r}`, slot: `Tuesday ${9 + (pct(r) % 7)}:00 UTC` }) },
  { id: "purchase.find", service: "Purchasing", title: "Find a purchase order", writes: false, undo: null, body: { po: "" }, returns: ["po", "found", "amount", "supplier"],
    respond: (b) => ({ po: b.po ?? null, found: /^PO-\d{4}$/.test(String(b.po ?? "")), amount: 1840 * region.scale, supplier: "Northwind Print (sample)" }) },
  { id: "bills.create", service: "Accounting", title: "Create a bill", writes: true, undo: "Void the bill", body: { supplier: "", amount: "" }, returns: ["bill", "state"],
    respond: (_b, r) => ({ bill: `bill_${r}`, state: "draft" }) },
  { id: "ledger.post", service: "Accounting", title: "Post to the ledger", writes: true, undo: "Post a reversing entry", body: { bill: "", amount: "" }, returns: ["entry"],
    respond: (_b, r) => ({ entry: `je_${r}` }) },
  { id: "tickets.open", service: "Support desk", title: "Open a ticket", writes: true, undo: "Close the ticket", body: { title: "", detail: "" }, returns: ["ticket"],
    respond: (_b, r) => ({ ticket: `tk_${r}` }) },
];
export const findAction = (id: string) => ACTIONS.find((a) => a.id === id);

function refOf(key: string): string {
  let a = 2166136261;
  let b = 5381;
  for (const c of key) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = (Math.imul(b, 33) ^ c.charCodeAt(0)) | 0; }
  return ((a >>> 0).toString(36) + (b >>> 0).toString(36)).padStart(8, "0").slice(0, 8);
}

export interface ServiceCall { idempotencyKey: string; runId: string; stepId: string; action: string; body: JsonObject }
export interface ServiceReply { response: JsonObject; reused: boolean }
export class ServiceError extends Error {
  code: string;
  retryable: boolean;
  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export class Sandbox {
  private store: Store;
  private now: () => number;
  private changed: (e: Effect) => void;
  constructor(store: Store, now: () => number, changed: (e: Effect) => void = () => {}) {
    this.store = store;
    this.now = now;
    this.changed = changed;
  }
  private save(e: Effect) {
    this.store.put("effects", e.key, e);
    this.changed(e);
  }

  call(c: ServiceCall): ServiceReply {
    const action = findAction(c.action);
    if (!action) throw new ServiceError("UNKNOWN_ACTION", `There is no action called ${c.action}`, false);
    const seen = this.store.get<Effect>("effects", c.idempotencyKey);
    if (seen) {
      seen.calls++;
      this.save(seen);
      if (seen.state !== "applied") throw new ServiceError("REVERSED", "This request was already reversed", false);
      return { response: seen.response, reused: true };
    }
    const response = action.respond(c.body, refOf(c.idempotencyKey));
    this.save({ key: c.idempotencyKey, runId: c.runId, stepId: c.stepId, service: action.service, action: c.action, body: c.body, response, calls: 1, writes: action.writes, appliedAt: this.now(), state: "applied" });
    return { response, reused: false };
  }

  /** Reverses by the original key. Reversing something that never arrived blocks it from arriving later. */
  undo(c: ServiceCall): ServiceReply {
    const action = findAction(c.action);
    const seen = this.store.get<Effect>("effects", c.idempotencyKey);
    if (!seen) {
      this.save({ key: c.idempotencyKey, runId: c.runId, stepId: c.stepId, service: action?.service ?? "", action: c.action, body: c.body, response: {}, calls: 0, writes: true, appliedAt: this.now(), state: "never" });
      return { response: { reversed: true, note: "The first call never arrived. It is now blocked" }, reused: false };
    }
    const reused = seen.state !== "applied";
    if (seen.state === "applied") { seen.state = "undone"; this.save(seen); }
    return { response: { reversed: true, note: action?.undo ?? "Reversed" }, reused };
  }
}
