import ts from "typescript";

export const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Path segment (first under /api, or under /api/scm) -> the AI Connector module switch it belongs to. */
export const MODULE_OF_SEGMENT = {
  "sales-orders": ["mfg-sales-orders", "so-amendments", "so-handover", "scan-so", "quotes", "slips", "scan-payment", "so-settings", "so-dropdown-options", "sofa-combos", "sofa-combo-presets", "sofa-quick-picks", "personal-quick-picks", "pwp-rules", "pwp-codes", "free-item-campaigns", "model-free-gifts", "dp-orders", "sales", "payment-backdate-requests", "sales-analysis", "venues"],
  delivery: ["delivery-orders-mfg", "delivery-planning", "delivery-planning-regions", "delivery-planning-row-marks", "delivery-planning-row-order", "delivery-jobs", "delivery-problems", "delivery-messages", "delivery-returns", "delivery-zones", "delivery-rate-cards", "delivery-fees", "delivery-amend-reasons", "delivery-residence-rules", "delivery-places", "delivery-remarks", "trips", "drivers", "helpers", "driver-leave", "lorries", "lorry-routes", "lorry-capacity", "localities", "saved-locations", "threepl-companies", "threepl-do-charges", "state-warehouse-mappings", "delivery-sheet", "scan-lorry-invoice"],
  fleet: ["fleet-maintenance", "fleet-work-order-files", "fleet-breakdown-files", "lorry-service-records"],
  purchasing: ["mfg-purchase-orders", "po-amendments", "grns", "scan-gr", "purchase-returns", "suppliers", "product-requests", "mrp", "mrp-supplier-picks", "mrp-supplier-lead-times", "mrp-lead-times", "purchase-consignment-orders", "purchase-consignment-receives", "purchase-consignment-returns", "scan-pi", "purchase-invoices"],
  consignment: ["consignment-orders", "consignment-notes", "consignment-returns"],
  inventory: ["inventory", "stock-takes", "stock-transfers", "warehouse", "fabric-tracking", "stockitems"],
  products: ["mfg-products", "product-models", "products", "categories", "maintenance-config", "fabric-library", "fabric-tier-addon", "special-addons", "upgrade-prices", "addons", "udf", "admin:scm"],
  accounting: ["accounting", "acc-events", "payment-vouchers", "payment-requests", "other-debtors", "ap-invoices", "sales-invoices", "credit-notes", "receipts", "autocount-outbox", "deposit-invoices", "official-docs", "currencies"],
  "service-cases": ["assr", "assr-form-intake"],
  projects: ["projects", "project-sales-bills", "project-forecast", "table-layouts", "venture-portal-feed", "brand-share", "region-share"],
  pos: ["pos-admin", "pos", "pos-pools", "pos-cart"],
  hr: ["hr", "hr:scm", "attendance", "staff"],
  communication: ["mail-center", "memos", "announcements", "meetings", "it-support", "assistant"],
  admin: ["users", "roles", "positions", "departments", "position-policy", "position-capabilities", "settings", "branding", "document-types", "admin", "print-preview"],
};

export const MODULES = [...Object.keys(MODULE_OF_SEGMENT), "other"];

/** The module switch a write path belongs to. */
export function moduleOf(path) {
  const scm = /^\/api\/scm\/([^/]+)/.exec(path);
  const seg = scm ? scm[1] : (/^\/api\/([^/]+)/.exec(path)?.[1] ?? "");
  const keys = scm ? [`${seg}:scm`, seg] : [seg];
  for (const [mod, segs] of Object.entries(MODULE_OF_SEGMENT)) if (keys.some((k) => segs.includes(k))) return mod;
  return "other";
}

const NEVER_SEGMENTS = {
  auth: "signing in, signing out and passwords are for the person only",
  totp: "the code step of signing in (two-factor) is for the person only",
  "field-pin": "a sign-in PIN is for the person only",
  mcp: "this is the AI Connector's own sign-in to the ERP",
  "mcp-admin": "these are the AI Connector's own settings, and the AI must never give itself more access",
  public: "this is a public page that people open without signing in",
  portal: "this is a public page for customers, not for staff",
  "supplier-portal": "suppliers do this themselves on the supplier portal",
  track: "customers do this themselves on the public tracking page",
  survey: "customers do this themselves on the public survey page",
  sync: "our systems do this between themselves, nobody does it by hand",
  connect: "our systems do this between themselves, nobody does it by hand",
  "chat-callback": "Houzs Connect sends the customer's answer here by itself, nobody does it by hand",
  "client-errors": "the screen sends this by itself when something goes wrong on it, nobody does it by hand",
  "page-speed": "the screen sends this by itself to say how long pages took, nobody does it by hand",
  presence: "the screen sends this by itself to show who is online, nobody does it by hand",
  push: "each person turns on notifications on their own phone or computer",
  "pos-device": "a till is connected to the ERP only by a person at that till",
  "delivery-sheet": "drivers do this themselves on their delivery sheet",
  "assr-form-intake": "customers fill in this public form themselves",
  branding: "the company's logo and printed details are changed by a person in the ERP: a wrong one goes out on every invoice",
  users: "it is part of a person's sign-in account, so that person or an admin changes it",
  roles: "roles decide what people may do, and the AI must never give anyone more access",
  agents: "one AI must not approve what another AI suggests",
  "postage-switch": "it shows or hides postage for everybody, so a person turns it on or off on Settings > Courier, where what is still open is listed first",
};

