# Dashboard 计算方法（Overview 各页）

每个数字从哪里来、怎么算。改了算法就改这里的那一行，不写历史。
代码位置在每节最后一行。

## 0. 所有 dashboard 共用的规则

**时间筛选**
- This month = 本月 1 号到今天。This quarter / This year 同理，都到今天为止。
- 例外：项目数字选 This month 时算整个月（Project Overview 和首页 My Overview 的 Project sales / Project net profit 两张卡，共用 `projectWindow`）。还没开始的活动带预测数字进来，首页卡片下面小字写 includes events still to come。Quarter / year / 自选日期不加长。
- 过去的月份 = 那个月 1 号到最后一天。过去的季度、年份同理。也可以自选日期范围。没有半年。
- 如果 This quarter 或 This year 跟 This month 是同一段时间（例如 10 月 1 号到 17 号），就不显示，改成显示 Last quarter。

**两种数字**
- 期间数字：跟着筛选变，例如 "本月开了多少 PO"。
- 快照数字：永远是今天，不跟筛选变，例如 "现在还没到的货"、"现在的库存"。页面上写着 "as of today"。
- 选的是过去的期间时，"还没到 / 逾期" 算到那段期间的最后一天，不算到今天。

**其他**
- 只算当前公司（company_id）。售后服务案例按老板 2026-07-19 的决定跨公司显示。
- 金额一律显示完整的 "RM 15,000.00"，不缩写。
- 点卡片、表格的金额或一行，会在右边打开它背后的明细（送货单、PO 行、案件），可搜索、有合计，点一行打开那张单。

**画面**（各页共用 `components/scm-v2/OverviewKit.tsx`、`FigureTable.tsx`、`PageFilters.tsx`、`OverviewHero.tsx`）
- 先放要有人处理的，再放数字，背景资料放最后。
- 怎么算的说明收在标题旁的 "i" 里，点了才显示；画面上只留日期、总数这类事实。算法改了，"i" 里那句也要改。
- 手机：表格变成一行一笔（名称、主要数字、一行小字），次要的部分折起来，点一下打开；筛选收在一个 Filter 按钮。电脑：全部展开。
- 手机菜单第一组是 Overviews：My Overview、Project、Quality、Logistic、Procurement Overview、Finance Dashboard、Fleet Health，只列这个人有权限打开的。司机、送货员、仓库的人（`position_policy.cohort` = `restricted`）第一组是 My work（打卡、送货、Loading List、货架……），Overviews 排最后（`mobile/staffPages.ts` 的 `menuForJob`）。
- 没有权限的页面，电脑和手机说同一句话，写在 `lib/closedPage.ts`。

## 1. Procurement Overview（采购）

分两个 tab：Overview 和 Lead time & stock。

### 1.1 Overview tab — 五张卡片

| 卡片 | 算法 |
| --- | --- |
| PO raised this month | 期间内开的 PO（不含 DRAFT、CANCELLED）。金额 = 每行的行总额（已扣折扣），加起来跟 PO 总额一致 |
| Due this month | PO 行上第一次写的交货日期落在期间内、**还没收到**的金额（选 This month / quarter / year 时算到月底 / 季末 / 年底；PO raised 和 Received 只算到今天）。已收到的不算；下面小字写已到了多少 |
| Received this month | 期间内收货单（GRN）收到的数量 × PO 单价 |
| Supplier billed this month | 期间内供应商发票（purchase invoice，不含 DRAFT、CANCELLED）的总额 |
| Total outstanding | 所有还没收完的 PO 行，未收数量 × 单价。快照：到今天（或过去期间的最后一天） |

- 没有收货单、但 PO 行被标记成已收的数量（导入时标的），当作在交货日期那天收到：不再算进 Total outstanding 和 "has not arrived yet"，但不算进 Received this month、lead time 和准时率（没有真实收货日期）。
- 表格 "By category / By supplier" 的每一栏，跟上面同名的卡片是同一个算法，只是拆开。

