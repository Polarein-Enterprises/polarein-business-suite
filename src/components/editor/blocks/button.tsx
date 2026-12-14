"use client";

/*
 * 4B Button block (`/button`): runs configured actions (add_row, edit_rows, insert_blocks, open_url, confirm)
 * when clicked. Config JSON lives in block props so it syncs across collaborators via Yjs.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { Popover as RP } from "radix-ui";
import { useState } from "react";
import { ButtonActionListEditor, RunActionButton } from "@/components/database/ButtonConfig";
import { IconSliders } from "@/components/ui/icons";
import { parseButtonBlockConfig, stringifyButtonBlockConfig } from "@/lib/buttons";

export const buttonBlock = createReactBlockSpec(
  {
    type: "button",
    propSchema: {
      config: { default: "" },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => {
      const cfg = parseButtonBlockConfig(block.props.config);
      const [open, setOpen] = useState(false);

      const updateCfg = (patch: Partial<typeof cfg>) => {
        editor.updateBlock(block, { props: { config: stringifyButtonBlockConfig({ ...cfg, ...patch }) } });
      };

      return (
        <div contentEditable={false} className="my-1.5 flex items-center gap-2">
          <RunActionButton
            label={cfg.label}
            actions={cfg.actions}
            onInsertBlocks={(blocks) => {
              const mapped = blocks.map((b) => ({ type: b.type, content: b.text })) as never[];
              editor.insertBlocks(mapped, block, "after");
            }}
          />
          {editor.isEditable ? (
            <RP.Root open={open} onOpenChange={setOpen}>
              <RP.Trigger asChild>
                <button
                  type="button"
                  aria-label="Configure button"
                  className="inline-flex h-7 items-center gap-1 rounded-xs px-1.5 text-xs text-ink-3 hover:bg-hover hover:text-ink"
                >
                  <IconSliders size={13} />
                  {!cfg.actions.length ? <span>Configure</span> : null}
                </button>
              </RP.Trigger>
              <RP.Portal>
                <RP.Content align="start" sideOffset={6} className="z-50 max-h-[75dvh] w-96 overflow-y-auto rounded-md border border-line bg-elevated p-3 shadow-lg">
                  <div className="mb-2 flex flex-col gap-1">
                    <label className="text-xs text-ink-3">Button label</label>
                    <input
                      value={cfg.label}
                      maxLength={100}
                      onChange={(e) => updateCfg({ label: e.target.value })}
                      className="h-8 rounded-xs border border-line bg-canvas px-2 text-sm text-ink outline-none"
                    />
                  </div>
                  <p className="mb-1.5 text-xs text-ink-3">Actions</p>
                  <ButtonActionListEditor
                    actions={cfg.actions}
                    allowInsertBlocks
                    onChange={(actions) => updateCfg({ actions })}
                  />
                </RP.Content>
              </RP.Portal>
            </RP.Root>
          ) : null}
        </div>
      );
    },
    toExternalHTML: ({ block }) => {
      const cfg = parseButtonBlockConfig(block.props.config);
      return <button type="button">{cfg.label}</button>;
    },
  },
);