const NEVER_PATH = [
  [/\/(webhook|webhooks|cron|internal)(\/|$)/, "the ERP does this by itself, nobody does it by hand"],
  [/\/impersonate(\/|$)/, "opening the ERP as another person is done only by a person who holds that right"],
  [/\/(reset-password|resend-invite|require-password-change|invite|invitations)(\/|$)/, "invitations and passwords are handled only by a person"],
  [/\/threepl-logins(\/|$)/, "the sign-in of a 3PL company is handled only by a person"],
  [/\/totp(\/|$)/, "the code step of signing in (two-factor) is for the person only"],
  [/\/(tokens?|api-keys?|scan-token|share-token)(\/|$)/, "it makes a key (token) that opens the system, so only a person does it"],
  [/\/(upload|uploads|upload-url|upload-thumb|presign)(\/|$)/, "a file goes in on the ERP page; the AI can attach a photo or PDF only where it has a place for one (propose_attachment)"],
  [/\/([a-z]+-)*(web-session|session-exchange|login|logout)(\/|$)/, "signing in or out (a sign-in session) is for the person only"],
  [/\/([a-z]+-)*pins?(\/|$)/, "a PIN is set, reset or checked only by a person"],
  [/\/(secret|secrets|connection|connections|integration|integrations|drain|queue-undelivered|requeue|send-now|probe)(\/|$)/, "it changes or starts sending ERP data outside the company, so only a person does it"],
  [/\/([a-z]+-)*(push|sync|resync|pull)(-[a-z]+)*(\/|$)/, "sending data to or from another system by hand is done only by a person"],
  [/\/(share-link|share)(\/|$)/, "it makes a link that people outside the company can open, so only a person makes it"],
  [/\/([a-z]+-)*(track|sales|supplier|survey|public|portal|customer|guest|magic|access|download|view)-(link|links|token|tokens)(\/|$)/, "it makes a link that people outside the company can open, so only a person makes it"],
  [/^\/api\/meetings\/(links(\/|$)|meet-link$)/, "it makes a link that people outside the company can open, so only a person makes it"],
  [/^(?!\/api\/scm\/(mfg-purchase-orders|purchase-consignment-orders)\/:id\/send-to-supplier$).*\/(send|send-to-[a-z-]+|[a-z-]+-send)(\/|$)/, "it sends a message or document outside the company; the AI writes emails only through its own email steps, which you approve (propose_email, propose_mail_reply)"],
  [/\/(device|devices)\/(register|pair)|\/(pairing|pair|register-device)(\/|$)/, "a phone, till or other device is connected only by a person at that device"],
  [/^\/api\/admin\/health\/autocount\//, "sending to or from AutoCount by hand is for IT only, on the System Health page"],
  [/^\/api\/scm\/sofa-combos\/retire$/, "it removes sofa combos, which only a person does"],
  [/geoapify/, "each route plan costs money and only 5 a day are allowed, so a person starts it"],
  [/^\/api\/mail-center\/(compose|threads\/:[^/]+\/reply|outbox\/:[^/]+\/resend)$/, "the AI writes emails only through its own email steps, which you approve (propose_email, propose_mail_reply)"],
  [/^\/api\/assr\/:[^/]+\/notes$/, "the AI adds a note only through its own note step (propose_note)"],
  [/^\/api\/(settings\/email|mail-center\/test-inject)(\/|$)/, "email settings and test emails are for a person only"],
];

/** Owner rule 2026-12-15, narrowed 2026-12-22: a removal reaches the AI only where the owner opened that one route by name, at high tier. */
export const DELETE_REASON = "the AI may remove something only where the company has opened that action, and this one is not opened";
/** Words that, in a path segment or a `{a|b}` alternative, name an action that removes or deletes a record or row. Kept in step with mcp-route-catalog.ts. */
export const DELETE_WORDS = ["delete", "deleted", "remove", "removed", "removal", "purge", "discard", "erase", "destroy", "wipe", "trash", "unlink", "detach", "clear", "archive", "archived", "hide", "hidden", "retire"];

/** Archiving a part of a record (an attachment, an activity, a logistics line) is how the UI removes it: a delete under another name (review 2026-12-15). Kept in step with mcp-route-catalog.ts. */
export const ARCHIVE_AS_REMOVE = /\/(attachments|activity|activities|logistics|photos?|files?|notes?|comments?|lines?|items?)\/[^/]+\/archive$/;

/** Is this write a delete: an HTTP DELETE, a path whose words say delete or remove (route param names are ignored, their `{a|b}` alternatives are not), or archiving part of a record. */
export function isDeleteAction(method, path) {
  if (String(method).toUpperCase() === "DELETE") return true;
  if (ARCHIVE_AS_REMOVE.test(String(path))) return true;
  const words = String(path).replace(/:[A-Za-z_][A-Za-z0-9_]*/g, " ").toLowerCase().split(/[^a-z]+/);
  return words.some((w) => DELETE_WORDS.includes(w));
}

/** Body keys that send mail to recipients the AI picks, or point the ERP at another system (review 2026-12-15). */
const SEND_KEYS = /^(bcc|cc|from_?address|fromAddress)$/i;
const INTEGRATION_KEYS = /^(url|uri|endpoint|webhook_?url|webhookUrl|webhook|callback_?url|callbackUrl|base_?url|baseUrl|secret|client_?secret|clientSecret|api_?key|apiKey|companies)$/i;

/**
 * Staff-account routes the owner opened at high tier (2026-12-15, "every system function must be operable through MCP"):
 * an invitation and its resends, and which companies a member may open. Each runs only with its reviewed check in
 * mcp-route-reviews.ts. Password, 2FA, sign-in and impersonation routes stay never.
 */
export const OWNER_OPENED_ACCOUNT_ROUTES = {
  "POST /api/users/invite": "invitations and passwords are handled only by a person",
  "POST /api/users/invitations/:id/resend": "invitations and passwords are handled only by a person",
  "POST /api/users/:id/resend-invite": "invitations and passwords are handled only by a person",
  "PUT /api/users/:id/companies": "companies",
};

/**
 * Pulls and recomputes the owner opened (audit of 405e09a34, 2026-12-17): each reads AutoCount or the ERP's own rows
 * and writes only inside the ERP; nothing is sent out. Their path says sync or push, so the path rule would close them.
 */
export const OWNER_OPENED_INTERNAL_SYNC = {
  "POST /api/projects/:id/finance/resync": "sending data to or from another system by hand is done only by a person",
  "POST /api/projects/:id/sales-reports/resync": "sending data to or from another system by hand is done only by a person",
  "POST /api/assr/resync-so/:docNo": "sending data to or from another system by hand is done only by a person",
  "POST /api/assr/sync-delivery-orders": "sending data to or from another system by hand is done only by a person",
  "POST /api/pos-admin/events/:projectId/push": "sending data to or from another system by hand is done only by a person",
};

/**
 * Routes that stay shut whatever an override says (owner 2026-12-22, "全部开放", with these named back to him as
 * still closed): anything whose answer is a credential or a public link, a machine or customer-facing route, another
 * AI's proposals, and the AI Connector's own switches - an AI must never widen its own permissions.
 * Kept in step with MUST_NEVER_OPEN in src/services/mcp-route-catalog.ts; a test compares the two.
 */
export const MUST_NEVER_OPEN = [
  [/^\/api\/(auth|totp|mcp|mcp-admin|public|portal|supplier-portal|track|survey|sync|connect|chat-callback|client-errors|page-speed|presence|push|pos-device|delivery-sheet|assr-form-intake|agents|venture-portal-feed)(\/|$)/, "it belongs to signing in, to customers, to our systems or to the AI Connector itself, so the AI stays out of it"],
  [/^\/api\/scm\/(autocount-outbox|venture-portal-feed)(\/|$)/, "it sends ERP data outside the company by hand, so only a person does it"],
  [/\/([a-z]+-)*(impersonate|totp|web-session|session-exchange|login|logout|webhook|webhooks|cron|internal|pair|pairing|register-device)(\/|$)/, "it opens the system or belongs to a machine, so only a person does it"],
  [/\/(device|devices)\/(register|pair)(\/|$)|\/(terminals|devices)\/:[^/]+\/(pairing|reconnect-approve)(\/|$)/, "a phone, till or other device is connected only by a person at that device"],
];

/** Why this path may never be opened to the AI, or null. */
export function neverOpenable(path) {
  for (const [re, why] of MUST_NEVER_OPEN) if (re.test(String(path))) return why;
  return null;
}

/** The never rules no reviewed override can lift: deletes, integrations and pushes, mail sends and notes outside their named tools. */
export function hardNever(route) {
  const { method, path } = route;
  if (isDeleteAction(method, path)) return DELETE_REASON;
  const seg = (/^\/api\/scm\/([^/]+)/.exec(path) ?? /^\/api\/([^/]+)/.exec(path))?.[1] ?? "";
  if (HARD_NEVER_SEGMENTS[seg]) return HARD_NEVER_SEGMENTS[seg];
  const opened = OWNER_OPENED_ACCOUNT_ROUTES[`${method} ${path}`] ?? OWNER_OPENED_INTERNAL_SYNC[`${method} ${path}`];
  for (const [re, why] of NEVER_PATH) if (re.test(path) && why !== opened) return why;
  const body = Array.isArray(route.body) ? route.body : [];
  if (body.some((k) => SEND_KEYS.test(k))) return "it sends to people the AI would pick; the AI writes emails only through its own email steps, which you approve (propose_email, propose_mail_reply)";
  if (body.some((k) => INTEGRATION_KEYS.test(k) && !(opened === "companies" && k === "companies"))) return "it changes where ERP data is sent outside the company, so only a person does it";
  return null;
}

const HARD_NEVER_SEGMENTS = {
  "venture-portal-feed": "it sends ERP data to the Venture Portal outside the ERP, so only a person does it",
  "autocount-outbox": "what goes to AutoCount is sent again or stopped only by a person",
};

const HIGH_MODULES = new Set(["accounting"]);
const HIGH_PATH = [
  [/\/(cancel|cancel-request|void|reverse|reversal|reset|revoke|unpost|undo|reopen|merge|revert|unsubmit|unconfirm|unapprove)(-[a-z-]+)?(\/|$)/, "cancel / void / reverse / revert / reset"],
  [/\{[^}]*(cancel|void|reverse|revert|decide|decision)[^}]*\}/, "cancel / void / reverse / revert / reset"],
  [/\/(archive|unarchive)(\/|$)/, "archive or unarchive a whole record"],
  [/(rate-cards|override-levels|item-kpi|threepl-do-charges|trip-pay|^\/api\/hr\/attendance$|incentive|bonus|allowance|delivery-fees|\/finance(\/|$))/, "money: rates, pay, fees, charges, finance or KPI pay"],
  [/(\/by-user\/|\/scope(-[a-z]+)?(\/|$)|\/access(\/|$))/, "who sees what: a person's scope or access"],
  [/(payment|receipt|refund|invoice|credit-note|debit-note|bank|journal|commission|knock-off|deposit|ledger|cash|petty|payout|settle)/, "money"],
  [/(salary|payroll|payslip|epf|socso|penalt|claims?\/.*\/pay)/, "salary, payroll or penalties"],
  [/\{[^}]*(approve|reject|revoke|restore|import)[^}]*\}/, "approve / reject / import / restore / bulk"],
  [/(\/users|\/roles|\/positions|permission|page-access|position-policy|position-capabilities|\/access(\/|$)|\/departments)/, "users, roles, permissions or access"],
  [/(broadcast|bulk-email|bulk-send|notify-all|blast|mass-|\/announcements)/, "mass send"],
  [/\/([a-z]+-)*(approve|approved|approval|approvals|reject|rejected|decide|decision|review|import|imports|restore|bulk|backup|backups)(-[a-z]+)*(\/|$)/, "approve / reject / import / restore / bulk"],
];

