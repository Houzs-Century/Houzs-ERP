import { AlertTriangle } from "lucide-react";
import { cn, formatDateTime } from "../../lib/utils";
import { useMailVisibility } from "./mail-sidebar";

function waitingLine(count: number): string {
  const waiting = count === 1 ? "1 email is waiting and goes out by itself" : `${count} emails are waiting and go out by themselves`;
  return `The company's email limit is used up. ${waiting} when it starts again.`;
}

/** The time alone for today, with the date for an older one. */
function sinceLabel(since: string): string {
  const then = formatDateTime(since);
  return then.slice(0, 10) === formatDateTime(new Date().toISOString()).slice(0, 10) ? then.slice(11) : then;
}

/** What is wrong with mail right now, on top of Mail Center (computer and phone). */
export function MailNoticeBar({ className }: { className: string }) {
  const notices = useMailVisibility()?.notices;
  const lines: string[] = [];
  const stopped = notices?.inboundStopped;
  if (stopped) {
    lines.push(`New emails have not come in since ${sinceLabel(stopped.since)}.${stopped.told ? " IT has been told." : ""}`);
  }
  if (notices && notices.waitingForLimit > 0) lines.push(waitingLine(notices.waitingForLimit));
  if (lines.length === 0) return null;
  return (
    <div role="status" className={cn(className, "space-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300")}>
      {lines.map((line) => (
        <p key={line} className="m-0 flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{line}</span>
        </p>
      ))}
    </div>
  );
}
