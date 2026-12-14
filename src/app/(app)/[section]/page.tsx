import { notFound } from "next/navigation";

/** Areas in the navigation that aren't built yet (7.3 Meetings, 7.4 Calendar and My day, 7.7 Inbox). */
const SECTIONS: Record<string, string> = { meetings: "Meetings", calendar: "Calendar", inbox: "Inbox", "my-day": "My day" };

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(SECTIONS).map((section) => ({ section }));
}

export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const title = SECTIONS[(await params).section];
  if (!title) notFound();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-2">
      <h1 className="text-title font-semibold">{title}</h1>
      <p className="text-base text-ink-3">Not built yet.</p>
    </div>
  );
}
