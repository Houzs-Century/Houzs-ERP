/** A content type a browser would run as a page rather than only show. */
export function isScriptType(contentType: string | null | undefined): boolean {
  return (contentType ?? "").split(",").some((part) => {
    const type = part.split(";")[0].trim().toLowerCase();
    return type === "text/html" || type === "text/xml" || type === "application/xml" || type === "text/xsl" || type.endsWith("+xml");
  });
}

/** A stored key inside this event's own folder for this phase, as the upload route names it. */
export function isProjectPhaseKey(key: string, projectId: number, phase: string): boolean {
  return !key.includes("..") && key.startsWith(`project-phase-photos/${projectId}/${phase}/`);
}
