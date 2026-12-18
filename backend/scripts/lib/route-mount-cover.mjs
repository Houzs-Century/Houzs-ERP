/* A parent's `.use(prefix, gate)` protects a mounted sub-router only when it covers every path under the mount:
   "*", "/*", or a prefix the mount path sits under. A gate scoped to one path is never reported as protection. */
export function coversMount(usePrefix, mountPath) {
  const p = usePrefix.replace(/\/\*$/, "").replace(/\/$/, "");
  if (usePrefix === "*" || p === "") return true;
  const m = mountPath.replace(/\/$/, "");
  return m === p || m.startsWith(`${p}/`);
}
