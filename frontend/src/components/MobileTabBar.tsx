import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  Receipt,
  Grid3x3,
  Bell,
  type LucideIcon,
} from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { Avatar } from "./Avatar";
import { cn } from "../lib/utils";
import { headStartFailed, lazyPage, whenPageChunksSettled } from "../lib/lazyPage";
import { isMobileViewportNow } from "../mobile/useIsMobile";
import { LazySlot } from "./LazySlot";

const MenuModal = lazyPage(() => import("./MobileMenuModal").then((m) => ({ default: m.MobileMenuModal })));

interface Tab {
  to: string;
  label: string;
  icon: LucideIcon;
  perm?: string;
  anyPerm?: string[];
  end?: boolean;
}

export function MobileTabBar() {
  const { user } = useAuth();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (isMobileViewportNow()) void whenPageChunksSettled().then(MenuModal.preload).catch(headStartFailed);
  }, []);

  if (!user) return null;
  if (location.pathname.startsWith("/driver")) return null;

  const leftTabs: Tab[] = [
    { to: "/", label: "Home", icon: LayoutDashboard, end: true },
    { to: "/scm/sales-orders", label: "SO", icon: Receipt },
  ];
  const rightTabs: Tab[] = [
    { to: "/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: LayoutDashboard },
  ];

  return (
    <>
      <nav
        aria-label="Mobile navigation"
        className={cn(
          "fixed left-3 right-3 z-30 lg:hidden",
          "bottom-[calc(env(safe-area-inset-bottom)+0.5rem)]",
          "rounded-2xl border border-border bg-surface/95 backdrop-blur-md shadow-slab"
        )}
      >
        <div className="relative flex h-14 items-stretch">
          {leftTabs.map((tab) => (
            <BottomTab key={tab.to} tab={tab} />
          ))}

          <div className="flex flex-1 items-end justify-center">
            <button
              onClick={() => setMenuOpen(true)}
              aria-expanded={menuOpen}
              aria-label="Open menu"
              className={cn(
                "relative -translate-y-2 inline-flex h-12 w-12 items-center justify-center rounded-full",
                "border-2 border-surface bg-primary text-white shadow-slab transition-transform active:scale-95",
                "before:absolute before:inset-[-3px] before:-z-10 before:rounded-full before:bg-gradient-to-br before:from-primary/60 before:to-primary-ink/60 before:opacity-70 before:blur-sm"
              )}
            >
              <Grid3x3 size={20} strokeWidth={2.4} />
            </button>
          </div>

          {rightTabs.map((tab) =>
            tab.to === "/profile" ? (
              <ProfileTab key={tab.to} />
            ) : (
              <BottomTab key={tab.to} tab={tab} />
            ),
          )}
        </div>
      </nav>

      {menuOpen && (
        <LazySlot resetKey={`menu:${location.pathname}`} fallback={null}>
          <MenuModal onClose={() => setMenuOpen(false)} />
        </LazySlot>
      )}
    </>
  );
}


function ProfileTab() {
  const { user } = useAuth();
  return (
    <NavLink
      to="/profile"
      className={({ isActive }) =>
        cn(
          "relative flex flex-1 flex-col items-center justify-center gap-0.5 px-1 text-ink-muted transition-colors active:bg-bg/50",
          isActive && "text-primary",
        )
      }
      aria-label="Profile"
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <span className="pointer-events-none absolute inset-x-5 top-0 h-[2px] rounded-b-full bg-primary" />
          )}
          <Avatar
            userId={user?.id ?? null}
            hasImage={user?.profile_pic_r2_key}
            name={user?.name}
            email={user?.email}
            size={22}
            ring={isActive}
          />
          <span
            className={cn(
              "font-mono text-[10.5px] font-semibold uppercase tracking-brand",
              isActive && "text-primary",
            )}
          >
            Profile
          </span>
        </>
      )}
    </NavLink>
  );
}


function BottomTab({ tab }: { tab: Tab }) {
  return (
    <NavLink
      to={tab.to}
      end={tab.end}
      className={({ isActive }) =>
        cn(
          "relative flex flex-1 flex-col items-center justify-center gap-0.5 px-1 text-ink-muted transition-colors active:bg-bg/50",
          isActive && "text-primary"
        )
      }
      aria-label={tab.label}
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <span className="pointer-events-none absolute inset-x-5 top-0 h-[2px] rounded-b-full bg-primary" />
          )}
          <tab.icon
            size={19}
            strokeWidth={isActive ? 2.4 : 2}
            className={cn("transition-transform", isActive && "scale-105")}
          />
          <span
            className={cn(
              "font-mono text-[10.5px] font-semibold uppercase tracking-brand",
              isActive && "text-primary"
            )}
          >
            {tab.label}
          </span>
        </>
      )}
    </NavLink>
  );
}