/** Body keys that make a whole route high (review 2026-12-15): a decision carried in the body, a person's access. Money and status keys are raised per call at run time (mcp-route-writes.ts tierFor). */
const HIGH_BODY = [
  [/^(decision|action|verdict|outcome)$/i, "a decision carried in the body (approve / reject / cancel)"],
  [/^(role|role_?id|roleId|permissions?|page_?access|pageAccess|is_?admin|isAdmin|assigned_?user_?id|assignedUserId|user_?ids?|userIds|department_?ids?|departmentIds|departments|scope|scope_?level|scopeLevel)$/i, "who sees what: a person's scope or access"],
];

/**
 * The tier a write route gets before the reviewed overrides: never (not exposed, with the reason), high
 * (second confirm + the module's high-risk switch) or normal.
 */
export function heuristicTier(route) {
  const { method, path, auth, binary } = route;
  const hard = hardNever(route);
  if (hard) return { tier: "never", reason: hard };
  const seg = (/^\/api\/scm\/([^/]+)/.exec(path) ?? /^\/api\/([^/]+)/.exec(path))?.[1] ?? "";
  const top = /^\/api\/([^/]+)/.exec(path)?.[1] ?? "";
  if (Object.hasOwn(NEVER_SEGMENTS, top)) return { tier: "never", reason: NEVER_SEGMENTS[top] };
  if (Object.hasOwn(NEVER_SEGMENTS, seg)) return { tier: "never", reason: NEVER_SEGMENTS[seg] };
  if (!path.startsWith("/api/")) return { tier: "never", reason: "it is a public page, not something staff change" };
  if (auth !== "AUTHENTICATED_MIDDLEWARE") return { tier: "never", reason: "a 3PL company, a customer or another system does this, not staff" };
  if (binary) return { tier: "never", reason: "a file goes in on the ERP page; the AI can attach a photo or PDF only where it has a place for one (propose_attachment)" };
  if (HIGH_MODULES.has(moduleOf(path))) return { tier: "high", reason: "money (accounting)" };
  for (const [re, why] of HIGH_PATH) if (re.test(path)) return { tier: "high", reason: why };
  const body = Array.isArray(route.body) ? route.body : [];
  for (const [re, why] of HIGH_BODY) if (body.some((k) => re.test(k))) return { tier: "high", reason: why };
  return { tier: "normal", reason: "" };
}

