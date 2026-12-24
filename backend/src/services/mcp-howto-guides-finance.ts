import type { HowtoGuide } from "./mcp-howto-types";

export const FINANCE_GUIDES: HowtoGuide[] = [
  {
    id: "daily-bank-receipts",
    kind: "task",
    title: "Key in the money received in the bank today (Daily Bank cash book)",
    module: "Finance > Bank & cards",
    keywords: [
      "daily bank", "daily bank receipts", "bank receipts", "money received today", "cash book", "bank in today", "key in income", "online cash cheque received",
      "今天银行收到的钱", "银行收款", "每日银行", "银行进账", "现金簿", "填收款",
      "wang masuk bank", "terimaan bank", "resit bank harian", "buku tunai",
    ],
    purpose:
      "Types what came into each bank account on one day, as one total per way it came: Online, Cash, Cheque or a card terminal. It feeds the Board that shows each account's balance. It does not post to the ledger and does not mark any order or invoice as paid.",
    prerequisites: ["The account has a starting balance on or before that day.", "The day has come: money is typed once it is received."],
    who: "Finance.",
    permission: "Finance accounting area (scm.finance.accounting) to read; scm.payment_voucher.post to change.",
    page: "/scm/daily-bank-cashbook",
    sidebar: "Finance > Bank & cards > Daily Bank (cash book)",
    fields: [],
    steps: [
      { text: `Open Finance > Bank & cards > Daily Bank (cash book) and pick the day.`, page: "/scm/daily-bank-cashbook", highlight: null },
      { text: `Open "Receipts & starts".`, page: "/scm/daily-bank-cashbook", highlight: "Receipts & starts" },
      { text: `In the table, find the bank's row and the column for the way the money came. Type that day's total in RM.`, page: "/scm/daily-bank-cashbook", highlight: null },
      { text: `Click "Save" below the table. Only the cells you changed are saved.`, page: "/scm/daily-bank-cashbook", highlight: "Save" },
      { text: `Open "Board" and check the account's balance against the bank.`, page: "/scm/daily-bank-cashbook", highlight: "Board" },
    ],
    checkBefore: ["The day at the top is the day the money arrived.", "Each amount is the whole day's total for that way, not one customer's payment."],
    result: ["The Board counts the money on that day.", "Each cell keeps who typed it and its history."],
    warnings: ["Typing 0 clears a cell that was saved.", "Do not type payments out: approved payment vouchers come off by themselves."],
    undo: "Type the right total, or 0 to clear the cell. The history keeps both.",
    approvals: ["Through the AI, each entry waits for your own Approve in the ERP."],
    deadlines: [],
    commonMistakes: [
      { mistake: "The bank is not in the table.", fix: "Set its starting balance under Starting balances on the same tab first." },
      { mistake: "Recording a customer's payment here.", fix: "Record it on the order or as a receipt. This page is only the day's bank totals." },
    ],
    workedExample: "On 25/12/2026 RM 4,500.00 came into Maybank online and RM 800.00 in cash. Pick 25/12/2026, open Receipts & starts, type 4500 under Online and 800 under Cash on the Maybank row, then Save.",
    related: ["receipt-record", "supplier-payment"],
    nextStep: null,
    contact: "Finance / Accounts.",
  },
];
