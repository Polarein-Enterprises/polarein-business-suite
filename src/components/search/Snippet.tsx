import type { Snippet as S } from "@/lib/search/snippet";

/** A snippet as React text with <strong> for the matched words. Never HTML. */
export function Snippet({ s }: { s: S }) {
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [i, b] of [...s.bold].sort((a, c) => a.start - c.start).entries()) {
    if (b.start < at) continue;
    if (b.start > at) out.push(s.text.slice(at, b.start));
    out.push(<strong key={i} className="font-semibold text-ink">{s.text.slice(b.start, b.end)}</strong>);
    at = b.end;
  }
  out.push(s.text.slice(at));
  return <>{out}</>;
}
