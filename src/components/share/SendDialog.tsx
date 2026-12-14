"use client";

/*
 * One "Send" dialog for anything: a page, a table, a row, a block, a comment. Opened by the header's Send button
 * or from anywhere with openSend() (the block menu, a comment thread, the page ⋯ menu, a table row).
 * mode "show" is "Show to…": members only, an Inbox item plus a live pop-up in their app.
 * Server: src/server/send-actions.ts. Rules (recipients, access, links): src/lib/send.ts.
 */
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Textarea, fieldClass } from "@/components/ui/Input";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";
import { LEVEL_LABEL } from "@/lib/access";
import { accessNote, isEmail, MAX_RECIPIENTS, parseRecipients, SEND_ACCESS, SEND_ACCESS_LABEL, splitAddresses, type SendAccess } from "@/lib/send";
import { getSendContext, sendItem, type SendContext } from "@/server/send-actions";

export const SEND_EVENT = "pbs:send";
export type SendRequest = { pageId?: string; blockId?: string; threadId?: string; hint?: string; mode?: "send" | "show" };
/** Opens the Send dialog of the page on screen. Without pageId it sends that page. */
export const openSend = (detail: SendRequest = {}) => window.dispatchEvent(new CustomEvent<SendRequest>(SEND_EVENT, { detail }));

type Notify = (text: string) => void;

/** The header's Send button; it also answers openSend() for this page. */
export function SendButton({ pageId, notify }: { pageId: string; notify?: Notify }) {
  const [req, setReq] = useState<(SendRequest & { pageId: string }) | null>(null);
  const own = useUndo(6000);
  useEffect(() => {
    const on = (e: Event) => setReq({ ...(e as CustomEvent<SendRequest>).detail, pageId: (e as CustomEvent<SendRequest>).detail?.pageId ?? pageId });
    window.addEventListener(SEND_EVENT, on);
    return () => window.removeEventListener(SEND_EVENT, on);
  }, [pageId]);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setReq({ pageId })} title="Email it or send it to people in PBS">
        Send
      </Button>
      {req ? <SendDialog key={JSON.stringify(req)} req={req} onClose={() => setReq(null)} notify={notify ?? own.show} /> : null}
      {notify ? null : <UndoStatus status={own.status} toast />}
    </>
  );
}

const KIND_LABEL: Record<SendContext["kind"], string> = { page: "page", table: "table", row: "row", block: "block", comment: "comment" };

