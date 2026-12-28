import { useState } from "react";
import type { FormOutcome } from "./member-form-outcome";

export function MobileFormOutcome({ outcome, onDone }: { outcome: FormOutcome; onDone: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <div className="scroll" style={{ padding: 12 }}>
        <div className="so-card">
          <div className="so-hd">
            <h2 className="so-ti">{outcome.title}</h2>
          </div>
          <div className="so-bd" role="status">
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{outcome.body}</p>
            {outcome.link && (
              <>
                <input className="fld-i" readOnly value={outcome.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    navigator.clipboard.writeText(outcome.link!).then(() => setCopied(true), () => setCopied(false));
                  }}
                >
                  {copied ? "Link copied" : "Copy link"}
                </button>
                {copied === false && <span className="so-sub">The phone did not allow the copy. Press and hold the link to copy it.</span>}
              </>
            )}
          </div>
        </div>
      </div>
      <footer className="actbar">
        <button type="button" className="btn" onClick={onDone}>Done</button>
      </footer>
    </div>
  );
}
