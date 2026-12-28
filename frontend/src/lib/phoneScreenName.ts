/** One name per kind of phone screen: never a document number, a row or a person. */
export function phoneScreenName(screen: { t: string; key?: string; kind?: string }, tab: string, path: string): string {
  if (screen.t === "staff-page") return `phone:staff-page${path}`;
  const which = screen.t === "tab" ? tab : (screen.key ?? screen.kind);
  return which ? `phone:${screen.t}/${which}` : `phone:${screen.t}`;
}
