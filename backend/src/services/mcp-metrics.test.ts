import { describe, expect, it } from "vitest";
import { booksFreshness, DETAIL_ANSWER, ZH_TERMS, matchMetrics, metricById, metricDefinition, METRICS, myIso, NOT_DEFINED, questionScope, staleChecks, valueAt, withMetric, withMetricsResult } from "./mcp-metrics";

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
  ["erp.customer.orders", "一个客户下了几张单", "how many sales orders has a customer placed"],
  ["erp.customer.outstanding_rm", "一个客户还欠多少钱", "how much does a customer still owe"],
  ["erp.service.customer_open_cases", "一个客户有几个售后案件没结", "how many open service cases does a customer have"],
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
      for (const q of [zh, en]) {
        expect(matchMetrics(q)?.[0]?.id, q).toBe(id);
        expect(questionScope(q), q).toBe("kpi");
      }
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
      const r = metricDefinition({ question: q }, true);
      expect(r.body, q).toMatchObject({ matched: false, detail: true, answer: DETAIL_ANSWER });
      expect(r.note, q).toBe("");
    }
    expect(metricDefinition({ question: "sales 2026-12" }, true).body).toMatchObject({ matched: true });
  });

  it("no Chinese matcher word starts with a common surname character, so names cannot be assembled from vocabulary", () => {
    const table = ZH_TERMS.map(([re]) => re.source).join("|");
    const surnames = "王李张刘陈杨黄赵吴周徐孙马朱胡郭何林罗高郑梁谢宋唐许韩冯邓曹彭曾萧田董潘袁蔡蒋余于杜叶程魏苏吕丁任卢姚沈钟姜崔谭陆范汪廖石金韦贾夏付方邹熊白孟秦邱侯江尹薛闫段雷龙黎史陶贺毛郝顾龚邵万覃武钱戴严欧莫孔向常汤康易乔赖文洪温简庄柯骆颜成单关";
    const before = new Set(["毛利", "毛利率"]);
    const bad = [...new Set(table.match(/[\u3400-\u9fff]{2,}/g) ?? [])].filter((w: string) => surnames.includes(w.charAt(0)) && !before.has(w));
    expect(bad).toEqual([]);
  });
});

