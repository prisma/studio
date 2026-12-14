import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { useStudio } from "./context";

interface StudioHeaderProps {
  children?: React.ReactNode;
  className?: string;
  endContent?: React.ReactNode;
  /** Keep the heading in the accessibility tree (`sr-only`) while hiding it visually. */
  hideTitleVisually?: boolean;
  /** Names the current view so every screen says where you are. */
  title?: string;
}

export function StudioHeader(props: StudioHeaderProps) {
  const { chrome, toggleNavigation, isNavigationOpen } = useStudio();
  const showNavigationToggle = chrome?.navigation ?? true;
  const hasVisibleTitle = Boolean(props.title) && !props.hideTitleVisually;
  const hasVisibleContent =
    showNavigationToggle ||
    hasVisibleTitle ||
    Boolean(props.children) ||
    props.endContent != null;

  if (!hasVisibleContent) {
    return props.title ? <h1 className="sr-only">{props.title}</h1> : null;
  }

  return (
    <div
      className={cn(
        "flex w-full border-b border-border bg-card px-2 py-2.5",
        // Header icons at 14px with a finer stroke, in scale with 14px labels.
        "[&_button_svg]:size-3.5 [&_button_svg]:stroke-[1.75]",
        props.className,
      )}
    >
      <div className="flex w-full items-center gap-3">
        <div className="flex min-w-0 grow items-center gap-2">
          {showNavigationToggle ? (
            <Button
              aria-label={
                isNavigationOpen ? "Close navigation" : "Open navigation"
              }
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={toggleNavigation}
            >
              {isNavigationOpen ? (
                <PanelLeftClose data-icon="inline-start" />
              ) : (
                <PanelLeftOpen data-icon="inline-start" />
              )}
            </Button>
          ) : null}
          {props.title ? (
            // Long table and stream names truncate so the controls stay usable.
            <h1
              className={
                props.hideTitleVisually
                  ? "sr-only"
                  : "min-w-0 truncate pr-1 font-sans text-base font-semibold text-foreground"
              }
              title={props.hideTitleVisually ? undefined : props.title}
            >
              {props.title}
            </h1>
          ) : null}
          {props.children}
        </div>

        {props.endContent != null ? (
          <div
            data-testid="studio-header-end-controls"
            className="flex shrink-0 items-center gap-2 pl-2"
          >
            {props.endContent}
          </div>
        ) : null}
      </div>
    </div>
  );
}
