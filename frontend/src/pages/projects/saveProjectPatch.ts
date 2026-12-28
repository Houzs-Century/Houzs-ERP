import { api } from "../../api/client";

/** The event page's one save door. Most fields call it from an onChange with no
 *  catch of their own, so it reports the refusal itself. The page reloads either
 *  way: the server can have written part of a change before failing. */
export async function saveProjectPatch(
  id: number,
  body: Record<string, unknown>,
  toast: { success: (m: string) => void; error: (m: string) => void },
  reload: () => void,
): Promise<void> {
  try {
    const res = await api.patch<{ shifted_tasks?: number; delta_days?: number }>(
      `/api/projects/${id}`,
      body,
    );
    if (res.shifted_tasks && res.shifted_tasks > 0) {
      const days = res.delta_days ?? 0;
      const direction = days > 0 ? "forward" : "back";
      toast.success(
        `Shifted ${res.shifted_tasks} task${res.shifted_tasks === 1 ? "" : "s"} ` +
          `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${direction}`,
      );
    }
  } catch (e) {
    const why = e instanceof Error && e.message ? e.message : "Please try again.";
    toast.error(`Not saved: ${why}`);
  }
  reload();
}
