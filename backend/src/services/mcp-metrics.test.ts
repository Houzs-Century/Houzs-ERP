import { describe, expect, it } from "vitest";
import { booksFreshness, DETAIL_ANSWER, ZH_TERMS, matchMetrics, metricById, metricDefinition, METRICS, myIso, NOT_DEFINED, staleChecks, valueAt, withMetric, withMetricsResult } from "./mcp-metrics";

const NOW = Date.parse("2026-12-20T02:00:00Z");

describe("metric paths", () => {
  it("reads nested keys, array items and [key=value] selectors whose value has dots", () => {
    const b = { a: { b: [{ x: 1 }, { x: 2 }] }, metrics: [{ metric: "erp.sales.amount_rm", value: 5 }], sections: [{ title: "Your open service cases", count: 3 }] };
    expect(valueAt(b, "a.b.1.x")).toBe(2);
    expect(valueAt(b, "metrics.[metric=erp.sales.amount_rm].value")).toBe(5);
    expect(valueAt(b, "sections.[title=Your open service cases].count")).toBe(3);
    expect(valueAt(b, "a.missing.x")).toBeUndefined();
  });
});

describe("withMetric and freshness", () => {
  it("a live metric is as of now in Malaysia time and never stale", () => {
    const m = withMetric("erp.sales.amount_rm", 5000, { now: NOW });
    expect(m).toMatchObject({ metric: "erp.sales.amount_rm", value: 5000, as_of: "2026-12-20T10:00:00+08:00", stale: false });
    expect(m.definition).toBe(metricById("erp.sales.amount_rm")?.definition_text);
    expect(myIso(NOW)).toBe("2026-12-20T10:00:00+08:00");
  });

  it("books are stale when a month past its grace has no posted sales, and not before", () => {
    const m = metricById("erp.pnl.sales_rm")!;
    expect(booksFreshness({ months: ["2026-11"], profitAndLoss: { salesRm: 0 } }, m, "2026-12-20")).toMatchObject({ stale: true });
    expect(booksFreshness({ months: ["2026-11"], profitAndLoss: { salesRm: 0 } }, m, "2026-12-10")).toEqual({ stale: false });
    expect(booksFreshness({ months: ["2026-11"], profitAndLoss: { salesRm: 12 } }, m, "2026-12-20")).toEqual({ stale: false });
    expect(booksFreshness({ months: ["2026-12"], profitAndLoss: null }, m, "2026-12-20")).toEqual({ stale: false });
  });

  it("an unknown metric id is a programming error", () => {
    expect(() => withMetric("erp.no.such", 1, { now: NOW })).toThrow(/not in backend\/mcp\/metrics.json/);
  });
});

describe("withMetricsResult", () => {
  const ok = (body: unknown) => ({ result: { content: [{ type: "text" as const, text: JSON.stringify(body) }] }, status: 200 });
  it("adds as_of and metrics to a number tool's answer", () => {
    const o = withMetricsResult("so_overdue", ok({ overdue: 2, valueRm: 50 }), NOW);
    const b = JSON.parse(o.result.content[0].text);
    expect(b.as_of).toBe("2026-12-20T10:00:00+08:00");
    expect(b.metrics.map((m: { metric: string }) => m.metric)).toEqual(["erp.sales.so_overdue", "erp.sales.so_overdue_rm"]);
    expect(o.status).toBe(200);
  });
  it("leaves errors, other tools and non-JSON text alone", () => {
    const err = { result: { content: [{ type: "text" as const, text: "You don't have access" }], isError: true } };
    expect(withMetricsResult("so_overdue", err, NOW)).toBe(err);
    const other = ok({ a: 1 });
    expect(withMetricsResult("search", other, NOW)).toBe(other);
    const cut = { result: { content: [{ type: "text" as const, text: "{\"a\":1 [cut" }] } };
    expect(withMetricsResult("hr_leave", cut, NOW)).toBe(cut);
  });
  it("a passthrough tool gets as_of but no metrics", () => {
    const b = JSON.parse(withMetricsResult("hr_leave", ok({ leave: [] }), NOW).result.content[0].text);
    expect(b.as_of).toBeDefined();
    expect(b.metrics).toBeUndefined();
  });
});