**Outstanding: how late**（上面一条总的彩条，下面每个类别 / 供应商一条，长度 = 金额） — 未收的货按 "今天 − PO 上第一次写的日期" 分四段：
迟到 5 天以上；迟到 0–4 天、今天或明天到期；2–7 天后到期；8 天以后到期。
迟到只跟第一次写的日期比，供应商后来改的日期不算（老板 2026-10-17 决定 A）。

**Overdue / Arriving in the next 3 days 清单**（放在最下面）
- Overdue = 未收、且已过 PO 上第一次写的日期。
- Customer date = 这一行挂的销售单的交货日期（有改期用改期后的）。
- 显示 "stock" = 这张 PO 是备库存开的，没有挂销售单。

### 1.2 Lead time & stock tab — Lead time 表

只看期间内收到的货（选 This month 就是本月的收货）。

| 栏目 | 算法 |
| --- | --- |
| Receipts | 期间内的收货行数（不含上面说的 "导入时标为已收"） |
| Supplier takes · average | 每一条收货：收货日期 − PO 日期，取平均。下面小字是中位数（正中间那一行），几条特别慢的单拉高平均时可以对照 |
| On time | 在 PO 上写的交货日期（第一次写的）当天或之前到货的行数 ÷ 收货行数 |
| Late by · average | 迟到的行，迟到天数加起来 ÷ 迟到的行数。意思：供应商一迟到，平均迟几天 |
| Lines with a customer date | 这些收货里，有几行挂了销售单。少于 10 行时后面两栏照样显示，但变灰并注明只有几行 |
| Date on PO before customer date · average | 客户交货日期 − PO 上写的交货日期，取平均（小字是中位数）。意思：我们平均叫供应商比客户日期早几天到货；数字大 = 采购常常叫货太早 |
| Arrives before customer date · median | 客户交货日期 − 实际收货日期。正数 = 提早到 |
| Could order later by | 把 "提早到的天数" 排好，取第 20 百分位（最晚那 1/5 的货还提早几天）。晚这么多天下单，仍有 8 成的货赶得上客户日期 |
| MRP setting | 现在 MRP 用的天数（全公司）。下面的小字是个别仓库的设定（东马含船期） |
| Suggested | 8 成的收货在几天内到。用它当 MRP 天数，大部分订单仍赶得上 |
| Apply | 按了才改 MRP 里这个类别的全公司天数（MRP 叫你比客户日期早几天下单），个别仓库的设定不动（老板决定 C） |

- 少于 10 行的数字不可靠，显示 "too few lines"，这一行变灰。
- 备库存的 PO（没挂销售单）没有客户日期，不算进跟客户日期有关的两栏，所以不会把天数拉长。
- 后台另有估算（页面不显示）：备库存的货按先进先出配给后来送出的订单，算出这些 PO 比客户下单早或晚几天开（`/api/scm/procurement-overview/stock-ordering`）。

### 1.3 Excess stock：Dead + Buffer（快照，今天）

- 放在 "Lead time & stock" 一个面板里：三个数字（Dead、Buffer、两个加起来），按类别、按仓库的表两者并排，每个都有 "% of all dead/buffer" 和 "% of its stock"，字眼相同。同一件货只会算在其中一边，所以两者可以相加。

