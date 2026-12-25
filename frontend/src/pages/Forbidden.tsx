import { Link, useNavigate } from "react-router-dom";
import { ShieldOff, ArrowLeft, Home } from "lucide-react";
import { Button } from "../components/Button";
import { CLOSED_PAGE } from "../lib/closedPage";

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
 * A page this person may not open, or an address with no page. The address stays as it is.
 * `page` is the right that was missing: the person reads the menu name it belongs to, never the right itself.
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
  const headline = isForbidden ? (name ? `You can't open ${name}` : CLOSED_PAGE.title) : "Page not found";
  const body = reason ?? (isForbidden ? CLOSED_PAGE.body : "There is no page at this address. Check the link, or go back.");

  return (
    <div data-page={page} className="flex min-h-[70vh] items-center justify-center px-4 py-12">
      <div className="w-full max-w-md text-center">
        <div className="mx-auto mb-5 inline-flex h-14 w-14 items-center justify-center rounded-full border border-border bg-surface text-ink-muted">
          <ShieldOff size={26} strokeWidth={1.5} />
        </div>
        <h1 className="font-display text-[24px] font-extrabold tracking-tight text-ink">
          {headline}
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-ink-secondary">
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
              Home
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