describe("matchMetrics", () => {
  it("finds the metric a question names, rarer words first", () => {
    expect(matchMetrics("What is our gross margin?")?.[0]?.id).toBe("erp.pnl.gross_margin_pct");
    expect(matchMetrics("How much do we owe suppliers?")?.[0]?.id).toBe("erp.ap.total_rm");
    expect(matchMetrics("How many service cases are past deadline?")?.[0]?.id).toBe("erp.service.past_deadline");
  });
  it("no registered metric = empty, no meaningful words = null", () => {
    expect(matchMetrics("What is our customer lifetime value?")).toEqual([]);
    expect(matchMetrics("how many?")).toBeNull();
    expect(NOT_DEFINED).toBe("not defined in Houzs ERP");
  });
  it("every metric is found by its own label", () => {
    for (const m of METRICS) expect(matchMetrics(m.label)?.map((x) => x.id), m.id).toContain(m.id);
  });
});

const EVERYDAY: [string, string, string][] = [
  ["erp.sales.orders", "上个月接了几张订单", "how many orders did we take last month"],
  ["erp.sales.amount_rm", "这个月卖了多少钱", "how much did we sell last month"],
  ["erp.sales.outstanding_balance_rm", "这个月的订单还有多少未付余额", "how much balance is still unpaid on this month's orders"],
  ["erp.sales.orders_below_deposit", "有几张订单订金不够", "how many orders are below the minimum deposit"],
  ["erp.sales.so_overdue", "有几张销售单逾期", "how many sales orders are late"],
  ["erp.sales.so_overdue_rm", "逾期销售单金额多少", "what is the value of late sales orders"],
  ["erp.delivery.orders", "上个月送了几单货", "how many deliveries did we make last month"],
  ["erp.delivery.amount_rm", "上个月送货金额多少", "how much did we deliver in RM last month"],
  ["erp.delivery.pod_closed", "有几张送货单已经签收", "how many deliveries were closed with proof of delivery"],
  ["erp.delivery.delivered_owing_rm", "送了货还欠多少钱", "how much is still owed after delivery"],
  ["erp.delivery.due_today", "今天要送几单", "how many deliveries are due today"],
  ["erp.delivery.due_week", "这个星期要送几单", "how many deliveries are due this week"],
  ["erp.delivery.so_without_do_week", "这周到期还没开送货单的销售单有几张", "how many sales orders due this week have no delivery order"],
  ["erp.pos.bills", "POS开了几张收据", "how many POS receipts this week"],
  ["erp.pos.net_rm", "POS卖了多少钱", "how much did the booth sell"],
  ["erp.service.open_cases", "现在有几个售后案件没结", "how many service cases are open"],
  ["erp.service.pending_review", "有几个售后案件等审核", "how many service cases are pending review"],
  ["erp.service.past_deadline", "有几个售后案件过了期限", "how many service cases are past deadline"],
  ["erp.service.stuck_in_stage", "有几个售后案件卡住了", "how many service cases are stuck"],
  ["erp.service.avg_days_to_close", "售后平均几天结案", "how many days does it take to close a service case on average"],
  ["erp.service.cases_reported", "上个月有几宗投诉", "how many complaints were reported last month"],
  ["erp.service.cases_still_open", "上个月报的案件还有几个没结", "how many reported cases are still open"],
  ["erp.service.my_open_cases", "我手上有几个售后案件", "how many open service cases do I have"],
  ["erp.hr.staff_counted", "今天考勤算了几个员工", "how many staff were counted in attendance today"],
  ["erp.hr.on_leave_today", "今天有几个人请假", "how many people are on leave today"],
  ["erp.hr.absent_today", "今天几个人缺勤", "how many people are absent today"],
  ["erp.hr.late_today", "今天几个人迟到", "how many people came in late today"],
  ["erp.hr.no_record_yet", "今天还有几个人没打卡", "how many staff have not clocked in yet"],
  ["erp.hr.leave_pending_approval", "有几张请假单等我批", "how many leave requests are waiting for my approval"],
  ["erp.brief.my_so_due", "我有几张销售单要送货", "how many of my sales orders are due for delivery"],
  ["erp.brief.po_due", "有几张采购单快到货", "how many purchase orders are awaiting goods soon"],
  ["erp.brief.unacknowledged_notices", "有几个公告还没确认", "how many announcements are not acknowledged"],
  ["erp.purchasing.po_overdue", "有几张采购单逾期", "how many purchase orders are overdue"],
  ["erp.purchasing.po_overdue_rm", "逾期采购单金额多少", "what is the value of overdue purchase orders"],
  ["erp.purchasing.po_awaiting", "还有几张采购单没收完货", "how many purchase orders are still being received"],
  ["erp.purchasing.po_awaiting_rm", "还没收完货的采购单值多少钱", "what is the value of purchase orders still being received"],
  ["erp.purchasing.po_partly_received", "有几张采购单只收了一部分", "how many purchase orders are partly received"],
  ["erp.purchasing.qty_remaining", "还有几件货没收到", "how many units are still to be received"],
  ["erp.purchasing.pos_received", "上个月收了几张采购单的货", "how many purchase orders were received last month"],
  ["erp.purchasing.late_deliveries", "供应商迟交了几次", "how many supplier deliveries were late"],
  ["erp.ap.total_rm", "我们欠供应商多少钱", "how much do we owe suppliers"],
  ["erp.ap.past_due_rm", "供应商账单过期了多少钱", "how much of the supplier bills is past due"],
  ["erp.ap.due_this_week_rm", "这周要付供应商多少钱", "how much in supplier bills is due this week"],
  ["erp.ap.unapplied_rm", "还有多少供应商付款没对账", "how much unapplied supplier payments do we have"],
  ["erp.ar.total_rm", "客户欠我们多少钱", "how much do customers owe us"],
  ["erp.ar.past_due_rm", "客户逾期没付的发票有多少钱", "how much of the customer invoices is past due"],
  ["erp.ar.unbilled_dos", "送了货还没开发票的有几张", "how many deliveries are not invoiced yet"],
  ["erp.ar.unbilled_rm", "送了货还没开发票的金额多少", "how much is delivered but not invoiced in RM"],
  ["erp.stock.product_stock", "这个产品还有多少库存", "how much stock of this product do we have"],
  ["erp.stock.skus_with_stock", "有几个SKU有库存", "how many SKUs have stock"],
  ["erp.stock.short_skus", "有几个SKU缺货", "how many SKUs are short"],
  ["erp.stock.negative_skus", "有几个SKU负库存", "how many SKUs have negative stock"],
  ["erp.stock.ledger_mismatch", "有几个SKU账和库存对不上", "how many SKUs have ledger and stock that disagree"],
  ["erp.customer.orders", "这个客户下了几张单", "how many sales orders has this customer placed"],
  ["erp.customer.outstanding_rm", "这个客户还欠多少钱", "how much does this customer still owe"],
  ["erp.service.customer_open_cases", "这个客户有几个售后案件没结", "how many open service cases does this customer have"],
  ["erp.pnl.sales_rm", "账上的销售额多少", "what are the sales in the books"],
  ["erp.pnl.gross_profit_rm", "上个月毛利多少钱", "how much gross profit did we make last month"],
  ["erp.pnl.gross_margin_pct", "毛利率多少", "what is our gross margin"],
  ["erp.pnl.net_profit_rm", "上个月赚了多少钱", "how much net profit did we make last month"],
  ["erp.data.unapplied_supplier_payments", "有几笔供应商付款没对上账单", "how many supplier payments are not matched to a bill"],
  ["erp.data.so_no_delivery_date", "有几张订单没有送货日期", "how many open sales orders have no delivery date"],
  ["erp.data.products_no_cost", "有几个产品没有成本", "how many products have no supplier cost"],
  ["erp.data.products_no_price", "有几个产品没有售价", "how many products have no selling price"],
  ["erp.data.products_no_category", "有几个产品没有分类", "how many products have no category"],
  ["erp.data.customers_no_phone", "有几个客户没有电话", "how many customers have no phone number"],
];