- 范围：现在有货的每个地点。右上角可选：全部（默认）、不含 Display、不含 Display 和 Service、只看 Warehouse / Display / Service / Others。地点类型来自仓库设定：Display = display + showroom。库存金额、dead stock、buffer、周转率都跟着这个选择。
- 订单按 **品项 + 款式** 对货：沙发、床架要面料、尺寸都一样才算同一款。
- 所有地点的货当成一个池子对订单，订单先用 Warehouse 的货，再用 Service（回来就能出），最后才用 Display（要先进 Service repack）。选单一地点时也照这个算，只是只显示那个地点的部分，所以各地点加起来 = 全部。
- **Dead stock** = 没有任何未完成的订单需要的货（不再扣 14 天出货量）。例：订单要 10、仓库有 15 → 仓库多的 5 件和 Service、Display 的全部都算 Dead，因为出货一定先拿仓库的。图表按 "多久没出货" 分段：90 天内、91–180、181–365、超过一年。
- 只限 Houzs（company 1）的 hard-bound 订单行（床架 / 沙发 / Sofa Accessory / Dining / (SP) 床褥，老板 2026-12-02）：自己的 PO（还有效的）会带来的数量不算需要库存；但已经分配给它的（READY / PARTIAL）永远算需要。款式空白的行，除了已分配的，不需要任何库存（空白款式永远配不到，bug 0572）。款式空白的这类货在 Dead 列表标 "No variant"。2990 照旧。
- **Buffer stock（太早买的）** = 留给还没有交货日期的订单的货。例：库存 30、有日期的订单 5、没日期的 25 → buffer 25，金额 = 25 × 成本。
- 顺序：每款货先给有日期的订单，再给没日期的订单（Buffer），剩下的是 Dead；同一件货只算一边。
- 同一个规则只有一份：`fillStockAgainstDemand`（`lib/procurement-period.ts`），需求来自 `lib/open-demand.ts`。Inventory 页每批货的 dead 标记（`GET /inventory/reservations` 的 `is_dead_stock` / `dead_qty`）也用它；那里的 `free_qty` 是另一个问题：MRP 没有许给任何订单。
- 最后入库日期 = 还在库存里的那批货的入库日（库存批次记录；AutoCount 转入的期初库存也有日期）。放了几天 = 今天 − 最后入库日期。
- 金额 = 数量 × 成本（v_inventory_value）。
- 注意：ERP 的出库记录从 2026-09 才开始。

### 1.4 Stock turnover and sellers

**Turnover（不跟筛选变）**
- 固定看过去 12 个月。ERP 出库记录不满一年时，从第一笔出库开始算。
- 一年周转几次 = 最近一年出库的成本 ÷ 现在的库存金额。不满一年时，按已有天数换算成一年。
- 库存够卖几天 = 现在的库存金额 ÷ 每天平均出库成本。
- 出库没有成本的记录会让周转率偏低，页面上有显示有几笔。

**Top / Low sellers（跟筛选变）**
- 按期间内销售单的数量排（不含 DRAFT、CANCELLED，老板决定 B）。
- 不含服务项目（运费、丢旧货、搬楼等）。
- 沙发按型号合并（品号第一个 "-" 前面那段）。
- 库存够卖几天 = 现有库存 ÷ 期间内每天卖出的数量。少于 14 天显示红色：该补货了。
- Low sellers = 有库存、但期间内卖得最少的，同数量时库存金额大的排前面。

代码：`backend/src/scm/lib/procurement-period.ts`、`backend/src/scm/routes/procurement-overview.ts`、`frontend/src/pages/scm-v2/ProcurementOverview.tsx`

## 2. Logistic Overview（物流）

分三段：1 本期已送；2 还要送（截至今天）；3 报表。可以选仓库，默认是全部仓库。

金额（owner 2026-12-26）：司机、跟车、仓管（position cohort `restricted`，`scm/lib/own-money.ts`）只看到自己送货单的金额。自己 = DO 的司机组或那一趟车有他，仓管另外算他档案上仓库出的 DO。总额由服务器直接拿掉（不是显示 0），页面不显示金额栏；张数照旧。Lorry capacity 的金额栏和 AI 的 `delivery_summary` 同一规则。缓存存的是完整版，读出来后才按人裁掉。办公室、经理、财务、Super Admin 不变。

### 2.1 本期已送