const PERM_GATE = /\b(requirePermission|requireHouzsPerm|requireAnyPermission|requirePageAccess|scmAreaGuard|requireHrRead|requireScmAccess|requirePermissionOrSalesDirector|requirePageAccessOrSalesView|requireItPages|requireLayoutManager|requireServiceCaseAccess|cancelApprovalGuard)\b/g;

/** The text inside the balanced parentheses that start at `at`, or "" when there is no call. Nested option objects (a writeBypass arrow) stay inside. */
function callArgs(text, at) {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== "(") return "";
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === "(") depth++;
    else if (text[j] === ")" && --depth === 0) return text.slice(i + 1, j);
  }
  return text.slice(i + 1);
}
const STRINGS = /["'`]([A-Za-z0-9_.:*-]+)["'`]/g;

/**
 * The permission gates on a route, from the mount, router and route middleware text. Each is
 * `{kind, args, writeLevel?}`; kinds the AI Connector can evaluate are listed in EVALUABLE_GATES.
 */
export function parseGates(text) {
  const out = [];
  const src = String(text ?? "");
  for (const m of src.matchAll(PERM_GATE)) {
    const kind = m[1];
    const inner = callArgs(src, m.index + m[0].length);
    const args = [...inner.matchAll(STRINGS)].map((s) => s[1]);
    const g = { kind, args: kind === "scmAreaGuard" ? args.slice(0, 1) : args };
    if (kind === "scmAreaGuard") {
      const wl = /writeLevel:\s*["'](\w+)["']/.exec(inner);
      if (wl) g.writeLevel = wl[1];
      if (/writeBypass/.test(inner)) g.writeBypass = true;
    }
    if (kind === "requirePageAccess" && args.length < 2) g.args = [args[0], "partial"];
    if (!out.some((o) => JSON.stringify(o) === JSON.stringify(g))) out.push(g);
  }
  return out;
}

export const EVALUABLE_GATES = new Set(["requirePermission", "requireHouzsPerm", "requireAnyPermission", "requirePageAccess", "scmAreaGuard", "requireHrRead", "requireScmAccess"]);

/** The GET that reads a write's document as the person, or null: the same path, else the path cut back to its last `:param`. */
export function beforeReader(path, getPaths) {
  if (!path.includes("/:")) return null;
  const shape = (p) => p.replace(/\/:[^/]+/g, "/:_");
  const shapes = new Set([...getPaths].map(shape));
  const parts = path.split("/");
  for (let n = parts.length; n > 0; n--) {
    const cand = parts.slice(0, n).join("/");
    if (!/\/:[^/]+$/.test(cand)) continue;
    if (shapes.has(shape(cand))) return cand;
  }
  return null;
}

const JSON_READ = /c\.req\s*\.\s*json\b|\b(readBody|readJson|jsonBody|bodyOf|safeJson|parseJson|configBody)\s*\(/;

/** Is the variable the ANSWER of a helper that was given the body (or the request), rather than the body itself? Its fields are then the helper's, never the request's. */
function bodyHandedOn(init, sf) {
  let n = init;
  while (ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) n = ts.isBinaryExpression(n) ? n.left : n.expression;
  if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return false;
  if (/^(readBody|readJson|jsonBody|safeJson|parseJson)$/.test(n.expression.text)) return false;
  return true;
}

function nodeText(n, sf) {
  return n.getText(sf);
}

function objectLiteralKeys(node, sf, byName, depth) {
  if (!node || depth > 4) return null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return objectLiteralKeys(node.expression, sf, byName, depth);
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && callee.text === "patchOf") return objectLiteralKeys(node.arguments[0], sf, byName, depth + 1);
    if (ts.isPropertyAccessExpression(callee)) {
      const name = callee.name.text;
      if (name === "object" && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        return node.arguments[0].properties.map((p) => (p.name ? p.name.getText(sf).replace(/^["']|["']$/g, "") : "")).filter(Boolean);
      }
      const base = objectLiteralKeys(callee.expression, sf, byName, depth + 1);
      if (!base) return null;
      if (name === "extend" || name === "merge") {
        const more = node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0]) ? node.arguments[0].properties.map((p) => p.name?.getText(sf) ?? "").filter(Boolean) : objectLiteralKeys(node.arguments[0], sf, byName, depth + 1);
        return more ? [...base, ...more] : null;
      }
      if (name === "omit" || name === "pick") {
        const sel = node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0]) ? node.arguments[0].properties.map((p) => p.name?.getText(sf) ?? "") : [];
        return name === "pick" ? base.filter((k) => sel.includes(k)) : base.filter((k) => !sel.includes(k));
      }
      return base;
    }
  }
  if (ts.isIdentifier(node) && byName.has(node.text)) return objectLiteralKeys(byName.get(node.text), sf, byName, depth + 1);
  return null;
}

/** Top-level `const X = ...` initialisers and function declarations of a file, by name. */
export function topLevelDecls(sf) {
  const values = new Map();
  const fns = new Map();
  const imports = new Map();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.moduleSpecifier.text.startsWith(".") && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
      for (const el of st.importClause.namedBindings.elements) imports.set(el.name.text, { from: st.moduleSpecifier.text, name: (el.propertyName ?? el.name).text });
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) values.set(d.name.text, d.initializer);
    } else if (ts.isFunctionDeclaration(st) && st.name) fns.set(st.name.text, st);
  }
  return { values, fns, imports };
}

