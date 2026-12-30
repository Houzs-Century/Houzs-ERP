import { PRIVACY_POLICY_URL } from "../lib/privacyPolicy";

const link: React.CSSProperties = { color: "#2f6f68" };

/** The page at /privacy: it links to the policy the app stores point at and restates none of it. */
export function PrivacyPolicy() {
  return (
    <div style={{ background: "var(--hz-dk-surface-2, #fafaf7)", minHeight: "100vh", color: "#23281f" }}>
      <main style={{ maxWidth: 640, margin: "0 auto", padding: "32px 20px 64px", fontSize: 15, lineHeight: 1.65 }}>
        <h1 style={{ fontSize: 26, margin: "18px 0 12px" }}>Privacy Policy</h1>
        <p>Houzs ERP is the internal work application of Houzs Century Sdn. Bhd.</p>
        <p>
          <a href={PRIVACY_POLICY_URL} style={link}>Read the Houzs ERP Privacy Policy</a> (English and Bahasa Malaysia).
        </p>
        <p>
          Questions or requests about your data: <a href="mailto:it@houzscentury.com" style={link}>it@houzscentury.com</a>
        </p>
      </main>
    </div>
  );
}