- "已送" = 期间内开出的送货单（DO，状态 LOADED 或 DELIVERED），按 DO 日期算，也就是货上车那天。不等司机拍签收照（POD），否则司机忘了关单，那天就会显得送得少；没关单的另外在 Process gaps 显示。
- Average per order = 送货单金额 ÷ 送货单张数。只算送货单，不含售后服务案例。
- 按类别的平均：一张单只算一次，用整张单的金额。有沙发或床垫就归那一类，两样都没有才归床架。免费送的（配套床架、赠品枕头）和收费项目（运费、丢旧货、仓储）不算。
- Average per lorry, per day = 当天有记录车牌的 DO 金额 ÷ 当天出车的车数，再按整个期间平均。车牌来自 DO 上的司机组（crew），没有的话用它被排进的那一趟车。现在大部分 DO 没填车牌，所以这一栏多数是空的。
- Lorries：每辆车出车几天、送几张单、营业额、出车那天平均多少。Occupancy = 出车天数 ÷ 期间内到今天为止的工作天数（星期日不算）。自己的车没出车的天数也列出来，因为司机和分期付款是固定成本。
- Each lorry, each day：每辆车每天送了几张单、多少钱。
- By region：按客户所在的州，归到 Delivery Planning 的区域（KL / Selangor、Northern、Southern、East Coast、East Malaysia）。
- Jobs dated in the period, by type：Delivery Planning 上日期落在期间内的工作（送货、安装、拆展、售后上门等），以及其中已完成的数量。
- On-time delivery：按约定日期（有改期用改期日，否则客户日期）对比签收那天的马来西亚日期；准时 = 当天，提早 = 之前，迟 = 之后。准时率 = (准时 + 提早) ÷ 期间内已送。过了约定日期还没送的另列，不算进准时率。按车、司机、区域分，点数字看单。东马和新加坡不算（跟 Last Mile 一样）。服务器算好，规则见 `delivery-tms.md`。Lorry capacity 的 On-time rate 栏是同一个数。

### 2.2 还要送（快照，今天）

- 范围：还没送的销售单（Delivery Planning 上不是 DELIVERED 的）。
- 按交货日期分段：已逾期、3 天内、4–7 天、8–14 天、15–30 天、30 天后、没日期。交货日期有改期用改期后的。
- Not ready (stock) = 还没齐货的单数。Date agreed = 已经跟客户确认改期日期的单数。
- Overdue 清单：交货日期已过还没送的，最旧的排前面，显示原定日期和逾期天数。
- Due in 3 days, not ready：3 天内要送但还没齐货的。
- Delivering today：交货日期是今天、还没送的单。
- Customer follow-up：Delivery Planning 上的跟进状态（等客户回复、要改期等）。

### 2.3 报表

- Weekly：跟着筛选的月份分周：W1 = 1–7 号，W2 = 8–14，W3 = 15–21，W4 = 22–28，W5 = 29 号到月底；选季度或年份时每个月各分五周。DO 张数和金额按 DO 日期；Marked delivered = 状态已签收的。
- Monthly：每个月开出的 DO 张数和金额。ERP 接手 DO 之前的月份会偏低。本月一定列出；某个月只有签收、还没有开单日期在那个月的 DO，也列出（张数 0）。
- Process gaps：开出超过 7 天还没关单的 DO；已送但 30 天后还欠款的订单；最近 90 天没有成本的 DO；没有电话的未送单。

代码：`backend/src/scm/lib/logistic-period.ts`、`backend/src/scm/routes/logistic-overview.ts`、`frontend/src/pages/scm-v2/Logistic*.tsx`

## 3. Quality Overview（售后服务）

**卡片**
- Opened = 期间内开的案子（不含作废）。Closed = 期间内结案的，不管哪天开的。
- Ongoing now = 今天还没结的所有案子。
- Overdue now = 还没结、而且现在这个阶段已经待满或超过这个阶段的目标天数。跟阶段图上的 breached 是同一个算法。
- Average to close = 最近 30 天结案的案子：结案日 − 开案日，取平均。不跟筛选变，旁边附上再前 30 天的数字对比，看得出速度有没有变快。

**图表**
- Time spent in each stage = 最近 30 天（可切换 90 天）结束的阶段，每个阶段平均待了几天。超过 10 天红色、5 天以上黄色。
- How old the open cases are = 今天还没结的案子，从投诉日到今天几天，分段计数。
- Monthly trend = 最近 12 个月每月开案数、结案数。红线 = 那个月结案的案子平均几天结案。下面的表还有月底还没结的案子数。没有结案日期的旧导入案子当作已结。
- Overdue cases 清单 = 同上 Overdue now。按阶段分 tab：数字 = 这一阶段的未结案子，红色小数字 = 其中已过期的。

