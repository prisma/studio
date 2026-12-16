import type { CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * Pass `theme` ("light" or "dark") from Studio's resolved theme mode; Sonner
 * uses it for the parts not covered by the tokens below, such as the
 * description text. The `.ps` wrapper puts the toaster inside a Studio root,
 * as the other portalled components do, so the tokens and the `dark` class
 * reach it; `display: contents` keeps the wrapper out of the host page's
 * layout (inline, because Studio's utilities only match inside a `.ps`).
 *
 * Sonner's own focus rings are translucent black, which vanishes on a dark
 * card, so focus uses Studio's `--ring` token instead. The `!` is needed
 * because Sonner's unlayered styles beat Tailwind's layered utilities.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <div className="ps" style={{ display: "contents" }}>
      <Sonner
        className="toaster group"
        toastOptions={{
          classNames: {
            toast: "focus-visible:ring-2! focus-visible:ring-ring!",
            actionButton: "focus-visible:ring-2! focus-visible:ring-ring!",
          },
        }}
        style={
          {
            "--normal-bg": "var(--popover)",
            "--normal-text": "var(--popover-foreground)",
            "--normal-border": "var(--border)",
          } as CSSProperties
        }
        {...props}
      />
    </div>
  );
};

export { Toaster };
