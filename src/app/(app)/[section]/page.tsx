import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/Button";

/** Areas in the navigation that aren't built yet (7.3 Meetings, 7.4 Calendar and My day). Inbox has its own route.. */
const SECTIONS: Record<string, string> = { meetings: "Meetings", calendar: "Calendar", "my-day": "My day" };

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(SECTIONS).map((section) => ({ section }));
}

export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const title = SECTIONS[(await params).section];
  if (!title) notFound();
  return (
    <div className="flex max-w-2xl flex-col items-start gap-2">
      <h1 className="text-title font-semibold">{title}</h1>
      <p className="text-base text-ink-3">{title} isn&rsquo;t built yet.</p>
      <Button asChild variant="primary" size="sm" className="mt-2">
        <Link href="/">Go to Workspace</Link>
      </Button>
    </div>
  );
}
