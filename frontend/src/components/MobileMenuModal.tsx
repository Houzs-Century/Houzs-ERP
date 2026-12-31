import { useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { X, ShieldCheck, Bell, type LucideIcon } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { useTodoCount } from "../hooks/useTodoCount";
import { NAV_TABS, type NavTab } from "./Sidebar";
import { collapsedEntryTo, makeNavFilter } from "./navFilter";
import { readLastReport } from "../pages/scm-v2/reports/lastReport";
import { cn } from "../lib/utils";

/** The menu behind the middle button of MobileTabBar. Downloaded when someone opens it. */
export function MobileMenuModal({ onClose }: { onClose: () => void }) {
  const { can, pageAccess, user } = useAuth();
  const navigate = useNavigate();
  const todoCount = useTodoCount().total;

  const filterTab = makeNavFilter({ user, can, pageAccess });

  const visibleTabs = NAV_TABS.map(filterTab).filter(
    (t): t is NavTab => t !== null,
  );

  function go(to: string) {
    navigate(to);
    onClose();
  }

  function renderCollapsed(t: NavTab) {
    const to = collapsedEntryTo(t.children ?? [], readLastReport());
    return to ? renderCard({ ...t, children: undefined, to }) : null;
  }

  function renderCard(t: NavTab, badge?: number) {
    if (!t.to) return null;
    const Icon = t.icon;
    return (
      <button
        key={t.to}
        onClick={() => go(t.to!)}
        className={cn(
          "group flex items-center gap-3 rounded-xl border border-border bg-bg/40 p-3 text-left transition-all",
          "hover:border-primary/40 hover:bg-primary-soft active:scale-[0.98]",
        )}
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-surface text-primary shadow-stone group-hover:bg-primary group-hover:text-white">
          <Icon size={17} strokeWidth={2.2} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="whitespace-normal leading-tight text-[14.5px] font-extrabold text-ink">
              {t.label}
            </span>
            {badge != null && badge > 0 && (
              <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-err px-1 font-mono text-[9px] font-bold text-white">
                {badge > 9 ? "9+" : badge}
              </span>
            )}
          </div>
        </div>
      </button>
    );
  }

  function renderGroupHeader(label: string, Icon: LucideIcon) {
    return (
      <div className="col-span-2 mt-1 flex items-center gap-2 px-1 pt-2">
        <Icon size={11} className="text-accent" />
        <span className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-accent">
          {label}
        </span>
        <span className="h-px flex-1 bg-gradient-to-r from-accent/30 to-transparent" />
      </div>
    );
  }

  const showInbox = can("projects.read");

  const node = (
    <div className="fixed inset-0 z-50 flex flex-col justify-end lg:hidden">
      <button
        aria-label="Close menu"
        onClick={onClose}
        className="absolute inset-0 bg-ink/40 backdrop-blur-sm animate-fade-in"
      />
      <div
        role="dialog"
        aria-label="Menu"
        className={cn(
          "relative mx-2 mb-2 max-h-[85vh] overflow-hidden rounded-2xl border border-border bg-surface shadow-slab",
          "pb-[env(safe-area-inset-bottom)]",
          "animate-rise flex flex-col",
        )}
      >
        <div className="pointer-events-none flex justify-center pt-2">
          <span className="h-1 w-10 rounded-full bg-border-strong/60" />
        </div>

        <div className="flex items-center justify-between gap-2 px-4 pt-2 pb-3">
          <div>
            <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-accent">
              Menu
            </div>
            <div className="font-display text-[16px] font-extrabold text-ink">
              Where to next?
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close menu"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-ink-muted transition-colors hover:border-primary/40 hover:text-primary"
          >
            <X size={14} />
          </button>
        </div>

        <div className="thin-scroll grid grid-cols-2 gap-2 overflow-y-auto px-3 pb-3">
          {showInbox &&
            renderCard(
              {
                to: "/notifications",
                label: "Notifications",
                icon: Bell,
              },
              todoCount,
            )}

          {visibleTabs.map((t) => {
            if (t.children && t.children.length > 0) {
              return (
                <div
                  key={t.groupId || t.label}
                  className="col-span-2 contents"
                >
                  {renderGroupHeader(t.label, t.icon)}
                  {t.children.map((k) =>
                    k.collapsed ? (
                      renderCollapsed(k)
                    ) : k.children && k.children.length > 0 ? (
                      <div
                        key={k.groupId || k.label}
                        className="col-span-2 contents"
                      >
                        {renderGroupHeader(k.label, k.icon)}
                        {k.children.map((kk) => renderCard(kk))}
                      </div>
                    ) : (
                      renderCard(k)
                    ),
                  )}
                </div>
              );
            }
            return renderCard(t);
          })}

          {visibleTabs.length === 0 && !showInbox && (
            <div className="col-span-2 px-3 py-8 text-center text-[11px] text-ink-muted">
              No destinations available for your role.
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-border bg-bg/40 px-4 py-2.5">
          <ShieldCheck size={11} className="text-accent" />
          <span className="font-mono text-[9.5px] uppercase tracking-brand text-ink-muted">
            Houzs ERP
          </span>
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(node, document.body);
}
