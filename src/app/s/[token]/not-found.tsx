// AC-12: every failure (unknown, expired, revoked, in Trash, links off, too many requests) is this one page, status 404.
export default function LinkNotWorking() {
  return (
    <main className="grid min-h-dvh place-items-center bg-canvas p-6 text-ink">
      <div className="flex max-w-sm flex-col gap-2 text-center">
        <h1 className="text-lg font-semibold">This link no longer works</h1>
        <p className="text-base text-ink-2">Ask the person who shared it for a new one.</p>
      </div>
    </main>
  );
}
