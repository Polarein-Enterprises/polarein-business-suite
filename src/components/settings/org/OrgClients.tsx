"use client";

/*
 * Settings ▸ Organisation ▸ People ▸ Clients (7.6 AC-8, AC-23): clients grouped by company, Add client (email, name, company),
 * and the companies themselves. Owners and admins only; the server re-checks every action (client-*-actions.ts).
 */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { addClient } from "@/server/client-invite-actions";
import { createClientCompany, deleteClientCompany, getClientAccessReport, listClientCompanies, listClients, moveClient } from "@/server/client-company-actions";

type Client = { id: string; name: string; email: string; active: boolean; companyId: string | null; company: string | null };
type Company = { id: string; name: string; clients: number };
const selectClass = cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8 min-[768px]:text-sm");

function AddClient({ companies, onClose, onDone }: { companies: Company[]; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("settings.org_clients");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? "none");
  const [newCompany, setNewCompany] = useState("");
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [pending, start] = useTransition();
  const fresh = companyId === "new";
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      const r = await addClient({ email, ...(name.trim() ? { name } : {}), ...(fresh ? { company: { name: newCompany } } : companyId !== "none" ? { company: { id: companyId } } : {}) });
      if (!r.ok) return setError(r.error);
      const d = r.data;
      if (d.status === "invalid") return setError(t("enterValidEmail"));
      if (d.status === "member") return setError(t("alreadyMember"));
      if (d.status === "deactivated") return setError(t("deactivatedPerson"));
      if (d.note) return (setNote(d.note), onDone());
      onDone();
      onClose();
    });
  };
  return (
    <Dialog open onOpenChange={(o) => o || onClose()} className="max-[767px]:[&_[data-close]]:size-11" title={t("addGuest")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t("email")}>{(f) => <Input {...f} type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("nameClientCom")} />}</Field>
        <Field label={t("name")}>{(f) => <Input {...f} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label={t("company")}>
          {(f) => (
            <select {...f} value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={selectClass}>
              <option value="none">{t("noCompany")}</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="new">{t("newCompany")}</option>
            </select>
          )}
        </Field>
        {fresh ? <Field label={t("companyName")}>{(f) => <Input {...f} required maxLength={80} value={newCompany} onChange={(e) => setNewCompany(e.target.value)} />}</Field> : null}
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
        {note ? <p role="status" className="text-sm text-warning-ink">{note}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className="max-[767px]:h-11" onClick={onClose}>
            {note ? t("close") : t("cancel")}
          </Button>
          {note ? null : (
            <Button type="submit" variant="primary" className="max-[767px]:h-11" disabled={pending || !email.trim()}>
              {pending ? t("inviting") : t("invite")}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

function CanSee({ client, onClose }: { client: Client; onClose: () => void }) {
  const t = useTranslations("settings.org_clients");
  const [data, setData] = useState<{ pages: { id: string; title: string; private: boolean }[]; views: { id: string; label: string; private: boolean }[] }>();
  const [error, setError] = useState<string>();
  useEffect(() => void getClientAccessReport(client.id).then((r) => (r.ok ? setData(r.data) : setError(r.error))), [client.id]);
  return (
    <Dialog open onOpenChange={(o) => o || onClose()} className="max-[767px]:[&_[data-close]]:size-11" title={t("canSeeName", { name: client.name })}>
      {!data ? <p className="text-sm text-ink-3">{error ?? t("loading")}</p> : null}
      {data && !data.pages.length && !data.views.length ? <p className="text-sm text-ink-3">{t("nothingShared")}</p> : null}
      {data ? (
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto text-sm">
          {data.pages.map((p) => (
            <li key={p.id}>
              {p.private ? (
                <span className="text-ink-3">{t("privatePage")}</span>
              ) : (
                <Link href={`/p/${p.id}`} className="text-ink underline decoration-line-strong underline-offset-2">
                  {p.title}
                </Link>
              )}
            </li>
          ))}
          {data.views.map((v) => (
            <li key={v.id} className="text-ink">
              {v.private ? <span className="text-ink-3">{t("privatePage")}</span> : v.label}
            </li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  );
}

export function OrgClients({ query }: { query: string }) {
  const t = useTranslations("settings.org_clients");
  const [clients, setClients] = useState<Client[] | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [adding, setAdding] = useState(false);
  const [seeing, setSeeing] = useState<Client | null>(null);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([listClients(), listClientCompanies()]);
    if (a.ok) setClients(a.data);
    if (b.ok) setCompanies(b.data);
    if (!a.ok) setError(a.error);
  }, []);
  useEffect(() => void load(), [load]);
  const act = (f: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      setError(undefined);
      const r = await f();
      if (!r.ok) setError(r.error);
      await load();
    });
  const q = query.trim().toLowerCase();
  const shown = (clients ?? []).filter((c) => !q || `${c.name} ${c.email} ${c.company ?? ""}`.toLowerCase().includes(q));
  return (
    <div className={cx("flex flex-col gap-6", pending && "opacity-70")} aria-busy={pending}>
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink-2">{t("guests")}</h2>
          <Button variant="primary" className="max-[767px]:h-11" icon={<IconPlus size={14} />} onClick={() => (void load(), setAdding(true))}>
            {t("addGuest")}
          </Button>
        </div>
        {clients === null ? <p className="text-sm text-ink-3">{error ?? t("loading")}</p> : null}
        {clients && !shown.length ? <p className="text-sm text-ink-3">{t("noGuests")}</p> : null}
        <ul className="flex flex-col divide-y divide-line-faint">
          {shown.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-ink">{c.name}</span>
                <span className="truncate text-xs text-ink-3">{c.email}</span>
              </span>
              <select aria-label={t("companyFor", { name: c.name })} value={c.companyId ?? ""} onChange={(e) => act(() => moveClient(c.id, e.target.value || null))} className={cx(selectClass, "w-auto max-w-48")}>
                <option value="">{t("noCompany")}</option>
                {companies.map((co) => (
                  <option key={co.id} value={co.id}>
                    {co.name}
                  </option>
                ))}
              </select>
              <Button variant="ghost" size="sm" className="max-[767px]:h-11" onClick={() => setSeeing(c)}>
                {t("canSee")}
              </Button>
              {c.active ? (
                <Link href={`/preview-client?as=${c.id}`} className="inline-flex min-h-7 items-center rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink max-[767px]:min-h-11">
                  {t("viewAs")}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium text-ink-2">{t("companies")}</h2>
        <ul className="flex flex-col divide-y divide-line-faint">
          {companies.map((c) => (
            <li key={c.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
              <span className="num text-ink-3">{c.clients}</span>
              <Button variant="ghost" size="sm" className="max-[767px]:h-11" disabled={c.clients > 0} title={c.clients ? t("moveClientsFirst") : undefined} onClick={() => act(() => deleteClientCompany(c.id))}>
                {t("delete")}
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act(async () => {
              const r = await createClientCompany(newName);
              if (r.ok) setNewName("");
              return r;
            });
          }}
        >
          <Input aria-label={t("newCompany2")} value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} placeholder={t("newCompany2")} className="max-w-64" />
          <Button type="submit" variant="secondary" className="max-[767px]:h-11" disabled={!newName.trim()}>
            {t("add")}
          </Button>
        </form>
      </section>
      {error && clients ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {seeing ? <CanSee client={seeing} onClose={() => setSeeing(null)} /> : null}
      {adding ? <AddClient key={companies.map((c) => c.id).join()} companies={companies} onClose={() => setAdding(false)} onDone={() => void load()} /> : null}
    </div>
  );
}