**Suppliers**
- 只算期间内开的、有填供应商的案子。
- Service case rate = 这个供应商案子里的件数 ÷ 期间内从他那里收到的件数。例：收了 1,000 件，50 件出问题 = 5%。5% 以上红色。
- 同一家公司的几个代码合成一行算（`SUPPLIER_GROUPS`）：Hookka Manufacturing (400-H003) + Hookka Industries (400-H004) + Ohana (400-O002)。
- 超过 100% 显示 "check code"：表示收货登记在另一个供应商代码下（例如公司改名后换了代码）。
- Average to close、各阶段天数：算法同上，只看这个供应商的案子。
- 选季度或年份时，下面多一张表：每个供应商每个月收了几件、出事几件、比例多少。选单月就只有那个月。
- 没填供应商的案子不算进来，页面上有写有几个。

代码：`backend/src/routes/lib/assr-quality.ts`、`backend/src/routes/assrQuality.ts`、`frontend/src/pages/QualitySummary.tsx`

## 4. Project Overview（项目 / 展会）

- 项目按开始日期归到期间。
- 每个活动的数字 = 活动页 Financial Snapshot 的 "By Sales Orders" 那一栏（同一个算法 services/eventPnl.ts）：Sales = 销售单的货（不含 service 行）；Service revenue 单独一行；Transport fee = 品牌费率 % × 货 + 销售单的 service 成本；Commission、Merchandise = 品牌费率（Project Maintenance）× 货；Finance 入账的行用 Finance 的数。没开单的活动，以及 2026-09-01 以前结束、又有手填数字的活动（那时单大多在 AutoCount 开，ERP 只有一两张；`ORDERS_RECORD_FROM`），用它账本里的数字（活动页 "By Total Sales" 那一栏）。已取消（status = cancelled）的活动不出现。董事（finance viewer）不需要 projects.finances 权限也能打开。Projects 表每行拆开：Sales、Service、COGS、GP、GP %、Rental、Setup、Transport、Commission、Merchandise、Others、Net profit、NP %、Collected（付款记录里已收的钱，跟活动页 Sales Orders 的 PAID 一样，含 draft、不含取消）、Collected %（已收 ÷ 订单总额，低于 50% 红色）。最后一栏 "Sales Orders daily?"：活动聊天里的销售报告，每张单都已在这个活动下开了销售单 = Daily；有没开的 = Not daily（几张 / 几张）；没存报告 = No chat report。对单规则跟活动页一样（lib/sales-report-bills.ts）。
- Venue rent：期间内有租金又有摊位面积的活动，按场地（去最多的前 10 个，可看全部）：每场租金、每平方米租金（总租金 ÷ 总摊位面积 m²）、每平方米每天、每天租金；点场地展开各主办方，最贵的排前面。Breakdown、Venue rent、Quality 的供应商表都可以点表头排序。
- Books not complete（已结束的活动，看 P&L 准不准）只看三种问题：① Sales Orders not daily（跟着单）：聊天销售报告里每张没开在这个活动下的单，没开的列单号、金额、销售员，开在别的活动下的列销售单号和那个活动（要搬）；② Rental missing or no sales（跟着活动）：没填 Rental，或填了 Rental 但没有销售单；③ No chat sales report（跟着活动）；④ SO no COGS（跟着单）：近 180 天活动的销售单里，卖了货却没有成本的行（service 不算），列单号、金额、哪些货号。每晚会把产品后来填的成本补进 0 成本的行，所以留在这里的就是 Product Maintenance 里没填成本的货号。
- Gross profit = Sales − COGS。Net profit = Gross profit − 租金 − 佣金 − 搭建 − 运输 − 宣传品 − 其他。
- Trend：先看每一年，点一年看它的四个季度，点一个季度看它的三个月，点一个月看这个月每周（1–7、8–14、15–21、22 号到月底）。点某一周，整页就切到那一周。
- Where each ringgit of sales goes：只显示有金额的成本。
- Events by stage：每个活动卡在项目页进度条的哪一步。迟几天按 checklist 任务自己的 SLA 截止日（活动开始日 + 模板给该任务的天数），取过期最久的那个；过期就是红色。每个步骤 tab 的红色小数字 = 这一步有几个活动已过期。
- Breakdown：按品牌 / 展会类型 / 主办方 / 场地 / 州合计，营业额大的排前面。点一行，下面就只列它的项目。
- 首页的 "项目营业额、净利" 用的是同一套算法。

