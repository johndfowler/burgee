/* Redacts query parameters (such as ?_vercel_share= tokens) and hashes from browser telemetry URLs. */
export function sanitizeTelemetryUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "/";
  try {
    const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed);
    const parsed = new URL(trimmed, "https://burgee.local");
    return hasScheme ? `${parsed.origin}${parsed.pathname}` : parsed.pathname;
  } catch {
    return trimmed.split(/[?#]/, 1)[0] || "/";
  }
}

export function redactTelemetryEvent<T extends { url: string }>(event: T): T {
  return {
    ...event,
    url: sanitizeTelemetryUrl(event.url),
  };
}
