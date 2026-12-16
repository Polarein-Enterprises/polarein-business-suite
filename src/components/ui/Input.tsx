import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { IconAtRisk } from "./icons";
import { cx } from "./cx";

/* Fields: the field fill, a hairline border, and on focus an accent border with a soft 3 px accent ring. */
export const fieldClass =
  "w-full rounded-sm border bg-field text-ink placeholder:text-ink-3 transition-[border-color,box-shadow,background-color] focus-visible:border-accent focus-visible:bg-canvas focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-(--accent-ring) disabled:opacity-50 aria-invalid:border-danger aria-invalid:focus-visible:outline-danger-soft";

/** A native select or compact field: 32 px (44 on phones), the field look. Auto-width callers add `selectAutoClass`. */
export const selectClass = cx(fieldClass, "h-11 border-line-input px-2 text-base min-[768px]:h-8");
export const selectAutoClass = selectClass.replace("w-full ", "min-w-0 ");
/** A checkbox or radio: 16 px in the accent. */
export const checkClass = "size-4 shrink-0 accent-(--accent)";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cx(fieldClass, "border-line-input h-11 px-3 text-base min-[768px]:h-8 min-[768px]:px-2.5", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, rows = 3, ...rest }, ref) {
    return (
      <textarea
        ref={ref}
        rows={rows}
        className={cx(fieldClass, "border-line-input min-h-20 px-2.5 py-1.5 text-base", className)}
        {...rest}
      />
    );
  },
);

/**
 * Label + control + hint/error. Passes id, aria-describedby and aria-invalid to the child via render prop.
 */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [errId, hintId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink-2">
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {error ? (
        <p id={errId} className="flex items-start gap-1.5 text-sm text-danger-ink">
          <IconAtRisk size={15} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
      {hint ? (
        <p id={hintId} className="text-sm text-ink-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
