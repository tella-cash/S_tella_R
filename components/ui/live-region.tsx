import type { ReactNode } from "react";

/**
 * A polite live region for status and error text that appears after an async
 * step (an RPC call, a wallet prompt, a confirmation).
 *
 * WHY IT IS A COMPONENT AND NOT A ONE-LINER. Screen readers only announce
 * changes inside a live region that was ALREADY in the DOM. A banner that is
 * mounted together with its text — `{error && <div role="status">…</div>}` —
 * is read by some readers and silently skipped by others. So the region is
 * always rendered, and only its children come and go.
 *
 * Put margins and borders on the child, not on this wrapper: an empty region
 * should take up no space.
 *
 * `aria-atomic` makes a changed message read in full rather than as a diff.
 * Pass `className="sr-only"` for a status that has no visible counterpart.
 */
export function LiveRegion({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className={className}>
      {children}
    </div>
  );
}
