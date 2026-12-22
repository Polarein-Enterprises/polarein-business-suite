"use client";

/*
 * 4B Button block (`/button`): runs configured actions (add_row, edit_rows, insert_blocks, open_url, confirm)
 * when clicked. Config JSON lives in block props so it syncs across collaborators via Yjs.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useState } from "react";
import { ButtonActionListEditor, RunActionButton } from "@/components/database/ButtonConfig";
import { IconSliders } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { buttonStepErrors, parseButtonBlockConfig, stringifyButtonBlockConfig, type ButtonBlockConfig } from "@/lib/buttons";

/**
 * H4: the settings edit a local draft. Closing (or Done) validates it: a valid draft is saved, an invalid one keeps the
 * popover open with the errors under each step, and the block's saved actions are never replaced by an empty list.
 */
function ButtonBlockView({ config, editable, onSave, onInsertBlocks }: { config: string; editable: boolean; onSave: (config: string) => void; onInsertBlocks: (blocks: { type: string; text: string }[]) => void }) {
  const t = useTranslations("editor.button");
  const cfg = parseButtonBlockConfig(config);
  const [draft, setDraft] = useState<ButtonBlockConfig | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const errors = draft ? buttonStepErrors(draft.actions) : {};
  const close = (save: boolean) => {
    if (save && draft) {
      if (Object.keys(errors).length) return setShowErrors(true);
      const next = stringifyButtonBlockConfig(draft);
      if (next !== stringifyButtonBlockConfig(cfg)) onSave(next);
    }
    setDraft(null);
    setShowErrors(false);
  };
  return (
    <div contentEditable={false} className="my-1.5 flex items-center gap-2">
      <RunActionButton label={cfg.label} actions={cfg.actions} onInsertBlocks={onInsertBlocks} />
      {editable ? (
        <RP.Root open={Boolean(draft)} onOpenChange={(o) => (o ? setDraft(cfg) : close(true))}>
          <RP.Trigger asChild>
            <button type="button" aria-label={t("configureLabel")} className="inline-flex h-7 items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-ink-4 transition-colors hover:bg-hover hover:text-ink-2">
              <IconSliders size={13} />
              {!cfg.actions.length ? <span>{t("configure")}</span> : null}
            </button>
          </RP.Trigger>
          <RP.Portal>
            <RP.Content align="start" sideOffset={6} collisionPadding={12} className="pop-in z-50 max-h-[75dvh] w-96 max-w-[calc(100vw-24px)] overflow-y-auto rounded-md bg-overlay p-3 text-sm text-ink shadow-md">
              {draft ? (
                <>
                  <label className="mb-2 flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-3">{t("label")}</span>
                    <input value={draft.label} maxLength={100} onChange={(e) => setDraft({ ...draft, label: e.target.value })} className={`${fieldClass} h-8 border-line-input px-2 text-sm`} />
                  </label>
                  <p className="mb-1.5 text-xs font-medium text-ink-3">{t("actions")}</p>
                  <ButtonActionListEditor actions={draft.actions} allowInsertBlocks errors={showErrors ? errors : {}} onChange={(actions) => setDraft({ ...draft, actions })} />
                  {showErrors && Object.keys(errors).length ? (
                    <p role="alert" className="mt-2 text-xs text-danger-ink">
                      {t("fix")}
                    </p>
                  ) : null}
                  <div className="mt-3 flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => close(false)}>
                      {t("discard")}
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => close(true)}>
                      {t("done")}
                    </Button>
                  </div>
                </>
              ) : null}
            </RP.Content>
          </RP.Portal>
        </RP.Root>
      ) : null}
    </div>
  );
}

export const buttonBlock = createReactBlockSpec(
  {
    type: "button",
    propSchema: {
      config: { default: "" },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => (
      <ButtonBlockView
        config={block.props.config}
        editable={editor.isEditable}
        onSave={(config) => editor.updateBlock(block, { props: { config } })}
        onInsertBlocks={(blocks) => editor.insertBlocks(blocks.map((b) => ({ type: b.type, content: b.text })) as never[], block, "after")}
      />
    ),
    toExternalHTML: ({ block }) => {
      const cfg = parseButtonBlockConfig(block.props.config);
      return <button type="button">{cfg.label}</button>;
    },
  },
);
