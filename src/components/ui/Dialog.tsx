"use client";

import { Dialog as RD } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconClose } from "./icons";
import { cx } from "./cx";
import { isDragging } from "@/components/dnd/DndProvider";

interface BaseProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Element that opens the dialog. Omit for controlled use. */
  trigger?: ReactNode;
  title: ReactNode;
  /** One sentence under the title; also the accessible description. */
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, right-aligned, primary last. */
  footer?: ReactNode;
}

function Header({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-1">
        <RD.Title className="text-md font-semibold text-ink">{title}</RD.Title>
        {description ? (
          <RD.Description className="text-sm text-ink-2">{description}</RD.Description>
        ) : null}
      </div>
      <RD.Close
        aria-label="Close"
        className="-mt-1 -mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
      >
        <IconClose size={16} />
      </RD.Close>
    </div>
  );
}

/**
 * The page behind fades toward the canvas colour and softens under a 4 px blur; never a tinted scrim. An element,
 * not a component: Radix's Portal reads the ref of each child to keep it mounted through its exit.
 */
const overlay = <RD.Overlay className="backdrop-fade fixed inset-0 z-40 bg-canvas/75 backdrop-blur-xs" />;

/** --duration-exit in globals.css. */
const EXIT_MS = 120;

/**
 * A close that Radix asks for (Escape, the backdrop, ×, DialogClose) closes the dialog here at once, so its exit
 * plays, and reaches the caller when the exit is over. Callers that unmount the dialog on close still see it
 * animate out. Uncontrolled dialogs need none of this: Radix keeps them mounted through the exit.
 */
function useExitThenClose(open: boolean | undefined, onOpenChange?: (open: boolean) => void) {
  const [closing, setClosing] = useState(false);
  const latest = useRef(onOpenChange);
  useEffect(() => {
    latest.current = onOpenChange;
  });
  useEffect(() => {
    if (!closing) return;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      setClosing(false);
      latest.current?.(false);
    };
    const id = setTimeout(finish, EXIT_MS);
    // Unmounted mid-exit: tell the caller now.
    return () => (clearTimeout(id), finish());
  }, [closing]);
  if (open === undefined) return { open, onOpenChange };
  return { open: open && !closing, onOpenChange: (o: boolean) => (o ? onOpenChange?.(true) : setClosing(true)) };
}

/** Centred dialog for confirmations and short forms: canvas, 1 px hairline, soft shadow in light only. */
export function Dialog({ open, onOpenChange, trigger, title, description, children, footer, className }: BaseProps & { className?: string }) {
  return (
    <RD.Root {...useExitThenClose(open, onOpenChange)}>
      {trigger ? <RD.Trigger asChild>{trigger}</RD.Trigger> : null}
      <RD.Portal>
        {overlay}
        {/* Centred by inset-0 + m-auto + h-fit: Radix animates and unmounts the Content itself, so no wrapper. Escape mid-drag cancels the drag, not the dialog. */}
        <RD.Content
          onEscapeKeyDown={(e) => isDragging() && e.preventDefault()}
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cx("pop-in fixed inset-0 z-50 m-auto flex h-fit max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg flex-col gap-4 overflow-auto rounded-lg border border-line bg-canvas p-5 shadow-3", className)}
        >
          <Header title={title} description={description} />
          {children}
          {footer ? <div className="flex flex-wrap justify-end gap-2 pt-1">{footer}</div> : null}
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

/**
 * Sheet: slides from the right on desktop and from the bottom on phones.
 * Used for check-ins and task detail.
 */
export function Sheet({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  footer,
  className,
}: BaseProps & { className?: string }) {
  return (
    <RD.Root {...useExitThenClose(open, onOpenChange)}>
      {trigger ? <RD.Trigger asChild>{trigger}</RD.Trigger> : null}
      <RD.Portal>
        {overlay}
        <RD.Content
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cx(
            "sheet-slide fixed z-50 flex flex-col gap-5 overflow-auto border-line bg-canvas p-5 shadow-3",
            "inset-x-0 bottom-0 max-h-[90dvh] rounded-t-lg border-t pb-[max(20px,env(safe-area-inset-bottom))]",
            "sm:inset-y-0 sm:right-0 sm:left-auto sm:max-h-none sm:w-[440px] sm:rounded-none sm:rounded-l-lg sm:border-t-0 sm:border-l sm:p-6",
            className,
          )}
        >
          <Header title={title} description={description} />
          <div className="flex-1">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

export const DialogClose = RD.Close;
