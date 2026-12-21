import { Avatar } from "./Avatar";
import { cx } from "./cx";

/* One overlapping row of avatars with a +N count (meeting rows, the meeting page header, live header). A 2 px canvas ring keeps the initials apart. */
export function AvatarStack({ people, total, size = "sm", className }: { people: { name: string }[]; total?: number; size?: "xs" | "sm" | "md"; className?: string }) {
  if (!people.length) return null;
  const count = total ?? people.length;
  const more = count - people.length;
  const names = people.map((p) => p.name).join(", ");
  return (
    <span role="img" aria-label={`${count} attendee${count === 1 ? "" : "s"}: ${names}${more > 0 ? ` and ${more} more` : ""}`} className={cx("flex shrink-0 items-center", className)}>
      {people.map((p, n) => (
        <span key={`${p.name}${n}`} title={p.name} className="-ml-[5px] rounded-full ring-2 ring-canvas first:ml-0">
          <Avatar name={p.name} seed={p.name} size={size} />
        </span>
      ))}
      {more > 0 ? <span className="num ml-1.5 text-xs text-ink-3">+{more}</span> : null}
    </span>
  );
}