/** The handler refuses a writer who does not hold the sales order's edit lock. */
export const NEEDS_SO_LEASE = /\brequireSoLineWriteLease\s*\(/;

/** The source a handler runs, three calls deep (same-file and imported functions), to tell whether it inserts or prunes rows. */
export function writeReach(handler, sf, decls, openImport) {
  const seen = new Set();
  const parts = [];
  const walk = (node, nsf, ndecls, nopen, depth) => {
    if (seen.has(node)) return;
    seen.add(node);
    parts.push(nodeText(node, nsf));
    if (depth >= 3) return;
    ts.forEachChild(node, function visit(n) {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const name = n.expression.text;
        const local = ndecls.fns.get(name) ?? ndecls.values.get(name);
        if (local && (ts.isFunctionDeclaration(local) || ts.isArrowFunction(local) || ts.isFunctionExpression(local))) walk(local, nsf, ndecls, nopen, depth + 1);
        const imp = ndecls.imports.get(name);
        const other = imp && nopen ? nopen(imp.from) : null;
        const fn = other ? other.decls.fns.get(imp.name) ?? other.decls.values.get(imp.name) : null;
        if (fn && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) walk(fn, other.sf, other.decls, other.open ?? nopen, depth + 1);
      }
      ts.forEachChild(n, visit);
    });
  };
  walk(handler, sf, decls, openImport, 0);
  return parts.join("\n");
}