const STAFF_ENGLISH: [string, string[]][] = [
  ["erp.sales.orders", ["how many SOs did we take this month", "orders today", "how many sales orders mtd"]],
  ["erp.sales.amount_rm", ["what's our revenue this month", "sales so far", "how much have we sold ytd", "salse this month"]],
  ["erp.sales.outstanding_balance_rm", ["how much unpaid balance is left on this month's SOs", "balance owing on orders this month"]],
  ["erp.sales.orders_below_deposit", ["which orders haven't paid enough deposit", "how many SOs are below deposit"]],
  ["erp.sales.so_overdue", ["how many overdue SOs", "late sales orders"]],
  ["erp.sales.so_overdue_rm", ["value of overdue SOs", "how much are the late sales orders worth"]],
  ["erp.delivery.orders", ["how many DOs did we deliver this month", "deliveries last month", "how many delivery orders were delivered qtd"]],
  ["erp.delivery.amount_rm", ["how much did we deliver last month in rm", "delivered value this month", "delivary amount mtd"]],
  ["erp.delivery.pod_closed", ["how many DOs have POD", "how many deliveries have proof of delivery"]],
  ["erp.delivery.delivered_owing_rm", ["how much do customers still owe after delivery", "delivered but still owing"]],
  ["erp.delivery.due_today", ["what deliveries are due today", "how many DOs due today"]],
  ["erp.delivery.due_week", ["what's due for delivery this week", "how many DOs are due this week"]],
  ["erp.delivery.so_without_do_week", ["SOs due this week with no DO", "which sales orders this week have no delivery order yet"]],
  ["erp.pos.bills", ["how many POS bills today", "how many receipts did the booth issue"]],
  ["erp.pos.net_rm", ["POS sales this month", "how much did we sell at the fair"]],
  ["erp.service.open_cases", ["how many service cases are open", "open ASSR cases"]],
  ["erp.service.pending_review", ["service cases waiting for review", "how many cases pending review"]],
  ["erp.service.past_deadline", ["how many service cases breached SLA", "cases past deadline"]],
  ["erp.service.stuck_in_stage", ["which service cases are stuck", "how many cases are stuck in a stage"]],
  ["erp.service.avg_days_to_close", ["how long do we take to close a case on average", "average days to close a service case"]],
  ["erp.service.cases_reported", ["how many complaints did we get last month", "new service cases this month"]],
  ["erp.service.cases_still_open", ["how many reported cases are still open", "cases reported last month still not closed"]],
  ["erp.service.my_open_cases", ["my open service cases", "how many cases am I handling"]],
  ["erp.hr.staff_counted", ["what's our headcount today", "how many employees were counted in attendance"]],
  ["erp.hr.on_leave_today", ["how many people are on leave today", "who's on leave"]],
  ["erp.hr.absent_today", ["how many staff are absent today", "absentees today"]],
  ["erp.hr.late_today", ["how many staff were late today", "who came in late"]],
  ["erp.hr.no_record_yet", ["who hasn't clocked in yet", "how many staff have no attendance record yet"]],
  ["erp.hr.leave_pending_approval", ["leave requests waiting for my approval", "how many leave applications do I need to approve"]],
  ["erp.brief.my_so_due", ["my SOs due for delivery", "how many of my sales orders are due"]],
  ["erp.brief.po_due", ["POs awaiting goods soon", "which purchase orders arrive soon"]],
  ["erp.brief.unacknowledged_notices", ["announcements I haven't acknowledged", "how many unacknowledged notices"]],
  ["erp.purchasing.po_overdue", ["late POs", "how many overdue purchase orders"]],
  ["erp.purchasing.po_overdue_rm", ["value of overdue POs", "how much are the late POs worth"]],
  ["erp.purchasing.po_awaiting", ["how many POs are still being received", "outstanding POs"]],
  ["erp.purchasing.po_awaiting_rm", ["value of POs still being received", "how much are the outstanding POs worth"]],
  ["erp.purchasing.po_partly_received", ["partly received POs", "how many purchase orders are partially received"]],
  ["erp.purchasing.qty_remaining", ["how many units are still to be received", "units still to receive on POs"]],
  ["erp.purchasing.pos_received", ["how many POs were received this month", "GRNs this month"]],
  ["erp.purchasing.late_deliveries", ["how many supplier deliveries were late", "late suppliers this month"]],
  ["erp.ap.total_rm", ["what do we owe suppliers", "total AP", "how much are our payables"]],
  ["erp.ap.past_due_rm", ["AP past due", "how much supplier bills are overdue"]],
  ["erp.ap.due_this_week_rm", ["AP due this week", "supplier bills due this week"]],
  ["erp.ap.unapplied_rm", ["unapplied supplier payments amount", "how much AP payments are unapplied"]],
  ["erp.ar.total_rm", ["who owes us", "total AR", "how much are our receivables", "recievables"]],
  ["erp.ar.past_due_rm", ["AR past due", "how much customer invoices are overdue"]],
  ["erp.ar.unbilled_dos", ["how many DOs are not invoiced", "uninvoiced deliveries"]],
  ["erp.ar.unbilled_rm", ["value of uninvoiced deliveries", "how much is delivered but not billed"]],
  ["erp.stock.product_stock", ["how much stock of this product", "is this product in stock", "inventory of one product"]],
  ["erp.stock.skus_with_stock", ["how many SKUs have stock", "SKUs in stock"]],
  ["erp.stock.short_skus", ["how many SKUs are short", "stock shortages"]],
  ["erp.stock.negative_skus", ["SKUs with negative stock", "how many items have negative stock"]],
  ["erp.stock.ledger_mismatch", ["SKUs where ledger and stock disagree", "stock ledger mismatch"]],
  ["erp.customer.orders", ["how many orders has a customer placed", "a customer's SOs"]],
  ["erp.customer.outstanding_rm", ["how much does one customer owe", "a customer's outstanding balance"]],
  ["erp.service.customer_open_cases", ["open service cases for a customer", "how many cases does a customer have open"]],
  ["erp.pnl.sales_rm", ["sales in the books this month", "booked sales ytd"]],
  ["erp.pnl.gross_profit_rm", ["gross profit this month", "what's our GP ytd"]],
  ["erp.pnl.gross_margin_pct", ["what's our gross margin", "margin % this month"]],
  ["erp.pnl.net_profit_rm", ["how much profit did we make", "net profit ytd", "porfit this month"]],
  ["erp.data.unapplied_supplier_payments", ["how many supplier payments aren't matched to a bill", "supplier payments not matched"]],
  ["erp.data.so_no_delivery_date", ["SOs without a delivery date", "how many open orders have no delivery date"]],
  ["erp.data.products_no_cost", ["products missing supplier cost", "how many products have no cost"]],
  ["erp.data.products_no_price", ["products without a selling price", "how many products have no price"]],
  ["erp.data.products_no_category", ["products without a category", "uncategorised products"]],
  ["erp.data.customers_no_phone", ["customers without a phone number", "how many customers have no phone"]],
];

