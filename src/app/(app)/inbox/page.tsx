import { getTranslations } from "next-intl/server";
import { InboxList } from "@/components/editor/InboxList";
import { listInbox } from "@/server/inbox-actions";
import { getCurrentUser } from "@/server/session";

export async function generateMetadata() {
  const t = await getTranslations("workspace.inboxPage");
  return { title: t("title") };
}

/** 7.7 Inbox (docs/inbox-design.md): mentions, comments, things sent to me, reminders and meeting alerts. */
export default async function InboxPage() {
  const user = await getCurrentUser();
  return (
    <div className="max-w-3xl">
      <InboxList initial={await listInbox()} userId={user.id} />
    </div>
  );
}
