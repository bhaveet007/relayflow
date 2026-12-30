import { region } from "./region.ts";
import type { Engine } from "./engine.ts";
import { makeStep } from "./graph.ts";
import type { Definition, EdgeDef, Port, StepConfigs, StepDef, StepKind } from "./types.ts";

const COL = 288;
const ROW = 120;
function step<K extends StepKind>(kind: K, id: string, name: string, col: number, row: number, config: Partial<StepConfigs[K]>, more: Partial<Pick<StepDef, "timeoutMs" | "retry">> = {}): StepDef {
  const s = makeStep(kind, id, col * COL, row * ROW);
  return { ...s, name, ...more, config: { ...s.config, ...config } } as StepDef;
}
/** Sample prices, in the size and currency of the visitor's country. */
const sum = (n: number) => n * region.scale;
const sign = region.symbol;
const link = (from: string, to: string, port: Port = "out"): EdgeDef => ({ id: `${from}.${port}-${to}`, from, port, to });
const call = (action: string, body: Record<string, string>, undo = false): Partial<StepConfigs["http"]> => ({ target: "sandbox", action, body, undo });

const refund: Definition = {
  onFailure: "park",
  aiLimitMicros: 20000,
  steps: [
    step("trigger", "start", "Refund requested", 0, 0, { via: "webhook", sample: { order: "SO-48213", name: "Dana Whitlock", email: "dana@example.com", amount: sum(129), message: "The lamp arrived with a cracked base and the shade is broken. I would like my money back please." } }),
    step("http", "order", "Look up the order", 1, 0, call("orders.get", { order: "{{ trigger.order }}" })),
    step("ai", "reason", "Sort the reason", 2, 0, { task: "classify", instructions: "Read the customer's message and pick the reason for the refund.", input: "{{ trigger.message }}", labels: [{ name: "damaged", hints: "broken, crack, damaged, faulty, scratched" }, { name: "late", hints: "late, never arrived, still waiting, delay" }, { name: "changed_mind", hints: "changed my mind, no longer, do not want" }, { name: "unclear", hints: "" }] }),
    step("condition", "small", "Small and clear?", 3, 0, { expression: `trigger.amount <= ${sum(50)} && steps.reason.label != "unclear"` }),
    step("approval", "review", "Approve refund", 1, 2, { question: "Refund this customer?", details: { Customer: "{{ trigger.name }}", Amount: `${sign}{{ trigger.amount }}`, Reason: "{{ steps.reason.label }}", Message: "{{ trigger.message }}" } }),
    step("http", "refund", "Send the refund", 2, 2, call("payments.refund", { payment: "{{ steps.order.payment }}", amount: "{{ trigger.amount }}" }, true), { timeoutMs: 5000 }),
    step("http", "tell", "Tell the customer", 3, 2, call("email.send", { to: "{{ trigger.email }}", subject: "Your refund for {{ trigger.order }}", text: `Hi {{ trigger.name }}, we have refunded ${sign}{{ trigger.amount }}. Reference {{ steps.refund.refund }}.` })),
    step("http", "decline", "Send a kind no", 2, 3, call("email.send", { to: "{{ trigger.email }}", subject: "About your request for {{ trigger.order }}", text: "Hi {{ trigger.name }}, we could not approve this refund. {{ steps.review.comment }}" })),
  ],
  edges: [link("start", "order"), link("order", "reason"), link("reason", "small"), link("small", "refund", "yes"), link("small", "review", "no"), link("review", "refund", "yes"), link("review", "decline", "no"), link("refund", "tell")],
};

const lead: Definition = {
  onFailure: "park",
  aiLimitMicros: 20000,
  steps: [
    step("trigger", "start", "Form submitted", 0, 0.5, { via: "form", sample: { name: "Priya Raman", email: "priya@example.com", company: "Harbour Freight Co (sample)", domain: "harbour.example.com", message: "We need a demo this month. Budget is approved for 200 seats." } }),
    step("http", "company", "Look up the company", 1, 0, call("company.lookup", { domain: "{{ trigger.domain }}" })),
    step("ai", "intent", "Read the intent", 1, 1, { task: "classify", instructions: "Decide how ready this person is to buy.", input: "{{ trigger.message }}", labels: [{ name: "ready", hints: "demo, budget, pricing, this month, seats, quote" }, { name: "curious", hints: "learn, newsletter, just looking, someday" }, { name: "other", hints: "job, partnership" }] }),
    step("transform", "score", "Score the lead", 2, 0.5, { fields: { score: "min(steps.company.employees / 5, 50) + when(steps.intent.label == 'ready', 50, 10)", owner: "when(steps.company.employees > 250, 'enterprise team', 'growth team')" } }),
    step("condition", "hot", "Worth a call?", 3, 0.5, { expression: "steps.score.score >= 55" }),
    step("http", "deal", "Create the deal", 2, 2.6, call("crm.deal", { company: "{{ trigger.company }}", owner: "{{ steps.score.owner }}" }, true)),
    step("http", "book", "Book a call", 3, 2.6, call("calendar.book", { with: "{{ trigger.email }}", owner: "{{ steps.score.owner }}" }, true)),
    step("http", "alert", "Alert the team", 3, 3.6, call("chat.post", { channel: "#sales", text: "{{ trigger.name }} from {{ trigger.company }} scored {{ round(steps.score.score) }}" }, true)),
    step("delay", "pause", "Wait a moment", 0, 2.6, { ms: 5000 }),
    step("http", "nurture", "Add to the newsletter", 1, 2.6, call("crm.nurture", { email: "{{ trigger.email }}", list: "newsletter" }, true)),
  ],
  edges: [link("start", "company"), link("start", "intent"), link("company", "score"), link("intent", "score"), link("score", "hot"), link("hot", "deal", "yes"), link("deal", "book"), link("deal", "alert"), link("hot", "pause", "no"), link("pause", "nurture")],
};