代码：`backend/src/routes/projectOverview.ts`、`frontend/src/pages/projects/projectOverviewModel.ts`、`frontend/src/pages/projects/ProjectOverviewPage.tsx`
- Home watchlist flags CONFIRMED orders with no Processing Date older than 30 days (`soNoProcessing`, `scm/lib/so-unreleased.ts`, HC-0159); a missing date is allowed, this only makes it visible.

## 5. 首页 Overview（`/`，另有自己的网址 `/overview`；手机打开 `/` 是销售单）

- 上面六个数字各来自自己的 Overview 页，跟着期间筛选变；Ordered not received、Lorry trips today、Open service cases、Live events 是今天的快照。没有权限的不显示。
- **Needs you**（`GET /api/inbox`，每人自己的）：自己负责的案件（两个负责人都算）、自己要审核的任务、自己参与的活动的瑕疵和 30 天内开始的活动。没人负责的案件只给有 `service_cases.manage` 的人，写着 "nobody has it yet"。同一件事只出现一次，用最急的理由，次序是 Late、Approve、Fix、Standing、To do、Soon。点一行直接打开那张案件或那个活动。
- 有一部分读不到时，回传 `incomplete`，画面写明还有东西没载入，不会写成没事要做。
- **Where the business needs attention**（只给管理的人：cohort 是 `god` 或 `full`，或 Sales Director；其他人不显示）：从同样的数字挑出不对的，红色排前面。每一条写数量、金额，电脑上再写为什么要紧。
- 案件有两个时间，用两种说法：过了答应客户的日期 = "N days past the due date"；在一个阶段停太久 = "too long at one stage"。

代码：`backend/src/routes/inbox.ts`、`frontend/src/pages/overview/needsYou.ts`、`frontend/src/pages/overview/ManagementWatch.tsx`、`frontend/src/pages/Overview.tsx`

## 6. Finance Dashboard（`/scm/finance-dashboard`）

- 每个数字来自同一次读取 `GET /accounting/dashboard`，跟 P&L、Cash Flow、Performance P&L、Balance Sheet 用同一套算法，不会跟报表不一样。
- 最上面 "Result of <月份>"：Revenue、Gross profit、Net profit、期末的 cash and bank。预设是最近一个已经结束的月份；下拉可以换。有 forecast 就跟 forecast 比，没有就跟上个月比；还没开始的月份显示 forecast。
- `*` = 这个月还没结束。那个月的 stock close 还没做，成本和利润还会变，画面写明是哪几个月。
- 电脑：每张图下面的表把各月份并排（老板 2026-09-29：要左右，不要上下）。手机：表只显示选中的那个月，在图上点一个月也会换。
- 手机上所有 Finance 报表：左边那排图标变成一个 Report 下拉；工具列只留日期，其他收在 Options；报表的账户名称会换行，数字不用左右拖就看得到（`reports/ReportRail.tsx`、`reports/reportParts.tsx` 的 `ReportToolbar`、`reports/Statement.module.css`）。

代码：`frontend/src/pages/scm-v2/FinanceDashboard.tsx`、`DashboardChart.tsx`、`backend/src/scm/routes/accounting-dashboard.ts`

## 7. Board report（`/scm/board-report`）

- 一个已经结束的月份，八张 A4：封面、P&L、12 个月趋势、Balance sheet、Cash flow、接到的订单、谁欠谁、采购 / 送货 / 售后。参考 Hookka 的 board report。
- 没有自己的算法：每个数字读现成的报表，一个读完才读下一个（数据库连接有限），全部 16 次。
- 回答的期间跟要的月份不一样就不显示；读不到的地方写明读不到和原因，不会写 0，也不会留着别的月份的数字。
- 账本开始之前的月份写 "not in the books"，不是 0。
- 售后要指定公司才读（售后预设是跨公司的），不会把两家公司混在一起。
- Download PDF 用浏览器的打印，一页一张；手机上是一张窄的长页，打印时还是 A4。
- 每张 A4 装不下的行合成 "Other"，合计仍然对得上。

代码：`frontend/src/pages/scm-v2/BoardReport.tsx`、`frontend/src/pages/scm-v2/board-report/`