describe("everyday Chinese and English questions", () => {
  it("every registered metric is the first match for one Chinese and one English everyday question", () => {
    expect(new Set(EVERYDAY.map(([id]) => id))).toEqual(new Set(METRICS.map((m) => m.id)));
    for (const [id, zh, en] of EVERYDAY) {
      expect(matchMetrics(zh)?.[0]?.id, zh).toBe(id);
      expect(matchMetrics(en)?.[0]?.id, en).toBe(id);
    }
  });

  it("the live misses: 上个月送了多少货 is deliveries; time words and numbers do not break a match", () => {
    expect(matchMetrics("上个月送了多少货")?.slice(0, 2).map((m) => m.id).sort()).toEqual(["erp.delivery.amount_rm", "erp.delivery.orders"]);
    expect(matchMetrics("这个月卖了多少")?.[0]?.id).toBe("erp.sales.amount_rm");
    expect(matchMetrics("本月销售额多少")?.[0]?.id).toBe("erp.sales.amount_rm");
    expect(matchMetrics("客户欠我们多少钱")?.[0]?.id).toBe("erp.ar.total_rm");
    expect(matchMetrics("sales this week")?.[0]?.id).toBe("erp.sales.amount_rm");
    expect(matchMetrics("sales 2026-12")?.[0]?.id).toBe("erp.sales.amount_rm");
    expect(matchMetrics("库存")?.[0]?.id).toBe("erp.stock.product_stock");
  });

  it("a question about one document is detail, never a metric and never logged as unanswered", () => {
    for (const q of ["HC-SO-013402 送货了吗", "What is the delivery date of HC-SO-013402?", "PO-2612-0001 收货了没有", "Has 2990-DO-00012 been delivered?"]) {
      const r = metricDefinition({ question: q });
      expect(r.body, q).toMatchObject({ matched: false, detail: true, answer: DETAIL_ANSWER });
      expect(r.note, q).toBe("");
    }
    expect(metricDefinition({ question: "sales 2026-12" }).body).toMatchObject({ matched: true });
  });

  it("no Chinese matcher word starts with a common surname character, so names cannot be assembled from vocabulary", () => {
    const table = ZH_TERMS.map(([re]) => re.source).join("|");
    const surnames = "王李张刘陈杨黄赵吴周徐孙马朱胡郭何林罗高郑梁谢宋唐许韩冯邓曹彭曾萧田董潘袁蔡蒋余于杜叶程魏苏吕丁任卢姚沈钟姜崔谭陆范汪廖石金韦贾夏付方邹熊白孟秦邱侯江尹薛闫段雷龙黎史陶贺毛郝顾龚邵万覃武钱戴严欧莫孔向常汤康易乔赖文洪温简庄柯骆颜成单关";
    const before = new Set(["毛利", "毛利率"]);
    const bad = [...new Set(table.match(/[\u3400-\u9fff]{2,}/g) ?? [])].filter((w: string) => surnames.includes(w.charAt(0)) && !before.has(w));
    expect(bad).toEqual([]);
  });
});

describe("staleChecks", () => {
  it("last month posted, not posted, and unreadable", () => {
    const posted = { periods: [{ key: "2026-11", actual: { salesSen: 100 } }] };
    expect(staleChecks({ value: posted }, "2026-12-20")[0]).toMatchObject({ check: "books_posted", month: "2026-11", posted: true, stale: false });
    expect(staleChecks({ value: { periods: [] } }, "2026-12-20")[0]).toMatchObject({ posted: false, stale: true });
    expect(staleChecks({ value: { periods: [] } }, "2026-12-05")[0]).toMatchObject({ posted: false, stale: false });
    expect(staleChecks({ unavailable: "You don't have access to the finance dashboard." }, "2026-12-20")[0]).toMatchObject({ stale: null });
  });
});