function SendDialog({ req, onClose, notify }: { req: SendRequest & { pageId: string }; onClose: () => void; notify: Notify }) {
  const show = req.mode === "show";
  const [ctx, setCtx] = useState<SendContext | null>(null);
  const [error, setError] = useState("");
  const [tokens, setTokens] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [access, setAccess] = useState<SendAccess>("view");
  const [include, setInclude] = useState(true);
  const [compose, setCompose] = useState<{ mailto: string; gmail: string; url: string } | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void getSendContext({ pageId: req.pageId, blockId: req.blockId, threadId: req.threadId, hint: req.hint }).then((r) => {
      if (!live) return;
      if (!r.ok) return setError(r.error);
      setCtx(r.data);
      setSubject(r.data.subject);
      setAccess(r.data.canGrant ? r.data.defaultAccess : "link");
    });
    return () => void (live = false);
  }, [req]);

  const people = ctx?.people ?? [];
  const { recipients, invalid } = parseRecipients(tokens, people);
  const members = recipients.filter((r) => r.kind === "member");
  const outsiders = recipients.filter((r) => r.kind === "outsider");
  const needle = q.trim().toLowerCase();
  const options = needle
    ? people.filter((p) => !tokens.includes(`user:${p.id}`) && !recipients.some((r) => r.email.toLowerCase() === p.email.toLowerCase()) && `${p.name} ${p.email}`.toLowerCase().includes(needle)).slice(0, 6)
    : [];

  const add = (raw: string[]) => {
    const next = [...tokens];
    for (const t of raw) if (t && !next.includes(t)) next.push(t);
    setTokens(next.slice(0, MAX_RECIPIENTS + 5));
    setQ("");
    setActive(0);
    setError("");
  };
  const commitTyped = () => {
    const parts = splitAddresses(q);
    if (parts.length && parts.every((p) => isEmail(p) || show)) add(parts);
  };

  const submit = (via: "app" | "mail" | "show") =>
    start(async () => {
      setError("");
      const r = await sendItem({ target: { pageId: req.pageId, blockId: req.blockId, threadId: req.threadId, hint: req.hint }, to: tokens, subject, message, access, includeSnapshot: include, via });
      if (!r.ok) return setError(r.error);
      const d = r.data;
      if (via === "mail" && d.compose) return setCompose({ ...d.compose, url: d.outsiders && d.publicUrl ? d.publicUrl : d.memberUrl });
      const n = d.members + d.outsiders;
      const failed = d.emails.filter((e) => e.status === "failed");
      const logged = d.emails.filter((e) => e.status === "logged").length;
      const sent = d.emails.filter((e) => e.status === "sent").length;
      const parts = [
        via === "show" ? `Shown to ${n} ${n === 1 ? "person" : "people"}` : `Sent to ${n} ${n === 1 ? "person" : "people"}`,
        sent ? `${sent} email${sent === 1 ? "" : "s"} sent` : "",
        logged ? `${logged} email${logged === 1 ? "" : "s"} logged` : "",
        failed.length ? `${failed.length} email${failed.length === 1 ? "" : "s"} failed: ${failed[0].error}` : "",
      ];
      notify(parts.filter(Boolean).join(" · "));
      onClose();
    });

  const title = show ? "Show to someone" : `Send this ${ctx ? KIND_LABEL[ctx.kind] : "page"}`;
  const description = show ? "They get it in their Inbox, and a pop-up right away if PBS is open." : ctx ? `‘${ctx.title}’` : undefined;

  if (compose)
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title="Open in your mail app"
        description="Access is ready. Your own mail app sends it, so PBS keeps no copy."
        footer={
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        }
      >
        <div className="flex flex-col gap-2">
          <Button asChild variant="primary" className="w-fit">
            <a href={compose.mailto}>Open in my mail app</a>
          </Button>
          <Button asChild variant="secondary" className="w-fit">
            <a href={compose.gmail} target="_blank" rel="noopener noreferrer">
              Compose in Gmail
            </a>
          </Button>
          <p className="text-sm text-ink-3">Both open a new email with the same recipients, subject, message and this link:</p>
          <input readOnly aria-label="Link" value={compose.url} onFocus={(e) => e.target.select()} className={cx(fieldClass, "border-line-input h-8 px-2 text-sm text-ink-2")} />
        </div>
      </Dialog>
    );

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={description}
      className="max-w-xl"
      footer={
        ctx ? (
          <>
            {error ? (
              <p role="alert" className="mr-auto basis-full text-sm text-danger-ink">
                {error}
              </p>
            ) : null}
            {show ? null : (
              <Button variant="secondary" className="mr-auto" disabled={pending || !recipients.length || invalid.length > 0} onClick={() => submit("mail")} title="Grant access, then write the email in your own mail app or Gmail">
                Open in my mail app
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={pending || !recipients.length || invalid.length > 0 || recipients.length > MAX_RECIPIENTS || (!show && outsiders.length > 0 && !ctx.email.ready)}
              onClick={() => submit(show ? "show" : "app")}
            >
              {pending ? (show ? "Showing…" : "Sending…") : show ? "Show" : "Send"}
            </Button>
          </>
        ) : null
      }
    >
      {!ctx ? (
        error ? (
          <p className="text-sm text-ink-3">{error}</p>
        ) : (
          // The form's shape (To, Subject, Message, access), so the dialog doesn't grow when the people list arrives.
          <SkeletonGroup className="flex flex-col gap-4">
            {["h-8", show ? null : "h-11 min-[768px]:h-8", "h-20", "h-8 w-40"].map((box, i) =>
              box ? (
                <div key={i} className="flex flex-col gap-1.5">
                  <SkeletonText lines={1} className="w-20 text-sm" />
                  <Skeleton className={box} />
                </div>
              ) : null,
            )}
          </SkeletonGroup>
        )
      ) : (
        <div className="flex flex-col gap-4">
          {/* To */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="send-to" className="text-sm font-medium text-ink">
              To
            </label>
            <div className={cx(fieldClass, "border-line-input flex min-h-8 flex-wrap items-center gap-1 px-1.5 py-1")} onClick={() => input.current?.focus()}>
              {tokens.map((t) => {
                const p = t.startsWith("user:") ? people.find((x) => `user:${x.id}` === t) : people.find((x) => x.email.toLowerCase() === t.toLowerCase());
                const bad = invalid.includes(t);
                return (
                  <span key={t} className={cx("flex h-5 items-center gap-1 rounded-xs px-1.5 text-sm font-medium", bad ? "bg-danger-soft text-danger-ink" : "bg-active text-ink")}>
                    {p ? p.name : t}
                    {!p && !bad ? <span className="text-xs font-normal text-ink-3">outside</span> : null}
                    <button type="button" aria-label={`Remove ${p ? p.name : t}`} className="rounded-xs text-ink-3 hover:text-ink" onClick={() => setTokens(tokens.filter((x) => x !== t))}>
                      ×
                    </button>
                  </span>
                );
              })}
              <input
                ref={input}
                id="send-to"
                value={q}
                autoFocus
                role="combobox"
                aria-expanded={options.length > 0}
                aria-controls="send-to-options"
                aria-autocomplete="list"
                onChange={(e) => {
                  setQ(e.target.value);
                  setActive(0);
                }}
                onPaste={(e) => {
                  const parts = splitAddresses(e.clipboardData.getData("text"));
                  if (parts.length > 1) {
                    e.preventDefault();
                    add(parts);
                  }
                }}
                onBlur={commitTyped}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && options.length) (e.preventDefault(), setActive((active + 1) % options.length));
                  else if (e.key === "ArrowUp" && options.length) (e.preventDefault(), setActive((active - 1 + options.length) % options.length));
                  else if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && q.trim())) {
                    if (!q.trim()) return;
                    e.preventDefault();
                    if (options[active] && !isEmail(q.trim())) add([`user:${options[active].id}`]);
                    else commitTyped();
                  } else if (e.key === "Backspace" && !q && tokens.length) setTokens(tokens.slice(0, -1));
                }}
                placeholder={tokens.length ? "" : show ? "Name of someone in PBS" : "Names or email addresses"}
                className="w-24 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-ink-3"
              />
            </div>
            {options.length ? (
              <ul id="send-to-options" role="listbox" aria-label="People" className="flex max-h-48 flex-col overflow-y-auto rounded-md border border-line p-1">
                {options.map((o, i) => (
                  <li key={o.id} role="option" aria-selected={i === active}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => add([`user:${o.id}`])}
                      className={cx("flex w-full min-w-0 flex-col rounded-sm px-2.5 py-1.5 text-left transition-colors hover:bg-hover", i === active && "bg-hover")}
                    >
                      <span className="truncate text-sm text-ink">{o.name}</span>
                      <span className="truncate text-xs text-ink-3">{o.email}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {invalid.length ? (
              <p className="text-sm text-danger-ink">{show ? "Pick people in PBS from the list." : `Not an email address or a person here: ${invalid.join(", ")}`}</p>
            ) : recipients.length > MAX_RECIPIENTS ? (
              <p className="text-sm text-danger-ink">Send to {MAX_RECIPIENTS} people or fewer at a time.</p>
            ) : null}
          </div>

          {show ? null : (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="send-subject" className="text-sm font-medium text-ink">
                Subject
              </label>
              <Input id="send-subject" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="send-message" className="text-sm font-medium text-ink">
              Message
            </label>
            <Textarea id="send-message" value={message} maxLength={5000} rows={3} onChange={(e) => setMessage(e.target.value)} placeholder="Add a note (optional)" />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="send-access" className="text-sm font-medium text-ink">
              What they can do
            </label>
            <select id="send-access" value={access} onChange={(e) => setAccess(e.target.value as SendAccess)} className={cx(fieldClass, "border-line-input h-8 w-fit px-2 text-base")}>
              {SEND_ACCESS.map((a) => (
                <option key={a} value={a} disabled={a !== "link" && !ctx.canGrant}>
                  {SEND_ACCESS_LABEL[a]}
                </option>
              ))}
            </select>
            <p className="text-sm text-ink-3">
              {ctx.canGrant
                ? accessNote(access, { members: members.length > 0, outsiders: outsiders.length > 0 })
                : `You have ${LEVEL_LABEL[ctx.myLevel].toLowerCase()}, so you can send a link but not give access. Only people with Full access can share.`}
              {outsiders.length && access === "link" && ctx.publicLink ? ` This page has a public link (${ctx.publicLink === "comment" ? "can comment" : "can view"}); outside people get that.` : ""}
            </p>
          </div>

          {show ? null : (
            <div className="flex flex-col gap-1.5">
              <label className="flex items-center gap-2 text-sm font-medium text-ink">
                <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} className="size-4 accent-accent" />
                Include a link and a snapshot of the {KIND_LABEL[ctx.kind]}
              </label>
              {include ? <SnapshotPreview snapshot={ctx.snapshot} /> : <p className="text-sm text-ink-3">The email still carries the link.</p>}
            </div>
          )}

          <p className="border-t border-line pt-3 text-sm text-ink-3">
            {show
              ? "Members get an Inbox item and a pop-up in PBS. Nothing is emailed."
              : [
                  members.length || !outsiders.length ? `Members get it in their Inbox${ctx.email.ready ? ", and by email unless they turned that off" : ""}.` : "",
                  outsiders.length
                    ? ctx.email.ready
                      ? `Outside addresses get an email${ctx.email.mode === "log" ? " (Log only: written to Settings ▸ Sent mail, not sent)" : ""}.`
                      : "Email isn't set up, so outside addresses need “Open in my mail app”."
                    : "",
                  ctx.email.ready ? `${ctx.email.left} of 30 emails left this hour.` : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
          </p>
        </div>
      )}
    </Dialog>
  );
}

function SnapshotPreview({ snapshot }: { snapshot: SendContext["snapshot"] }) {
  if (!snapshot || (snapshot.kind === "lines" ? !snapshot.lines.length : !snapshot.rows.length)) return <p className="text-sm text-ink-3">Nothing to show yet; the email carries the link.</p>;
  return (
    <div className="max-h-36 overflow-y-auto rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink-2">
      {snapshot.kind === "lines" ? (
        snapshot.lines.map((l, i) => (
          <p key={i} className="truncate">
            {l}
          </p>
        ))
      ) : (
        <table className="w-full">
          <tbody>
            {snapshot.rows.map(([k, v], i) => (
              <tr key={i}>
                <td className="pr-3 align-top text-ink-3">{k}</td>
                <td className="text-ink">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
