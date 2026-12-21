import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { loadThumbFirst } from "../../lib/imagePipeline";
import { openAssrAttachment } from "../../lib/assrAttachmentOpen";

/** One POD photo of a service-case trip: thumbnail first, the full photo opens
 *  in a new tab. Shared by the desktop and mobile Delivery Information. */
export function PodPhotoThumb({ photoKey, size, onError }: { photoKey: string; size: number; onError: (message: string) => void }) {
  const thumbQ = useQuery({
    queryKey: ["assr-pod-thumb", photoKey],
    staleTime: 5 * 60_000,
    queryFn: () => loadThumbFirst((p) => api.fetchBlobUrl(p), `/api/assr/attachments/${photoKey}`),
  });
  return (
    <button
      type="button"
      data-testid="case-pod-photo"
      aria-label="View POD photo"
      onClick={() => {
        openAssrAttachment(photoKey, "image/jpeg", null).catch((e: unknown) => onError(e instanceof Error ? e.message : "Could not open the photo"));
      }}
      style={{ width: size, height: size, flex: "none", padding: 0, borderRadius: 8, overflow: "hidden", border: "1px solid #e3e6e0", background: "#f4f6f3", cursor: "pointer" }}
    >
      {thumbQ.data ? (
        <img src={thumbQ.data} alt="POD" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
      ) : (
        <span style={{ fontSize: 10, color: "#9aa093" }}>{thumbQ.isError ? "No preview" : "..."}</span>
      )}
    </button>
  );
}