const invoice: Definition = {
  onFailure: "undo",
  aiLimitMicros: 20000,
  steps: [
    step("trigger", "start", "Invoice email", 0, 0, { via: "email", sample: { from: "accounts@example.com", text: `Hello, please find our invoice.\nInvoice number: INV-2207\nPurchase order: PO-7741\nTotal due: ${sign}${sum(1840).toLocaleString(region.locale, { minimumFractionDigits: region.digits })}\nDue date: 2027-01-28` } }),
    step("ai", "read", "Read the invoice", 1, 0, { task: "extract", instructions: "Pull these fields out of the email.", input: "{{ trigger.text }}", labels: [], fields: [{ name: "invoice_number", type: "text" }, { name: "purchase_order", type: "text" }, { name: "total", type: "number" }, { name: "due_date", type: "date" }] }),
    step("http", "po", "Find the order", 2, 0, call("purchase.find", { po: "{{ steps.read.purchase_order }}" })),
    step("condition", "match", "Amounts match?", 3, 0, { expression: "steps.po.found && abs(steps.po.amount - steps.read.total) < 0.01" }),
    step("http", "bill", "Create the bill", 1, 2, call("bills.create", { supplier: "{{ steps.po.supplier }}", amount: "{{ steps.read.total }}" }, true)),
    step("http", "pay", "Schedule the payment", 2, 2, call("payments.schedule", { to: "{{ steps.po.supplier }}", amount: "{{ steps.read.total }}" }, true)),
    step("http", "post", "Post to the ledger", 3, 2, call("ledger.post", { bill: "{{ steps.bill.bill }}", amount: "{{ steps.read.total }}" }, true), { retry: { maxAttempts: 2, baseMs: 1000, factor: 2, maxMs: 10000 } }),
    step("http", "query", "Ask a person", 0, 2, call("tickets.open", { title: "Check {{ steps.read.invoice_number }}", detail: "The invoice says {{ steps.read.total }} and the order says {{ steps.po.amount }}" })),
  ],
  edges: [link("start", "read"), link("read", "po"), link("po", "match"), link("match", "bill", "yes"), link("bill", "pay"), link("pay", "post"), link("match", "query", "no")],
};

export const SAMPLES = [
  { id: "refund-triage", name: "Refund triage", summary: "Small, clear refunds go straight out. The rest wait for a person.", draft: refund },
  { id: "lead-routing", name: "New-lead routing", summary: "Looks up the company and reads the message side by side, then scores the lead.", draft: lead },
  { id: "invoice-intake", name: "Invoice intake", summary: "Reads an invoice, matches it and pays it. If a step fails, finished steps are undone.", draft: invoice },
];

export function seedSamples(e: Engine) {
  for (const s of SAMPLES) {
    e.createWorkflow({ ...s, draft: structuredClone(s.draft), sample: true });
    e.publish(s.id, "Sample data", "First version");
  }
}

/** A few real runs, so nobody starts with an empty screen. */
export function seedRuns(e: Engine) {
  const go = (workflowId: string, input?: Parameters<Engine["startRun"]>[0]["input"]) => e.startRun({ workflowId, trigger: "sample", by: "Sample data", ...(input ? { input } : {}) });
  go("lead-routing");
  const stuck = go("refund-triage", { order: "SO-47790", name: "Marcus Oyelaran", email: "marcus@example.com", amount: sum(34), message: "Still waiting, the parcel never arrived." });
  e.setFault(stuck.id, "tell", "fail", true);
  go("refund-triage", { order: "SO-48102", name: "Lena Fischer", email: "lena@example.com", amount: sum(212), message: "The chair leg is broken and the seat is scratched." });
}
