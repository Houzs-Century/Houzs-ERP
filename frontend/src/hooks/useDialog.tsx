import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Info, X } from "lucide-react";
import { cn } from "../lib/utils";
import { leaveAloneLabel } from "../lib/dialogWords";
import { useEscapeLayer } from "../lib/escapeStack";

/**
 * Promise-based confirm/prompt dialogs. Replaces the native
 * window.confirm / window.alert / window.prompt usage so:
 *   • styling matches the rest of the app
 *   • keyboard + focus behaviour works on mobile (where native
 *     confirm() can be blocked or look terrible)
 *   • we can theme errors/destructive actions distinctly
 *
 * Usage:
 *   const dialog = useDialog();
 *   if (!(await dialog.confirm("Delete this?"))) return;
 *   const reason = await dialog.prompt({ title: "Reason?" });
 */

/** `mustPick`: a click beside the card answers nothing, nor does Enter unless a button has the focus, and neither has it
 *  to start with. For a question that leaving a field opens, where the Enter, the Tab or the second click of a double
 *  click that left it, or the next figure typed, would answer it unseen. */
export interface ConfirmOptions {
  title?: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  tone?: "default" | "danger" | "info";
  mustPick?: boolean;
}

export interface PromptOptions extends ConfirmOptions {
  placeholder?: string;
  defaultValue?: string;
  required?: boolean;
  multiline?: boolean;
  inputType?: "text" | "email" | "number";
}

export interface DialogAnswer<A extends string> {
  value: A;
  label: string;
  look: "quiet" | "danger" | "primary";
}
/** A question with its own answers, a button each, in this order; the last is the one it leans to and has the focus. */
export interface ChooseOptions<A extends string> {
  title: string;
  message: string;
  answers: readonly DialogAnswer<A>[];
}

