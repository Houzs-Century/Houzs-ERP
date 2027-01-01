/** Whether a job that writes to the ERP for up to `runMs` may start, from what GET /api/system-upgrade answered; null = no answer. */
export function mayStart(answer, now, runMs) {
  if (answer === null || !["open", "soon", "closed"].includes(answer.state)) return { run: false, why: "The ERP did not say whether it is open." };
  if (answer.state !== "open") return { run: false, why: "The ERP is under maintenance, or closes within 15 minutes." };
  const startsAt = Date.parse(answer.planned?.startsAt ?? "");
  if (startsAt - now < runMs) return { run: false, why: "Maintenance starts before this job would finish." };
  return { run: true, why: "The ERP is open." };
}
