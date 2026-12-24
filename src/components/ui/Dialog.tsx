"use client";

import { useTranslations } from "next-intl";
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

function Header({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  const t = useTranslations("common.dialog");
  return (
    <div className="flex items-start justify-between gap-4">
      <div className={cx("flex flex-col gap-1", Boolean(action) && "min-w-0 flex-1")}>
        <RD.Title className="text-lg font-semibold text-ink">{title}</RD.Title>
        {description ? (
          <RD.Description className="text-sm text-ink-2">{description}</RD.Description>
        ) : null}
      </div>
      {action}
      <RD.Close
        data-close
        aria-label={t("close")}
        className="-mt-1 -mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink"
      >
        <IconClose size={16} />
      </RD.Close>
    </div>
  );
}

/**
 * The page behind dims under the theme's scrim, frosted (8 px blur, a touch more saturation). An element, not a component: Radix's Portal
 * reads the ref of each child to keep it mounted through its exit.
 */
const overlay = <RD.Overlay className="backdrop-fade fixed inset-0 z-40 bg-scrim backdrop-blur-sm backdrop-saturate-150" />;

/** --duration-exit in globals.css. */
const EXIT_MS = 120;

/**
 * A close that Radix asks for (Escape, the backdrop, ×, DialogClose) closes the dialog here at once, so its exit
 * plays, and reaches the caller when the exit is over. Callers that unmount the dialog on close still see it
 * animate out. Uncontrolled dialogs need none of this: Radix keeps them mounted through the exit.
 */
function useExitThenClose(open: boolean | undefined, onOpenChange?: (open: boolean) => void, beforeClose?: () => boolean) {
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
  return { open: open && !closing, onOpenChange: (o: boolean) => (o ? onOpenChange?.(true) : beforeClose?.() === false ? undefined : setClosing(true)) };
}

/**
 * Radix returns focus only to a Trigger; these dialogs are mostly opened by state, so remember what had focus when
 * `open` turned true and give it back on close (keyboard users otherwise land on the page body).
 */
function useReturnFocus(open: boolean | undefined, hasTrigger: boolean) {
  const from = useRef<HTMLElement | null>(null);
  const was = useRef(false);
  if (open && !was.current && typeof document !== "undefined") from.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; // ponytail: render-time read, runs before Radix moves focus in
  was.current = Boolean(open);
  return (e: Event) => {
    if (hasTrigger || !from.current?.isConnected) return;
    e.preventDefault();
    from.current.focus();
  };
}

/** Centred dialog for confirmations and short forms: the overlay surface with the lg shadow. A bottom sheet on phones. */
export function Dialog({ open, onOpenChange, trigger, title, description, children, footer, className, beforeClose, pinned, action }: BaseProps & { className?: string; /** A quiet button beside the title (Copy link). */ action?: ReactNode; /** For long forms: the title and the footer stay, only the middle scrolls. */ pinned?: boolean; /** Controlled use only: return false to stay open (unsaved changes). */ beforeClose?: () => boolean }) {
  const returnFocus = useReturnFocus(open, Boolean(trigger));
  return (
    <RD.Root {...useExitThenClose(open, onOpenChange, beforeClose)}>
      {trigger ? <RD.Trigger asChild>{trigger}</RD.Trigger> : null}
      <RD.Portal>
        {overlay}
        {/* Centred by inset-0 + m-auto + h-fit: Radix animates and unmounts the Content itself, so no wrapper. Escape mid-drag cancels the drag, not the dialog. */}
        <RD.Content
          onEscapeKeyDown={(e) => isDragging() && e.preventDefault()}
          onCloseAutoFocus={returnFocus}
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cx(
            "pop-in fixed inset-0 z-50 m-auto flex h-fit max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg flex-col gap-5 overflow-auto overscroll-contain rounded-lg bg-overlay p-6 shadow-lg",
            // Phones: a bottom sheet, the full width, above the home indicator.
            "max-sm:sheet-slide max-sm:top-auto max-sm:mb-0 max-sm:max-h-[90dvh] max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:p-5 max-sm:pb-[max(20px,env(safe-area-inset-bottom))]",
            pinned && "overflow-hidden",
            className,
          )}
        >
          <Header title={title} description={description} action={action} />
          {pinned ? <div className="-m-1 min-h-0 overflow-y-auto overscroll-contain p-1">{children}</div> : children}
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
  const returnFocus = useReturnFocus(open, Boolean(trigger));
  return (
    <RD.Root {...useExitThenClose(open, onOpenChange)}>
      {trigger ? <RD.Trigger asChild>{trigger}</RD.Trigger> : null}
      <RD.Portal>
        {overlay}
        <RD.Content
          onCloseAutoFocus={returnFocus}
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cx(
            "sheet-slide fixed z-50 flex flex-col gap-5 overflow-auto bg-overlay p-5 shadow-lg",
            "inset-x-0 bottom-0 max-h-[90dvh] rounded-t-lg pb-[max(20px,env(safe-area-inset-bottom))]",
            "sm:inset-y-2 sm:right-2 sm:left-auto sm:max-h-none sm:w-[440px] sm:rounded-lg sm:p-6",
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
