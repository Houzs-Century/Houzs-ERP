import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { APIProvider, Map as GoogleMap, Marker, useMap } from "@vis.gl/react-google-maps";
import { CheckCircle2, MapPin, Truck } from "lucide-react";
import { portalApi, PortalApiError } from "../portalApi";
import { PortalFrame } from "../components/PortalFrame";
import { LORRY_ICON_PX, lorryTopIconUrl } from "../../vendor/scm/lib/lorry-icon";
import { showTrackMap, trackHeadline, trackRefetchMs, type DeliveryTrack, type TrackPoint } from "../deliveryTrack";

const MAPS_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? "";

function FitBoth({ lorry, destination }: { lorry: TrackPoint; destination: TrackPoint | null }) {
  const map = useMap();
  const fitted = useRef(false);
  useEffect(() => {
    if (!map || fitted.current || typeof google === "undefined") return;
    fitted.current = true;
    if (!destination) return;
    const bounds = new google.maps.LatLngBounds();
    bounds.extend(lorry);
    bounds.extend(destination);
    map.fitBounds(bounds, 56);
  }, [map, lorry, destination]);
  return null;
}

function LorryMarker({ lorry }: { lorry: TrackPoint & { heading: number | null } }) {
  const map = useMap();
  if (!map || typeof google === "undefined") return null;
  return (
    <Marker
      position={{ lat: lorry.lat, lng: lorry.lng }}
      title="Delivery lorry"
      icon={{
        url: lorryTopIconUrl("#2f6f5e", lorry.heading, "live"),
        scaledSize: new google.maps.Size(LORRY_ICON_PX, LORRY_ICON_PX),
        anchor: new google.maps.Point(LORRY_ICON_PX / 2, LORRY_ICON_PX / 2),
      }}
    />
  );
}

function TrackMap({ track }: { track: DeliveryTrack & { lorry: NonNullable<DeliveryTrack["lorry"]> } }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const { lorry, destination } = track;
  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <APIProvider apiKey={MAPS_KEY} onError={() => setFailed(true)}>
        <GoogleMap
          defaultCenter={{ lat: lorry.lat, lng: lorry.lng }}
          defaultZoom={13}
          gestureHandling="greedy"
          disableDefaultUI
          zoomControl
          style={{ width: "100%", height: 360 }}
        >
          <LorryMarker lorry={lorry} />
          {destination && <Marker position={destination} title="Your address" />}
          <FitBoth lorry={lorry} destination={destination} />
        </GoogleMap>
      </APIProvider>
    </div>
  );
}

export function PortalDeliveryTrackPage() {
  const { token = "" } = useParams();
  const opened = useRef(false);
  const q = useQuery({
    queryKey: ["portal", "delivery-track", token],
    queryFn: () => {
      const first = !opened.current;
      opened.current = true;
      return portalApi.get<DeliveryTrack>(`/api/public/delivery-track/${encodeURIComponent(token)}${first ? "?open=1" : ""}`, "");
    },
    refetchInterval: (query) => trackRefetchMs(query.state.data),
    refetchOnWindowFocus: false,
    retry: (count, err) => !(err instanceof PortalApiError && err.status === 404) && count < 2,
  });

  if (q.isLoading) {
    return <PortalFrame kind="delivery"><div className="py-10 text-center text-ink-muted">Loading your delivery…</div></PortalFrame>;
  }
  if (!q.data) {
    const gone = q.error instanceof PortalApiError && q.error.status === 404;
    return (
      <PortalFrame kind="delivery">
        <div className="mx-auto max-w-sm py-8 text-center">
          <div className="mb-2 text-lg font-semibold">{gone ? "Link not valid" : "Could not load your delivery"}</div>
          <div className="text-sm text-ink-secondary">
            {gone ? "This tracking link is not valid. Please ask Houzs Century for a current link." : q.error instanceof Error ? q.error.message : "Please try again in a moment."}
          </div>
        </div>
      </PortalFrame>
    );
  }

  const t = q.data;
  const head = trackHeadline(t);
  const Icon = t.phase === "delivered" ? CheckCircle2 : t.phase === "scheduled" ? MapPin : Truck;
  return (
    <PortalFrame kind="delivery">
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-6">
        <div className="text-[12px] uppercase tracking-wide text-ink-muted">Delivery {t.doNumber}</div>
        <div className="flex items-start gap-3 rounded-xl border border-border bg-surface p-4">
          <Icon className="mt-0.5 h-6 w-6 shrink-0 text-primary" aria-hidden />
          <div>
            <div className="text-lg font-semibold text-ink">{head.title}</div>
            <div className="mt-1 text-sm text-ink-secondary">{head.detail}</div>
          </div>
        </div>
        {t.lorry && showTrackMap(t, MAPS_KEY) && <TrackMap track={{ ...t, lorry: t.lorry }} />}
        {t.phase === "on_the_way" && !t.mapAllowed && (
          <div className="text-[12.5px] text-ink-muted">The map is not available on this link any more. The status above still updates by itself.</div>
        )}
        {t.phase !== "delivered" && (
          <div className="text-[12px] text-ink-muted">This page updates by itself. Times are estimates and may change with traffic.</div>
        )}
      </div>
    </PortalFrame>
  );
}