describe("staff English first", () => {
  it("every metric is the first match for at least two everyday English questions: abbreviations, MTD / YTD, lowercase, typos", () => {
    expect(new Set(STAFF_ENGLISH.map(([id]) => id))).toEqual(new Set(METRICS.map((m) => m.id)));
    for (const [id, qs] of STAFF_ENGLISH) {
      expect(qs.length, id).toBeGreaterThanOrEqual(2);
      for (const q of qs) {
        expect(matchMetrics(q)?.[0]?.id, q).toBe(id);
        expect(questionScope(q), q).toBe("kpi");
      }
    }
  });

  it("figures Houzs ERP does not register stay not defined", () => {
    for (const q of ["stock value", "库存价值多少", "What is our employee turnover rate?", "What is our customer lifetime value?"]) expect(matchMetrics(q), q).toEqual([]);
  });

  it("turnover of stock, staff, customers or suppliers and cash flow are not defined, not sales or POS; sales turnover stays sales", () => {
    for (const q of ["stock turnover", "inventory turnover", "turnover of staff", "customer turnover", "supplier turnover", "cash flow this month", "现金流多少", "库存周转多少", "turnover rate", "库存总额", "平均每天送几单", "average deliveries per day", "本月采购了多少钱", "average order value", "sales per day"]) {
      const r = metricDefinition({ question: q }, true);
      expect(r.note, q).toBe("no-guide");
      expect(r.body, q).toMatchObject({ matched: false });
    }
    expect(matchMetrics("sales turnover this month")?.[0]?.id).toBe("erp.sales.amount_rm");
    expect(matchMetrics("how much did we make this month")?.[0]?.id).toBe("erp.pnl.net_profit_rm");
  });

  it("a question about one named or pointed-at customer, person or supplier is detail, never the company total", () => {
    for (const q of [
      "客户陈美玲欠多少", "司机阿明今天送了几单", "张三请假了吗", "阿明这个月卖了多少", "这个客户欠多少",
      "陈美玲欠多少", "宜家欠多少", "林氏家具欠多少", "客户ABC家具欠多少", "王小明今天打卡了吗", "陈美玲的订单", "阿Ming卖了多少", "多多家具欠多少",
      "司机小陈今天送了几单", "这个月阿明卖了多少", "今天阿明送了几单", "上个月李四卖了多少", "我想看陈美玲的应收",
      "how much does customer Tan owe us", "how much did Ali sell this month", "how much did we sell to IKEA", "how much does this customer owe", "how many orders from Lim Furniture",
    ]) {
      expect(questionScope(q), q).toBe("detail");
      const r = metricDefinition({ question: q }, true);
      expect(r.note, q).toBe("");
      expect(r.body, q).toMatchObject({ matched: false, detail: true, answer: DETAIL_ANSWER });
    }
    for (const [q, id] of [
      ["应收账款总额", "erp.ar.total_rm"], ["应收总额", "erp.ar.total_rm"], ["应付账款总额", "erp.ap.total_rm"], ["客户欠款总额", "erp.ar.total_rm"], ["欠款总额", "erp.ar.total_rm"],
      ["销售总额", "erp.sales.amount_rm"], ["订单总额", "erp.sales.amount_rm"], ["送货单总数", "erp.delivery.orders"], ["今天出勤人数", "erp.hr.staff_counted"], ["采购单逾期", "erp.purchasing.po_overdue"],
      ["本月全部销售额", "erp.sales.amount_rm"], ["上周全部送货单", "erp.delivery.orders"], ["全部应收", "erp.ar.total_rm"], ["告诉我这个月卖了多少", "erp.sales.amount_rm"],
      ["本月销售额统计", "erp.sales.amount_rm"], ["本月销售情况", "erp.sales.amount_rm"], ["大概卖了多少", "erp.sales.amount_rm"], ["哪个客户欠最多", "erp.ar.total_rm"],
      ["帮忙看下今天送了几单", "erp.delivery.orders"], ["麻烦看一下库存", "erp.stock.product_stock"], ["最近一周送货情况", "erp.delivery.orders"],
      ["门市卖了多少", "erp.sales.amount_rm"], ["门店今天卖了多少", "erp.sales.amount_rm"], ["展厅这个月卖了多少", "erp.sales.amount_rm"], ["业务员这个月卖了多少", "erp.sales.amount_rm"], ["仓库收了几单", "erp.purchasing.pos_received"], ["司机今天送了几单", "erp.delivery.orders"], ["大家今天打卡了吗", "erp.hr.staff_counted"], ["同事们今天请假几个", "erp.hr.on_leave_today"],
    ]) {
      expect(questionScope(q), q).toBe("kpi");
      expect(matchMetrics(q)?.[0]?.id, q).toBe(id);
    }
    for (const q of ["sales this month", "上个月卖了多少钱", "how much did we sell in December", "how much does a customer still owe", "AR past due", "今天有几个人请假"]) expect(questionScope(q), q).toBe("kpi");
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

describe("revenue names two figures", () => {
  const ids = (q: string, books: boolean) => {
    const b = metricDefinition({ question: q }, books).body as { ambiguous?: string; metrics?: { id: string }[] };
    return { say: b.ambiguous ?? "", ids: (b.metrics ?? []).map((m) => m.id) };
  };
  it("a person who may read the books gets the booked figure first, with its basis and the other one named", () => {
    for (const q of ["what's our revenue this month", "营业额多少", "turnover this month"]) {
      const r = ids(q, true);
      expect(r.ids, q).toEqual(["erp.pnl.sales_rm", "erp.sales.amount_rm"]);
      expect(r.say, q).toMatch(/posted in the books .*provisional.*orders taken/s);
    }
  });
  it("a person who may not is never offered the booked figure, and is told so", () => {
    const r = ids("what's our revenue this month", false);
    expect(r.ids).toEqual(["erp.sales.amount_rm"]);
    expect(r.say).toMatch(/needs finance access/);
  });
  it("a day, a till, a showroom or one salesperson gets orders taken: the books only hold whole months", () => {
    for (const q of ["today's revenue", "revenue yesterday", "pos revenue today", "revenue per salesperson", "各门店营业额", "pendapatan hari ini"]) {
      const r = ids(q, true);
      expect(r.ids, q).toEqual(["erp.sales.amount_rm"]);
      expect(r.say, q).toMatch(/whole months/);
    }
  });
  it("the other ways staff say it are understood too", () => {
    for (const q of ["revenues this month", "net revenue", "本月营业收入", "pendapatan bulan ini", "hasil bulan ini"]) expect(ids(q, false).ids, q).toEqual(["erp.sales.amount_rm"]);
    expect(ids("jualan bulan ini", false).ids[0]).toBe("erp.sales.amount_rm");
  });
  it("a question that says which figure is not called ambiguous", () => {
    for (const q of ["sales this month", "sales turnover this month", "revenue in the books"]) expect(ids(q, true).say, q).toBe("");
  });
});
