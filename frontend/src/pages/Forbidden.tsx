import { Link, useNavigate } from "react-router-dom";
import { ShieldOff, ArrowLeft, Home } from "lucide-react";
import { Button } from "../components/Button";

const MENU_NAMES: Record<string, string> = {
  "it.view": "IT pages",
  projects: "Projects",
  "projects.finances": "Project finances",
  "projects.maintenance": "Project Maintenance",
  "reports.fair": "the fair report",
  sales: "Sales Entries",
  "scm.procurement": "Procurement",
  "scm.sales.orders": "Sales Orders",
  "scm.sales.returns": "Delivery Returns",
  "scm.sales.delivery": "Delivery Orders",
  "scm.sales.invoices": "Sales Invoices",
  "scm.warehouse": "Warehouse",
  "scm.transportation": "Transportation",
  "scm.finance": "Finance",
  "scm.consignment": "Consignment",
  scm: "Supply Chain",
  service_cases: "Service Cases",
  settings: "System Settings",
  team: "Team",
  users: "Team",
};

function menuName(page: string): string | null {
  const parts = page.split(" / ")[0].split(".");
  for (let n = parts.length; n > 0; n--) {
    const found = MENU_NAMES[parts.slice(0, n).join(".")];
    if (found) return found;
  }
  return null;
}

/**
 * Generic access-denied / error page. Renders inline (URL unchanged)
 * when a route's PageGuard rejects the user, or when a handler wants
 * to surface a hard "no" without sending them home silently.
 *
 * Three modes via props:
 *   - default                 → "Access denied"
 *   - kind="forbidden"        → 403-flavoured copy
 *   - kind="not-found"        → 404-flavoured copy (use from generic
 *                                error boundaries / catch-all routes)
 */
export function Forbidden({
  kind = "forbidden",
  page,
  reason,
}: {
  kind?: "forbidden" | "not-found";
  page?: string;
  reason?: string;
}) {
  const navigate = useNavigate();

  const isForbidden = kind === "forbidden";
  const name = page ? menuName(page) : null;
  const headline = isForbidden ? (name ? `You can't open ${name}` : "You can't open this page") : "Page not found";
  const body =
    reason ??
    (isForbidden
      ? "Your role does not include this page. Ask your manager or your system administrator to give you access."
      : "We couldn't find what you were looking for. Check the link or head back to the dashboard.");

  return (
    <div className="flex min-h-[70vh] items-center justify-center px-4 py-12">
      <div className="w-full max-w-md text-center">
        <div className="mx-auto mb-5 inline-flex h-14 w-14 items-center justify-center rounded-full border border-border bg-surface text-ink-muted">
          <ShieldOff size={26} strokeWidth={1.5} />
        </div>
        <h1 className="font-display text-[24px] font-extrabold tracking-tight text-ink">
          {headline}
        </h1>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
          {body}
        </p>
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button
            variant="secondary"
            icon={<ArrowLeft size={14} />}
            onClick={() => {
              if (window.history.length > 1) navigate(-1);
              else navigate("/", { replace: true });
            }}
          >
            Go back
          </Button>
          <Link to="/">
            <Button variant="primary" icon={<Home size={14} />}>
              Dashboard
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
