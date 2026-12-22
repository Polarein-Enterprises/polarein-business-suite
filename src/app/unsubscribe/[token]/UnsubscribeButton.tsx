"use client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { unsubscribeDigest } from "@/server/notification-prefs-actions";

export function UnsubscribeButton({ token }: { token: string }) {
  const t = useTranslations("public.unsubscribe");
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const go = async () => {
    setState("busy");
    try {
      setState((await unsubscribeDigest(token)).ok ? "done" : "failed");
    } catch {
      setState("failed");
    }
  };
  return (
    <div style={{ textAlign: "center", maxWidth: 360, fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <h1 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 20px" }}>
        {state === "done" ? t("done") : state === "failed" ? t("failed") : t("digest")}
      </h1>
      {state !== "done" && state !== "failed" && (
        <button
          onClick={go}
          disabled={state === "busy"}
          style={{ font: "inherit", fontSize: 14, fontWeight: 500, padding: "10px 18px", minHeight: 44, borderRadius: 10, border: 0, cursor: "pointer", background: "#0071e3", color: "#fff", opacity: state === "busy" ? 0.6 : 1 }}
        >
          {t("button")}
        </button>
      )}
    </div>
  );
}
