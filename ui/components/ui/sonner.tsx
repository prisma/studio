import type { CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * Pass `theme` ("light" or "dark") from Studio's resolved theme mode; Sonner
 * uses it for the parts not covered by the tokens below, such as the
 * description text. The `.ps` wrapper puts the toaster inside a Studio root,
 * as the other portalled components do, so the tokens and the `dark` class
 * reach it.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <div className="ps">
      <Sonner
        className="toaster group"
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
