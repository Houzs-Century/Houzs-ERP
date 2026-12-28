import { cn } from "../lib/utils";

export function LoadFailed({ text, onRetry, className }: { text: string; onRetry: () => void; className?: string }) {
  return (
    <p role="alert" className={cn("text-[12.5px] not-italic text-err", className)}>
      <span className="mr-2">{text}</span>
      <button type="button" onClick={onRetry} className="min-h-[40px] font-semibold text-primary underline sm:min-h-0">Try again</button>
    </p>
  );
}
