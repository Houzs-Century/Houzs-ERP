/** One fixed answer per kind of reading, in the shape the app's parser reads. No file is read, and each says it is a demo. */
export const DEMO = "Demo answer";
const SUPPLIER = `${DEMO} Supplier`;

const today = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);

type Ask = { text: string };

function translations({ text }: Ask): unknown {
  const at = text.indexOf("target languages:\n\n");
  let notice = { title: "", body: "" };
  try {
    notice = JSON.parse(text.slice(at + "target languages:\n\n".length)) as typeof notice;
  } catch {
    notice = { title: "", body: "" };
  }
  const one = { title: `[${DEMO}] ${notice.title}`, body: notice.body };
  return { en: one, ms: one, zh: one, bn: one };
}

/** The values the app's own prompt allows under one heading, in its order. */
function allowed({ text }: Ask, heading: string): string[] {
  const block = text.split(`=== ${heading} (`)[1]?.split("\n\n")[0] ?? "";
  // The first row is the rest of the heading line.
  return block.split("\n").slice(1).filter((row) => row.includes(" | ")).map((row) => row.split(" | ")[0]!);
}

/** The payment row has no notes box: the label goes in the approval code, which the screen shows. */
function paymentReceipt(ask: Ask): unknown {
  const reason = `${DEMO}: nothing was read from the picture.`;
  const match = (value: string | undefined) => (value ? { value, confidence: 0.5, reason } : null);
  const methods = allowed(ask, "PAYMENT METHODS");
  const method = methods.find((m) => m === "Merchant") ?? methods[0];
  return {
    paymentMethodMatch: match(method),
    bankMatch: method === "Merchant" ? match(allowed(ask, "MERCHANT BANKS")[0]) : null,
    onlineTypeMatch: null,
    installmentPlanMatch: null,
    approvalCode: DEMO.toUpperCase(),
    amountRm: 100,
    paidAt: today(),
  };
}

