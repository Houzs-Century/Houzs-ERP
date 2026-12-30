import { useEffect, useState, type CSSProperties } from "react";
import { useBranding } from "../hooks/useBranding";
import { api } from "../api/client";
import { HOUZS_COMPANY_CODE, shortCompanyName } from "../lib/branding";


const HOUZS_ASSETS: Record<"wordmark" | "mark", string> = {
  wordmark: "/logo-wordmark.png",
  mark: "/logo-mark.png",
};

interface CompanyMarkProps {
  variant: "wordmark" | "mark";
  imgClassName?: string;
  uploadedImgClassName?: string;
  imgStyle?: CSSProperties;
  textClassName?: string;
}

const logoDownloads = new Map<string, Promise<string>>();
function logoOf(key: string): Promise<string> {
  const known = logoDownloads.get(key);
  if (known) return known;
  const asked = api.fetchBlobUrl(`/api/branding/logo?k=${encodeURIComponent(key)}`);
  logoDownloads.set(key, asked);
  asked.catch(() => logoDownloads.delete(key));
  return asked;
}

function markGlyph(name: string): string {
  const words = shortCompanyName(name).split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] ?? "?").slice(0, 2).toUpperCase();
}

export function CompanyMark({
  variant,
  imgClassName,
  uploadedImgClassName,
  imgStyle,
  textClassName,
}: CompanyMarkProps) {
  const branding = useBranding();
  const isHouzs = branding.companyCode === HOUZS_COMPANY_CODE;

  const logoKey = !isHouzs ? branding.logoR2Key : "";
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!logoKey) {
      setLogoUrl(null);
      return;
    }
    let left = false;
    logoOf(logoKey).then((url) => { if (!left) setLogoUrl(url); }, () => { if (!left) setLogoUrl(null); });
    return () => { left = true; };
  }, [logoKey]);

  const src = isHouzs ? HOUZS_ASSETS[variant] : logoUrl;
  if (src) {
    return (
      <img
        src={src}
        alt={branding.companyName}
        className={isHouzs ? imgClassName : uploadedImgClassName ?? imgClassName}
        style={isHouzs ? imgStyle : undefined}
        draggable={false}
      />
    );
  }
  return (
    <span className={textClassName} title={branding.companyName}>
      {variant === "mark"
        ? markGlyph(branding.companyName)
        : shortCompanyName(branding.companyName)}
    </span>
  );
}
