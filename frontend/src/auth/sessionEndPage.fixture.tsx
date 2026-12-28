import { useState } from "react";
import { authedFetch } from "../vendor/scm/lib/authed-fetch";

export const saves: string[] = [];

async function checkThenSave() {
  await authedFetch("/zztest-check");
  await authedFetch("/zztest-orders", { method: "POST", body: "{}" });
}

export function Page() {
  const [note, setNote] = useState("");
  const save = () =>
    authedFetch("/zztest-orders", { method: "POST", body: JSON.stringify({ note }) }).then(
      () => saves.push("saved"),
      (e: Error) => saves.push(e.message),
    );
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <label>Note<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <button type="button" onClick={() => void save()}>Save</button>
      <button
        type="button"
        onClick={() => void checkThenSave().then(() => saves.push("saved"), (e: Error) => saves.push(e.message))}
      >
        Check and save
      </button>
    </form>
  );
}
