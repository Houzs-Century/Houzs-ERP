export function failureWords(e: unknown, fallback: string): string {
  if (!(e instanceof Error)) return fallback;
  if (e instanceof TypeError || e.name === "AbortError") return "No connection to the ERP. Check the internet and try again.";
  return /^HTTP \d+$/.test(e.message) ? "The ERP could not answer. Try again, and tell IT if it happens again." : e.message;
}