/**
 * What a handler does with the request: the JSON body keys it reads (null = cannot be listed statically,
 * e.g. a dynamic `body[k]` or the whole body handed on), whether it takes a binary body, and its audit.
 */
export function handlerFacts(handler, sf, decls, openImport, nested = false) {
  const facts = { bodyKeys: [], binary: false, audit: "none", inserts: false, prunes: false, removes: false };
  if (!handler) return { ...facts, bodyKeys: null };
  const own = nodeText(handler, sf);
  const helperNodes = [];
  ts.forEachChild(handler, function visit(n) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const f = decls.fns.get(n.expression.text) ?? decls.values.get(n.expression.text);
      if (f && (ts.isFunctionDeclaration(f) || ts.isArrowFunction(f) || ts.isFunctionExpression(f))) helperNodes.push(f);
    }
    ts.forEachChild(n, visit);
  });
  const all = [own, ...helperNodes.map((f) => nodeText(f, sf))].join("\n");
  facts.readsBody = JSON_READ.test(all) || /c\.req\s*\.\s*text\b/.test(all);
  if (/c\.req\s*\.\s*(formData|parseBody|arrayBuffer|blob)\b|c\.req\.raw\.body|\breadForm\s*\(/.test(own)) facts.binary = true;
  const reach = writeReach(handler, sf, decls, openImport);
  facts.inserts = INSERTS_ROWS.test(reach);
  facts.prunes = PRUNES_ROWS.test(reach);
  facts.removes = REMOVES_ROWS.test(reach);
  facts.soLease = NEEDS_SO_LEASE.test(reach);
  facts.removeHit = facts.removes ? (reach.match(new RegExp(`.{0,60}(${REMOVES_ROWS.source}).{0,40}`)) ?? [""])[0].trim() : "";
  facts.pruneHit = facts.prunes ? (reach.match(new RegExp(`.{0,80}(${PRUNES_ROWS.source}).{0,60}`)) ?? [""])[0] : "";

  const auditCall = /\b(recordEntityAudit|recordSoAudit|audit|writeAudit|consignmentAudit|recordChartAudit|recordAllocationAudit|recordKnockOffAudit|recordModelMergeAudit|auditRowWrite|soAudit|emitMirrorAudit|withDoStatusAudit)\s*\(/;
  if (auditCall.test(all)) facts.audit = /fieldChanges|field_changes|\bbefore\b[\s\S]{0,400}\bafter\b|\bdiffFields\b|\bchanges\s*:/.test(all) ? "before+after" : "after";

  if (!JSON_READ.test(own)) {
    const inner = helperNodes.find((f) => JSON_READ.test(nodeText(f, sf)));
    if (!inner || nested) return facts;
    const sub = handlerFacts(inner, sf, decls, openImport, true);
    return { ...facts, bodyKeys: sub.bodyKeys, binary: facts.binary || sub.binary, inserts: facts.inserts || sub.inserts, prunes: facts.prunes || sub.prunes, removes: facts.removes || sub.removes, soLease: facts.soLease || sub.soLease };
  }
  const bodyNames = new Set();
  const keys = new Set();
  let unknown = false;
  const schemaByName = (name) => {
    if (decls.values.has(name)) return objectLiteralKeys(decls.values.get(name), sf, decls.values, 0);
    const imp = decls.imports.get(name);
    const other = imp && openImport ? openImport(imp.from) : null;
    const node = other?.decls.values.get(imp.name);
    return node ? objectLiteralKeys(node, other.sf, other.decls.values, 0) : null;
  };
  ts.forEachChild(handler, function find(n) {
    if (ts.isVariableDeclaration(n) && n.initializer && JSON_READ.test(nodeText(n.initializer, sf))) {
      if (bodyHandedOn(n.initializer, sf)) unknown = true;
      else if (ts.isIdentifier(n.name)) bodyNames.add(n.name.text);
      else if (ts.isObjectBindingPattern(n.name)) {
        for (const el of n.name.elements) {
          if (el.dotDotDotToken) unknown = true;
          else keys.add((el.propertyName ?? el.name).getText(sf));
        }
      }
      const init = nodeText(n.initializer, sf);
      const parsed = /([A-Za-z_$][\w$]*)\s*\.\s*(safeParse|parse)\s*\(/.exec(init);
      if (parsed) {
        const k = schemaByName(parsed[1]);
        if (k) k.forEach((x) => keys.add(x));
        else unknown = true;
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && JSON_READ.test(nodeText(n.right, sf))) bodyNames.add(n.left.text);
    ts.forEachChild(n, find);
  });
  if (bodyNames.size === 0 && keys.size === 0 && !unknown) return { ...facts, bodyKeys: null };
  ts.forEachChild(handler, function use(n) {
    if (ts.isIdentifier(n) && bodyNames.has(n.text)) {
      const p = n.parent;
      if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isBindingElement(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p) || ts.isParameter(p)) && p.name === n) return;
      if (ts.isBindingElement(p) && p.propertyName === n) return;
      if (ts.isVariableDeclaration(p) && p.name === n) return;
      if (ts.isBinaryExpression(p) && p.left === n) return;
      if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAccessChain?.(p)) && p.expression === n) keys.add(p.name.text);
      else if (ts.isElementAccessExpression(p) && p.expression === n) {
        if (ts.isStringLiteralLike(p.argumentExpression)) keys.add(p.argumentExpression.text);
        else unknown = true;
      } else if (ts.isVariableDeclaration(p) && p.initializer === n && ts.isObjectBindingPattern(p.name)) {
        for (const el of p.name.elements) {
          if (el.dotDotDotToken) unknown = true;
          else keys.add((el.propertyName ?? el.name).getText(sf));
        }
      } else if (ts.isCallExpression(p) && p.arguments.includes(n)) {
        const callee = nodeText(p.expression, sf);
        const sm = /^([A-Za-z_$][\w$]*)\.(safeParse|parse)$/.exec(callee);
        const k = sm ? schemaByName(sm[1]) : null;
        if (k) k.forEach((x) => keys.add(x));
        else if (!/^(JSON\.stringify|console\.\w+|Object\.keys|Array\.isArray|String|Number|Boolean)$/.test(callee)) unknown = true;
      } else if (ts.isTypeOfExpression(p) || ts.isPrefixUnaryExpression(p) || ts.isBinaryExpression(p) || ts.isIfStatement(p) || ts.isConditionalExpression(p)) {
      } else if (ts.isAsExpression(p) || ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p)) {
        unknown = true;
      } else unknown = true;
    }
    ts.forEachChild(n, use);
  });
  return { ...facts, bodyKeys: unknown ? null : [...keys].sort() };
}