/** `marker` is a phrase of the prompt the app sends; `answer` is the JSON (or text) its parser expects back. */
export const AI_ANSWERS: ReadonlyArray<{ kind: string; marker: string; answer: (ask: Ask) => unknown }> = [
  {
    kind: "sales order learning",
    marker: "You are reviewing extraction sessions",
    answer: () => `GENERAL:\n- ${DEMO}: nothing was learnt, this is a demonstration copy.`,
  },
  {
    kind: "sales order slip",
    marker: "HANDWRITTEN showroom sale-order slips",
    answer: () => ({
      customerName: `${DEMO} Customer`,
      phones: ["000-0000000"],
      deliveryDate: today(),
      totalRm: 1200,
      lines: [{ rawText: `${DEMO}: sample bedframe, queen`, qtyGuess: 1, priceRmGuess: 1200 }],
      images: [],
      payments: [],
    }),
  },
  {
    kind: "goods received",
    marker: "supplier DELIVERY ORDER documents",
    answer: () => ({
      supplierName: SUPPLIER, poNo: null, doNo: "DEMO-DO-1", deliveryDate: today(),
      lines: [{ itemCode: "DEMO-ITEM", barcode: null, description: `${DEMO}: sample item`, qty: 1, poNo: null, rack: null }],
    }),
  },
  {
    kind: "supplier invoice",
    marker: "SUPPLIER INVOICE (a printed bill",
    answer: () => ({
      supplierName: SUPPLIER, supplierCode: null, invoiceNumber: "DEMO-INV-1", invoiceDate: today(), poNo: null,
      doNo: null, salesTax: 0, totalAmount: 100,
      lines: [{ itemCode: "DEMO-ITEM", articleNo: null, description: `${DEMO}: sample item`, qty: 1, unitPrice: 100, salesTax: null, lineTotal: 100 }],
    }),
  },
  {
    kind: "supplier invoice item match",
    marker: "A supplier invoice prints its own product codes",
    answer: () => ({ matches: [] }),
  },
  {
    kind: "document split",
    marker: "may bundle several separate supplier documents",
    answer: () => ({ chunks: [] }),
  },
  {
    kind: "stock take sheet",
    marker: "printed STOCK TAKE count sheet",
    answer: () => ({ takeNo: null, rows: [{ no: 1, itemCode: DEMO, counted: 1, rack: null, unclear: true }] }),
  },
  {
    kind: "payment receipt",
    marker: "CARD-TERMINAL / payment receipt",
    answer: paymentReceipt,
  },
  {
    kind: "workshop bill",
    marker: "workshop documents for a lorry fleet",
    answer: () => ({
      docKind: "INVOICE", docNo: "DEMO-WS-1", docDate: today(), workshopName: `${DEMO} Workshop`, totalRm: 80,
      lines: [{ section: "LABOUR", lineNo: 1, description: `${DEMO}: sample service`, qty: 1, unitPriceRm: 80, amountRm: 80 }],
      warnings: [`${DEMO}: nothing was read from the file.`], confidence: 0.5,
    }),
  },
  {
    kind: "incoming bill",
    marker: "ONE incoming bill/invoice",
    answer: () => ({
      vendorName: SUPPLIER, documentKind: "invoice", invoiceNumber: "DEMO-BILL-1", invoiceDate: today(), currency: "MYR",
      totalRm: 100, lines: [{ description: `${DEMO}: sample charge`, amountRm: 100 }], summary: `${DEMO}: nothing was read from the file.`,
    }),
  },
  {
    kind: "supplier credit note",
    marker: "ONE supplier CREDIT NOTE",
    answer: () => ({
      isCreditNote: true, vendorName: SUPPLIER, cnNumber: "DEMO-CN-1", cnDate: today(), invoiceNumbers: [], totalRm: 10,
      remark: `${DEMO}: nothing was read from the file.`, lines: [{ description: `${DEMO}: sample credit`, amountRm: 10 }],
    }),
  },
  {
    kind: "organiser schedule",
    marker: "ORGANIZER's event schedule",
    answer: () => ({ organizer: `${DEMO} Organiser`, events: [{ venue: `${DEMO} Hall`, startDate: today(), endDate: today(), status: "active" }] }),
  },
  {
    kind: "setup invoice",
    marker: "booth / setup / renovation INVOICE",
    answer: () => ({ vendor: `${DEMO} Contractor`, currency: "RM", totalRM: 500, items: [{ description: `${DEMO}: booth setup`, amountRM: 500 }] }),
  },
  {
    kind: "floor plan size",
    marker: "BOOTH FLOOR PLAN",
    // The screen shows the size and writes it to the project, with no place for a label: none is made up.
    answer: () => ({ total_sqm: null, method: "none", evidence: `${DEMO}: nothing was read from the plan.`, booth_count: null, confidence: "low" }),
  },
  { kind: "translation", marker: "translator for an interior/exhibition", answer: translations },
  { kind: "assistant routing", marker: "router of an ERP assistant", answer: () => ({ ask: [] }) },
];

const OTHERWISE = `${DEMO}: this is a demonstration copy, so no AI service was asked. On the live system the assistant answers from your own records.`;

function promptText(body: { system?: unknown; messages?: unknown }): string {
  const parts: string[] = [];
  const take = (v: unknown) => {
    if (typeof v === "string") parts.push(v);
    else if (Array.isArray(v)) for (const block of v) take((block as { text?: unknown } | null)?.text);
  };
  take(body.system);
  if (Array.isArray(body.messages)) for (const m of body.messages) take((m as { content?: unknown } | null)?.content);
  return parts.join("\n");
}

export async function aiAnswer(request: Request): Promise<Response> {
  const text = promptText((await request.json()) as { system?: unknown; messages?: unknown });
  const found = AI_ANSWERS.find((a) => text.includes(a.marker));
  const answer = found ? found.answer({ text }) : OTHERWISE;
  return Response.json({
    content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 0, output_tokens: 0 },
  });
}
