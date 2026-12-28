export interface HomeItem {
  type: string;
  id: number;
  title: string;
  subtitle: string;
  severity: "info" | "warning" | "error";
  link: string;
}
export interface HomeList {
  my_tasks: HomeItem[];
  review_queue: HomeItem[];
  blockers: HomeItem[];
  this_week: HomeItem[];
  incomplete?: boolean;
}

export type Why = "late" | "approve" | "fix" | "standing" | "todo" | "soon";
export type NeedsYou = HomeItem & { why: Why };

const RANK: Record<Why, number> = { late: 0, approve: 1, fix: 2, standing: 3, todo: 4, soon: 5 };

function whyOf(item: HomeItem): Why {
  if (item.severity === "error") return "late";
  if (item.type === "project_review" || item.type === "assr_review") return "approve";
  if (item.type === "project_defect") return "fix";
  if (item.type === "assr_stuck") return "standing";
  if (item.type === "project_upcoming") return "soon";
  return "todo";
}

const recordOf = (item: HomeItem) => (item.type.startsWith("assr") ? `case-${item.id}` : `${item.type}-${item.id}`);

/** One row per case, task or event, under its most pressing reason, the most pressing first. */
export function needsYou(list: HomeList): NeedsYou[] {
  const all = [...list.blockers, ...list.my_tasks, ...list.review_queue, ...list.this_week].map((item) => ({ ...item, why: whyOf(item) }));
  const byRecord = new Map<string, NeedsYou>();
  for (const item of all) {
    const seen = byRecord.get(recordOf(item));
    if (!seen || RANK[item.why] < RANK[seen.why]) byRecord.set(recordOf(item), item);
  }
  return [...byRecord.values()].sort((a, b) => RANK[a.why] - RANK[b.why]);
}