interface DialogContextValue {
  confirm: (opts: ConfirmOptions | string) => Promise<boolean>;
  prompt: (opts: PromptOptions | string) => Promise<string | null>;
  choose: <A extends string>(opts: ChooseOptions<A>) => Promise<A | null>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

type PendingItem =
  | {
      kind: "confirm";
      id: number;
      opts: ConfirmOptions;
      resolve: (v: boolean) => void;
    }
  | {
      kind: "prompt";
      id: number;
      opts: PromptOptions;
      resolve: (v: string | null) => void;
    }
  | {
      kind: "choose";
      id: number;
      opts: ConfirmOptions & { answers: readonly DialogAnswer<string>[] };
      resolve: (v: string | null) => void;
    };

export function DialogProvider({ children, container }: { children: ReactNode; container?: HTMLElement }) {
  const [queue, setQueue] = useState<PendingItem[]>([]);
  const counter = useRef(0);

  const confirm = useCallback(
    (opts: ConfirmOptions | string) =>
      new Promise<boolean>((resolve) => {
        const id = ++counter.current;
        const normalized: ConfirmOptions =
          typeof opts === "string" ? { message: opts } : opts;
        setQueue((q) => [...q, { kind: "confirm", id, opts: normalized, resolve }]);
      }),
    []
  );

  const prompt = useCallback(
    (opts: PromptOptions | string) =>
      new Promise<string | null>((resolve) => {
        const id = ++counter.current;
        const normalized: PromptOptions =
          typeof opts === "string" ? { message: opts } : opts;
        setQueue((q) => [...q, { kind: "prompt", id, opts: normalized, resolve }]);
      }),
    []
  );

  const choose = useCallback(
    <A extends string>(opts: ChooseOptions<A>) =>
      new Promise<A | null>((resolve) => {
        const id = ++counter.current;
        const answered = (v: string | null) => resolve(opts.answers.find((a) => a.value === v)?.value ?? null);
        const danger = opts.answers.at(-1)?.look === "danger";
        setQueue((q) => [...q, { kind: "choose", id, opts: { ...opts, danger }, resolve: answered }]);
      }),
    []
  );

  const top = queue[0] ?? null;

  function dismiss(value: boolean | string | null) {
    if (!top) return;
    if (top.kind === "confirm") (top.resolve as (v: boolean) => void)(!!value);
    else (top.resolve as (v: string | null) => void)(value as string | null);
    setQueue((q) => q.slice(1));
  }

  return (
    <DialogContext.Provider value={{ confirm, prompt, choose }}>
      {children}
      {top &&
        typeof document !== "undefined" &&
        createPortal(
          <DialogShell key={top.id} item={top} onClose={dismiss} />,
          container ?? document.body
        )}
    </DialogContext.Provider>
  );
}

const LOOKS = {
  quiet: "border border-border bg-surface text-ink-secondary hover:text-ink",
  danger: "bg-err text-white hover:bg-err/90 border border-err",
  primary: "bg-primary text-white hover:bg-primary-ink border border-primary",
} as const;

function DialogShell({
  item,
  onClose,
}: {
  item: PendingItem;
  onClose: (value: boolean | string | null) => void;
}) {
  const tone =
    item.opts.tone ??
    (item.opts.danger ? "danger" : "default");
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState<string>(
    item.kind === "prompt" ? item.opts.defaultValue ?? "" : ""
  );

  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const mustPick = item.kind === "confirm" && item.opts.mustPick === true;
  useLayoutEffect(() => {
    if (mustPick) cardRef.current?.focus();
  }, [mustPick]);
  useEffect(() => {
    if (mustPick) return;
    const t = setTimeout(() => {
      if (item.kind === "prompt") inputRef.current?.focus();
      else confirmBtnRef.current?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [item.kind, mustPick]);

  useEscapeLayer(() => onClose(item.kind === "confirm" ? false : null), true);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Enter" && !mustPick) {
        const target = e.target as HTMLElement;
        if (target.tagName === "TEXTAREA") return;
        if (item.kind === "prompt") {
          const v = (draft || "").trim();
          if (item.opts.required && !v) return;
          e.preventDefault();
          onClose(v);
        } else if (item.kind === "confirm") {
          e.preventDefault();
          onClose(true);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, draft, mustPick, onClose]);

  const Icon = tone === "danger" ? AlertTriangle : Info;
  const iconCls =
    tone === "danger"
      ? "bg-err/10 text-err"
      : tone === "info"
      ? "bg-accent/10 text-accent"
      : "bg-accent/10 text-accent";

  const confirmLabel =
    item.opts.confirmLabel ??
    (item.kind === "prompt" ? "OK" : tone === "danger" ? "Confirm" : "OK");
  const cancelLabel = item.opts.cancelLabel ?? leaveAloneLabel(item.opts.title || item.opts.message);

  const confirmBtnCls = LOOKS[tone === "danger" ? "danger" : "primary"];

  const requiredAndEmpty =
    item.kind === "prompt" && item.opts.required && !(draft || "").trim();

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-ink/40 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget && !mustPick) {
          onClose(item.kind === "confirm" ? false : null);
        }
      }}
    >
      <div
        ref={cardRef}
        tabIndex={mustPick ? -1 : undefined}
        className={cn("w-full mx-4 rounded-xl border border-border bg-surface shadow-slab focus-visible:rounded-xl focus-visible:outline-none animate-modal-in", item.kind === "choose" ? "max-w-lg" : "max-w-md")}
      >
        <div className="flex items-start gap-3 px-5 py-4">
          <div
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
              iconCls
            )}
          >
            <Icon size={18} />
          </div>
          <div className="flex-1 min-w-0">
            {item.opts.title && (
              <div className="font-display text-[15px] font-bold text-ink">
                {item.opts.title}
              </div>
            )}
            {item.opts.message && (
              <div
                className={cn(
                  "whitespace-pre-line text-[13px] text-ink-secondary",
                  item.opts.title ? "mt-1" : ""
                )}
              >
                {item.opts.message}
              </div>
            )}
          </div>
          <button
            onClick={() => onClose(item.kind === "confirm" ? false : null)}
            className="shrink-0 rounded p-1 text-ink-muted hover:bg-surface-dim hover:text-ink"
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        {item.kind === "prompt" && (
          <div className="px-5 pb-3">
            {item.opts.multiline ? (
              <textarea
                ref={(el) => { inputRef.current = el; }}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={item.opts.placeholder}
                rows={3}
                className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            ) : (
              <input
                ref={(el) => { inputRef.current = el; }}
                type={item.opts.inputType ?? "text"}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={item.opts.placeholder}
                className="h-10 w-full rounded-md border border-border bg-surface px-3 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            )}
          </div>
        )}

        <div className={cn("flex items-center justify-end gap-2 border-t border-border-subtle px-5 py-3", item.kind === "choose" && "max-sm:flex-col-reverse max-sm:items-stretch")}>
          {item.kind === "choose" ? (
            item.opts.answers.map((a, i, all) => (
              <button
                key={a.value}
                ref={i === all.length - 1 ? confirmBtnRef : undefined}
                onClick={() => onClose(a.value)}
                className={cn("rounded-md px-3 py-1.5 text-[12px]", a.look === "quiet" ? "font-semibold" : "font-bold", LOOKS[a.look])}
              >
                {a.label}
              </button>
            ))
          ) : (
            <>
              <button
                onClick={() => onClose(item.kind === "confirm" ? false : null)}
                className={cn("rounded-md px-3 py-1.5 text-[12px] font-semibold", LOOKS.quiet)}
              >
                {cancelLabel}
              </button>
              <button
                ref={confirmBtnRef}
                disabled={requiredAndEmpty}
                onClick={() => {
                  if (item.kind === "prompt") {
                    const v = (draft || "").trim();
                    if (item.opts.required && !v) return;
                    onClose(v);
                  } else {
                    onClose(true);
                  }
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[12px] font-bold disabled:opacity-50",
                  confirmBtnCls
                )}
              >
                {confirmLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function useDialog(): DialogContextValue {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error("useDialog must be used inside DialogProvider");
  return ctx;
}

/** Dialogs for a component that must ALSO render outside the provider — a
 *  shared table control mounted bare in a unit test. Null there rather than a
 *  throw; the caller is expected to skip the action it would have confirmed.
 *  Anything that genuinely needs a dialog should keep using `useDialog`. */
export function useDialogOptional(): DialogContextValue | null {
  return useContext(DialogContext);
}