/** The route call (`router.verb(path, ...)`) that starts on `line` of a parsed file. */
export function routeCallAt(sf, line, verb) {
  let hit = null;
  ts.forEachChild(sf, function visit(n) {
    if (hit) return;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === verb) {
      const l = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      if (l === line) {
        hit = n;
        return;
      }
    }
    ts.forEachChild(n, visit);
  });
  return hit;
}

/** The function a route call hands its request to: an inline function, or a named one declared in the file. */
export function resolveHandler(call, decls, openImport) {
  const last = call.arguments.at(-1);
  if (!last) return null;
  if (ts.isArrowFunction(last) || ts.isFunctionExpression(last)) return { fn: last, decls: null };
  if (ts.isIdentifier(last)) {
    const d = decls.fns.get(last.text) ?? decls.values.get(last.text);
    if (d && (ts.isFunctionDeclaration(d) || ts.isArrowFunction(d) || ts.isFunctionExpression(d))) return { fn: d, decls: null };
    const imp = decls.imports.get(last.text);
    const other = imp ? openImport(imp.from) : null;
    const od = other ? other.decls.fns.get(imp.name) ?? other.decls.values.get(imp.name) : null;
    if (od && (ts.isFunctionDeclaration(od) || ts.isArrowFunction(od) || ts.isFunctionExpression(od))) return { fn: od, decls: other.decls, sf: other.sf };
  }
  if (ts.isCallExpression(last)) {
    const fn = last.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
    if (fn) return { fn, decls: null };
  }
  return null;
}

