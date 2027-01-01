import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { portalApi } from "../../portal/portalApi";
import { prepareImageForUpload } from "../../lib/imagePipeline";
import { WORDS } from "./upgradeWords";

export type CustomerPage = { kind: "survey" | "case" | "supplier"; token: string };

/** The page of a customer or supplier, whose words are kept while the system is closed. Every other page only shows the cover. */
export function customerPage(path: string): CustomerPage | null {
  const found = /^\/(survey|portal\/case(?:\/[^/]+)?|portal\/supplier)\/([A-Za-z0-9_-]{32,64})\/?$/.exec(path);
  if (!found) return null;
  return { kind: found[1] === "survey" ? "survey" : found[1] === "portal/supplier" ? "supplier" : "case", token: found[2] };
}

const MOST_BYTES = 10 * 1024 * 1024;
const PHOTOS: Partial<Record<string, string>> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const RATINGS = [1, 2, 3, 4, 5] as const;

async function sendPhoto(page: CustomerPage, chosen: File): Promise<void> {
  const { file } = await prepareImageForUpload(chosen, { wantThumb: false });
  const ext = PHOTOS[file.type];
  if (!ext) throw new Error(WORDS.photoTypes);
  if (file.size > MOST_BYTES) throw new Error(WORDS.photoTooBig);
  const path = page.kind === "supplier" ? "/api/supplier-portal/attachments" : "/api/portal/case/attachments";
  await portalApi.putBinary(`${path}?ext=${ext}&name=${encodeURIComponent(file.name)}`, page.token, await file.arrayBuffer(), file.type);
}

async function sendWords(page: CustomerPage, text: string, rating: number): Promise<void> {
  if (page.kind === "survey") await portalApi.post(`/api/survey/${page.token}`, null, { rating, notes: text || undefined });
  else if (page.kind === "supplier") await portalApi.post("/api/supplier-portal/remarks", page.token, { note: text });
  else await portalApi.post("/api/portal/case/comments", page.token, { text });
}

/** `open`: the system is open again. `onUnsent`: whether something typed or chosen here has not reached us yet. */
export function CustomerBox({ page, open, onUnsent }: { page: CustomerPage; open: boolean; onUnsent: (unsent: boolean) => void }) {
  const [text, setText] = useState("");
  const [rating, setRating] = useState(0);
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const words = useId();
  const files = useId();
  const survey = page.kind === "survey";
  const ready = survey ? rating > 0 : text.trim() !== "" || photos.length > 0;

  const unsent = busy || text.trim() !== "" || photos.length > 0 || (rating > 0 && !sent);
  const tell = useRef(onUnsent);
  useEffect(() => { tell.current = onUnsent; });
  useEffect(() => { tell.current(unsent); }, [unsent]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setWrong(null);
    setSent(false);
    try {
      const said = text.trim();
      if (survey || said) {
        await sendWords(page, said, rating);
        setText("");
      }
      for (const photo of photos) {
        await sendPhoto(page, photo);
        setPhotos((left) => left.filter((p) => p !== photo));
      }
      setSent(true);
    } catch (error) {
      setWrong(error instanceof Error ? error.message : WORDS.noAnswer);
    } finally {
      setBusy(false);
    }
  };

  if (survey && sent) return <p role="status" className="hz-upgrade-strong">{WORDS.kept}</p>;
  return (
    <form className="hz-upgrade-box" onSubmit={(e) => void send(e)}>
      {!open && <p className="hz-upgrade-strong">{survey ? WORDS.rate : WORDS.write}</p>}
      {survey && (
        <fieldset>
          <legend>Rating, 5 is the best</legend>
          {RATINGS.map((n) => (
            <label key={n}>
              <input type="radio" name="rating" value={n} checked={rating === n} onChange={() => setRating(n)} />
              <span>{n}</span>
            </label>
          ))}
        </fieldset>
      )}
      <label htmlFor={words}>{survey ? "Comment (optional)" : "Message"}</label>
      <textarea id={words} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
      {!survey && (
        <>
          <label htmlFor={files}>Photos (optional)</label>
          <input id={files} key={photos.length === 0 ? "none" : "some"} type="file" accept="image/*" multiple onChange={(e) => setPhotos([...(e.target.files ?? [])])} />
        </>
      )}
      {wrong && <p role="alert" className="hz-upgrade-wrong">{wrong}</p>}
      {sent && <p role="status">{WORDS.kept}</p>}
      <button type="submit" disabled={busy || !ready}>{busy ? "Sending" : "Send"}</button>
    </form>
  );
}
