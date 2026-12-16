"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

/** Last-resort boundary (an error in the root layout). Route-level errors are in each segment's error.tsx. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  return (
    <html lang="en">
      <body style={{ background: "#000", color: "#ddd", fontFamily: "system-ui, sans-serif", display: "grid", minHeight: "100dvh", placeItems: "center" }}>
        <div style={{ textAlign: "center" }}>
          <p>Something went wrong.</p>
          <button type="button" onClick={() => location.reload()} style={{ marginTop: 12, padding: "6px 14px" }}>
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
