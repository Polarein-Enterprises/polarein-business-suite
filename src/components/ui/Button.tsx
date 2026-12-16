"use client";

import { Slot } from "radix-ui";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Kbd } from "./Kbd";
import { Tooltip } from "./Tooltip";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

/*
 * Buttons (DESIGN.md "Components"): one radius (8 px), three heights, flat, a press scale of 0.97. Primary is the one
 * filled accent button on a screen; secondary a grey tint; ghost plain text that gains the hover fill. Hover styles
 * apply only where the pointer can hover. The focus ring comes from `.btn` in effects.css.
 */
const base =
  "inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap btn rounded-sm border font-medium press disabled:opacity-50 disabled:pointer-events-none [&_svg]:shrink-0";

const variants: Record<ButtonVariant, string> = {
  primary: "border-transparent bg-accent text-accent-ink hover:bg-accent-hover",
  secondary: "border-transparent bg-active text-ink hover:bg-line-strong",
  ghost: "border-transparent bg-transparent text-ink-2 hover:bg-hover hover:text-ink aria-expanded:bg-hover aria-pressed:bg-active aria-pressed:text-ink",
  danger: "border-transparent bg-danger-fill text-white hover:bg-danger-fill-hover",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-7 gap-1.5 px-2.5 text-sm",
  md: "h-8 px-3 text-sm",
  lg: "h-10 px-4 text-base",
};

const iconSizes: Record<ButtonSize, string> = {
  sm: "size-7",
  md: "size-8",
  lg: "size-10",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Icon before the label. */
  icon?: ReactNode;
  /** Shortcut shown inside the button, e.g. "C". */
  shortcut?: string;
  /** Render as the child element (e.g. a Next <Link>). */
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, shortcut, asChild, className, children, type, ...rest },
  ref,
) {
  const classes = cx(base, variants[variant], sizes[size], className);
  if (asChild) {
    return (
      <Slot.Root ref={ref} data-variant={variant} className={classes} {...rest}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button ref={ref} type={type ?? "button"} data-variant={variant} className={classes} {...rest}>
      {icon}
      {children}
      {shortcut ? (
        // A keyboard hint: hidden on phones and touch screens, and from the button's name.
        <Kbd aria-hidden className="-mr-1 ml-1 max-[767px]:hidden pointer-coarse:hidden">
          {shortcut}
        </Kbd>
      ) : null}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** Required: becomes aria-label and the tooltip text. */
  label: string;
  icon: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shortcut?: string;
  /** Hide the tooltip (e.g. inside a toolbar that already labels it). */
  noTooltip?: boolean;
  tooltipSide?: "top" | "right" | "bottom" | "left";
}

/** Square button with an icon. Always has an accessible name and a tooltip with its shortcut. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = "ghost", size = "md", shortcut, noTooltip, tooltipSide, className, type, ...rest },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type ?? "button"}
      aria-label={label}
      data-variant={variant}
      className={cx(base, variants[variant], iconSizes[size], "px-0", className)}
      {...rest}
    >
      {icon}
    </button>
  );
  if (noTooltip) return button;
  return (
    <Tooltip content={label} shortcut={shortcut} side={tooltipSide}>
      {button}
    </Tooltip>
  );
});
