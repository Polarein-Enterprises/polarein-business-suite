import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ProofView } from "@/components/proof/ProofView";
import { AppError } from "@/server/pages";
import { openProof } from "@/server/proof";
import { getCurrentUser } from "@/server/session";

export async function generateMetadata() {
  const t = await getTranslations("workspace.proofPage");
  return { title: t("title") };
}

/** WS-18: pins and threads on an image, PDF or video, per version. Opened from a file block's "Open proofing". */
export default async function ProofPage({ params }: { params: Promise<{ fileId: string }> }) {
  const { fileId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(fileId)) notFound();
  const proof = await openProof(await getCurrentUser(), fileId).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!proof) notFound();
  return <ProofView proof={proof} />;
}