/** Minimal CSV reader (quoted fields, doubled quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0]);
}

/** A handler that adds rows (review 2026-12-15: only such a route may declare newLists). */
export const INSERTS_ROWS = /\.insert\s*\(|\bINSERT\s+INTO\b|\.rpc\(\s*['"`]\w*(insert|create|add)\w*['"`]/i;
/**
 * A handler that switches off, deletes, stamps or overwrites rows it was not sent (review 2026-12-15: never with newLists).
 * A heuristic over the source, not a proof: a whole JSON column overwrite is only caught when the column has a list-like
 * name, and a diff computed in JS is only caught when it ends in a delete filtered by a list. The runtime droppedRows
 * check (a list is refused unless listKeys checks it or newLists names it) stays the real guard.
 */
export const REMOVES_ROWS = new RegExp([
  /\bdeactivate\w*\s*\(/.source,
  /\b(is_active|isActive)\s*[:=]\s*(false|0)\b|\bactive\s*[:=]\s*false\b/.source,
  /\bstatus\s*[:=]\s*['"`](inactive|disabled|archived|retired|deleted|removed)['"`]/.source,
  /\b(deleted|archived|removed|retired)_?[aA]t\s*[:=]\s*(new Date|\w*[nN]ow\w*\s*\(|Date\.now|CURRENT_TIMESTAMP|datetime\(\s*['"`]now|sql`now)/.source,
  /\.(update|delete)\((?:(?!\.eq\(\s*['"`]id['"`])[^;]){0,400}(\.not\(\s*['"`]\w+['"`]\s*,\s*['"`]in['"`]|notInArray\s*\()/.source,
  /\.filter\(\s*['"`]\w+['"`]\s*,\s*['"`]not\.in['"`]/.source,
  /\.delete\(\)[^;]{0,200}\.in\(|\w*In\(\s*[^;]{0,120}\.delete\(\)/.source,
  /\b(UPDATE|DELETE)\b[^;]{0,400}(\bNOT IN\b|<>\s*ALL\s*\()/.source,
].join("|"));
/** An overwrite of rows the handler was not sent: a plain upsert (no ignoreDuplicates) or a list-named JSON column set whole. */
export const OVERWRITES_ROWS = new RegExp([
  /\.from\(\s*['"`](?!\w*(queue|log|cache|outbox))\w+['"`]\s*\)\s*\.upsert\((?![^;]{0,600}ignoreDuplicates\s*:\s*true)/.source,
  /\.update\(\s*\{\s*(\w+_)?(config|settings|rules|items|lines|slots|gifts|entries|reasons|options|variants|targets|members)\s*[:,}]/.source,
].join("|"));
export const PRUNES_ROWS = new RegExp(`${REMOVES_ROWS.source}|${OVERWRITES_ROWS.source}`);

/** A file, signature or data URI carried in the body (review 2026-12-15): never catalogued, so never sent by the AI. Kept in step with BINARY_KEY in mcp-route-writes.ts. */
export const BINARY_KEY = /base64|b64|^signature/i;

/** The route with every binary or signature key taken out of its catalogued body. */
export function withoutBinaryKeys(entry) {
  if (!Array.isArray(entry.body)) return entry;
  const out = { ...entry, body: entry.body.filter((k) => !BINARY_KEY.test(k)) };
  if (entry.types) out.types = Object.fromEntries(Object.entries(entry.types).filter(([k]) => !BINARY_KEY.test(k)));
  if (entry.requireKeys) out.requireKeys = entry.requireKeys.filter((k) => !BINARY_KEY.test(k));
  return out;
}

/** Apply the reviewed overrides file on top of the generated facts. */
export function applyOverride(entry, ov) {
  if (!ov) return entry;
  const out = { ...entry };
  if (ov.tier) out.tier = ov.tier;
  if (ov.reason !== undefined) out.reason = ov.reason;
  if (ov.body !== undefined) out.body = ov.body;
  if (ov.before !== undefined) out.before = ov.before;
  if (ov.audit !== undefined) out.audit = ov.audit;
  if (ov.replacesRows !== undefined) out.replacesRows = ov.replacesRows;
  if (ov.listKeys !== undefined) out.listKeys = ov.listKeys;
  for (const k of ["readKeys", "current", "sends", "keepMapKeys", "requireBody", "requireBodyWhy", "toFrom", "contactLocked", "attachPdf", "refuseValues", "refuseKeys", "refuseKeysWhy", "plainKeys", "review", "opensKeys", "inList", "newLists", "requireAll", "types", "inputLists", "requireKeys", "keepAsBefore", "removes", "typed", "cardNotes", "needsSlip", "rowsNeed", "mustHave", "reviewShows", "namedBy", "warn", "headline", "plainToo"]) if (ov[k] !== undefined) out[k] = ov[k];
  if (ov.addGates) out.gates = [...out.gates, ...ov.addGates];
  out.reviewed = true;
  /* Owner 2026-12-22 (全部开放): a route he named stays shut only on the MUST_NEVER_OPEN list; everything else he
     opened runs at high, so it waits for his own Approve click in the ERP. */
  if (ov.open) {
    out.opened = true;
    out.tier = "high"; // every opened action waits for the person's own Approve in the ERP
    delete out.reason; // ov.reason is why it was once shut: a note for the next reviewer, never words for the card
    if (ov.cardReason) out.reason = ov.cardReason;
    const shut = neverOpenable(out.path);
    if (shut) {
      out.tier = "never";
      out.reason = shut;
      delete out.opened;
    }
    return out;
  }
  const hard = hardNever(out);
  if (hard) {
    out.tier = "never";
    out.reason = hard;
  }
  return out;
}
