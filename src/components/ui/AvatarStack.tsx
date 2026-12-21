import { Avatar } from "./Avatar";
import { cx } from "./cx";

/* One overlapping row of avatars with a +N count (meeting rows, the meeting page header, live header). Fixed 28 px circles with a 2 px ring in the row's own colour (`ring`) and an 8 px overlap, so two-letter initials stay centred and readable; at most 4 circles, the rest is "+N". */
export function AvatarStack({ people, total, ring = "ring-canvas", className }: { people: { name: string }[]; total?: number; ring?: string; className?: string }) {
  if (!people.length) return null;
  const count = total ?? people.length;
  const more = count - Math.min(people.length, 4);
  const names = people.map((p) => p.name).join(", ");
  return (
    <span role="img" aria-label={`${count} attendee${count === 1 ? "" : "s"}: ${names}${more > 0 ? ` and ${more} more` : ""}`} className={cx("flex shrink-0 items-center", className)}>
      {people.slice(0, 4).map((p, n) => (
        <span key={`${p.name}${n}`} title={p.name} className={cx("-ml-2 shrink-0 rounded-full ring-2 first:ml-0", ring)}>
          <Avatar name={p.name} seed={p.name} size="stack" />
        </span>
      ))}
      {more > 0 ? <span className="num ml-1.5 text-xs text-ink-3">+{more}</span> : null}
    </span>
  );
}
