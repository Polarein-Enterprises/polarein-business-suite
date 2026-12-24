"use client";

/* The two drawn pieces every formula field shares (FormulaEditor.tsx, and the page blocks' ExprInput.tsx): the inked text and the one-click fix. */
import { useTranslations } from "next-intl";
import type { CSSProperties } from "react";
import { paint, type callAt, type FormulaIssue } from "@/lib/formula";
import { TAG_BG, TAG_INK } from "@/lib/props/registry";
import { pieces } from "./formula-pieces";

/** Ink per kind of word, from the tag palette so it reads in every theme. A column is a pill drawn without padding, so the text keeps its place under the caret. */
const INK: Record<string, CSSProperties> = {
  column: { background: TAG_BG.blue, color: TAG_INK.blue, borderRadius: 4, boxShadow: `0 0 0 1.5px ${TAG_BG.blue}`, boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" },
  function: { color: TAG_INK.purple },
  text: { color: TAG_INK.green },
  number: { color: TAG_INK.orange },
};

/** Formula text in its inks, with error spans underlined. */
export function Ink({ text, errors = [] }: { text: string; errors?: { start: number; end: number }[] }) {
  return pieces(text.length, paint(text), errors).map((p) => (
    <span key={p.start} style={INK[p.kind]} className={p.error ? "underline decoration-danger decoration-wavy underline-offset-4" : undefined}>
      {text.slice(p.start, p.end)}
    </span>
  ));
}

/** "Change to …": puts an engine fix in with one click. */
export function FixButton({ fix, onClick }: { fix: NonNullable<FormulaIssue["fix"]>; onClick: () => void }) {
  const tr = useTranslations("database.formulaEditor");
  return (
    <button type="button" onClick={onClick} className="flex h-9 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-sm bg-hover px-2 text-sm text-ink hover:bg-active md:h-7">
      {fix.text ? tr.rich("changeTo", { text: fix.text, code: (c) => <code className="max-w-48 truncate">{c}</code> }) : tr("removeIt")}
    </button>
  );
}

/** The function the caret is in, with the value being typed in bold, then what the function does. */
export function CallHint({ call }: { call: NonNullable<ReturnType<typeof callAt>> }) {
  return (
    <>
      {call.name}(
      {call.params.map((p, i) => (
        <span key={i}>
          {i ? ", " : ""}
          <span className={i === Math.min(call.arg, call.params.length - 1) ? "font-medium text-ink" : undefined}>{p}</span>
        </span>
      ))}
      ) <span className="pl-1">{call.help}</span>
    </>
  );
}
