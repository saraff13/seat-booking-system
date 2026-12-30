const STORAGE_KEY = "seat-booking-session-id";
const SESSION_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getSessionId(): string {
  const existing = localStorage.getItem(STORAGE_KEY);
  if (existing && SESSION_PATTERN.test(existing)) {
    return existing.toLowerCase();
  }

  const created = crypto.randomUUID();
  localStorage.setItem(STORAGE_KEY, created);
  return created;
}
