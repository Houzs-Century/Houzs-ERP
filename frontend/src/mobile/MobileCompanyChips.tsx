import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";

type Companies = { companies: Array<{ id: number; code: string; name: string }>; activeCompanyCode?: string };

export function companyIdsFrom(value: string): number[] {
  return value.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

/** Which companies a member works in, as tap-to-toggle chips. At least one stays chosen. */
export function MobileCompanyChips({
  label,
  value,
  preselect,
  onChange,
}: {
  label: string;
  value: string;
  preselect: boolean;
  onChange: (value: string) => void;
}) {
  const q = useQuery({
    queryKey: ["mobile-member-companies"],
    queryFn: () => api.get<Companies>("/api/companies"),
    staleTime: 60_000,
  });
  const companies = q.data?.companies ?? [];
  const activeId = companies.find((c) => c.code === q.data?.activeCompanyCode)?.id ?? companies.at(0)?.id;
  const chosen = companyIdsFrom(value);

  useEffect(() => {
    if (preselect && !value && activeId != null) onChange(String(activeId));
  }, [preselect, value, activeId, onChange]);

  if (q.error) return <div className="fld-l" style={{ color: "var(--hz-c-err)" }}>Companies could not be read. Try again.</div>;
  if (companies.length < 2) return null;

  return (
    <div className="fld">
      <span className="fld-l">{label}</span>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {companies.map((c) => {
          const on = chosen.includes(c.id);
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              className="btn"
              style={{ width: "auto", flex: "1 1 40%", opacity: on ? 1 : 0.45 }}
              onClick={() => {
                const next = on ? chosen.filter((id) => id !== c.id) : [...chosen, c.id];
                if (next.length) onChange([...next].sort((a, b) => a - b).join(","));
              }}
            >
              {c.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
