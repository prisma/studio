import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useRef,
} from "react";

import { Column } from "@/data";
import { ToggleGroup, ToggleGroupItem } from "@/ui/components/ui/toggle-group";
import { useStableUiStateKey, useUiState } from "@/ui/hooks/use-ui-state";
import { cn } from "@/ui/lib/utils";

import { badgeVariants } from "../../components/ui/badge";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import { describeUntouchedInsertValue } from "./insert-empty-value";

/**
 * Where a key moves the keyboard among `count` values from `index`, wrapping
 * at either end, or `null` when the key does not move. The same keys as the
 * toggle group's own roving focus.
 */
function getKeyboardMoveIndex(
  event: ReactKeyboardEvent,
  index: number,
  count: number,
): number | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }

  switch (event.key) {
    case "ArrowDown":
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
    case "PageUp":
      return 0;
    case "End":
    case "PageDown":
      return count - 1;
    default:
      return null;
  }
}

interface EnumChoice {
  key: string;
  label: ReactNode;
  value: string | null | undefined;
}

export interface EnumInputProps {
  column: Column;
  context: "edit" | "insert";
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: string | null | undefined) => void;
  options: string[];
  readonly: boolean;
  showSaveAction?: boolean;
  value: unknown;
}

export function EnumInput(props: EnumInputProps) {
  const {
    column,
    context,
    onNavigate,
    onSubmit,
    options,
    readonly,
    showSaveAction,
    value,
  } = props;
  const { defaultValue, nullable } = column;

  const inputStateKey = useStableUiStateKey("enum-input");
  const [currentValue, setCurrentValue] = useUiState<string | null | undefined>(
    inputStateKey,
    value == null ? value : String(value),
    { cleanupOnUnmount: true },
  );

  const { handleSave, handleCancel, handleKeyDown } = usePopoverActions({
    onNavigate,
    onSave: () => {
      if (currentValue !== value) {
        onSubmit(currentValue);

        return true;
      }

      return false;
    },
  });

  // The values behave like a radio group: the arrow keys (and Home/End) move
  // focus between them and pick the value they land on, so Enter, Tab or a
  // click outside stages what the keyboard moved to.
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const choices: EnumChoice[] = [
    ...(nullable
      ? [
          {
            key: "__PS_NULL__",
            label: <span className="italic">(NULL)</span>,
            value: null,
          },
        ]
      : []),
    // In the insert row, untouched (the database decides) is a choice too,
    // so a picked value can be taken back: "(default value)", or
    // "(required)" when there is no default. A nullable column with no
    // default needs none: untouched and (NULL) both store NULL.
    ...(context === "insert" && (defaultValue != null || !nullable)
      ? [
          {
            key: "__PS_UNTOUCHED__",
            label: (
              <span className="italic">
                {describeUntouchedInsertValue(column)}
              </span>
            ),
            value: undefined,
          },
        ]
      : []),
    ...options.map((option) => ({ key: option, label: option, value: option })),
  ];
  const pickedIndex = choices.findIndex(
    (choice) => choice.value === currentValue,
  );

  /** Moves to and picks the value a key leads to from `index`, if any. */
  const moveFrom = (event: ReactKeyboardEvent, index: number) => {
    const nextIndex = getKeyboardMoveIndex(event, index, choices.length);
    const nextChoice = nextIndex === null ? undefined : choices[nextIndex];

    if (readonly || nextIndex === null || !nextChoice) {
      return;
    }

    // Move now rather than leaving it to the toggle group, which moves focus
    // on a later task: a key pressed before that task runs (a quick Enter
    // after an arrow) would act on the value the keyboard was leaving.
    // Preventing the default also stops the toggle group's own move.
    event.preventDefault();
    setCurrentValue(nextChoice.value);
    itemRefs.current[nextIndex]?.focus();
  };

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="flex items-center gap-2 h-(--studio-cell-height) px-2 py-0 w-full text-sm text-muted-foreground">
        {currentValue === null ? (
          <span className="italic">(NULL)</span>
        ) : currentValue === undefined ? (
          <span className="italic">{describeUntouchedInsertValue(column)}</span>
        ) : (
          currentValue
        )}
      </div>
      <ToggleGroup
        className="flex-row flex-wrap justify-start gap-2 p-2 min-w-(--radix-popover-trigger-width) max-w-[300px] w-full border-t border-table-border overflow-y-scroll max-h-32"
        disabled={readonly}
        onKeyDown={(event) => {
          // A click on the row's empty padding focuses the row itself, which
          // the toggle group leaves there; move from the picked value.
          if (event.target === event.currentTarget) {
            moveFrom(event, pickedIndex === -1 ? 0 : pickedIndex);
          }
        }}
        onValueChange={(index) => {
          // Clicking the picked value again would clear it; keep it picked.
          const choice = choices[Number(index)];

          if (index !== "" && choice) {
            setCurrentValue(choice.value);
          }
        }}
        type="single"
        value={pickedIndex === -1 ? "" : String(pickedIndex)}
      >
        {choices.map((choice, index) => (
          <ToggleGroupItem
            className={cn(
              badgeVariants({
                variant: index === pickedIndex ? "default" : "outline",
              }),
              "h-auto min-w-0 shadow-none data-[state=on]:shadow-none data-[state=on]:ring-0 data-[state=on]:bg-chart-1/10 data-[state=on]:focus-visible:ring-ring/50 disabled:opacity-100",
              "focus:ring-accent-foreground focus:ring-offset-background focus:ring-offset-1",
            )}
            key={choice.key}
            onKeyDown={(event) => moveFrom(event, index)}
            ref={(element) => {
              itemRefs.current[index] = element;
            }}
            value={String(index)}
          >
            {choice.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <InputActions
        disabled={readonly}
        onCancel={handleCancel}
        onSave={handleSave}
        showSave={showSaveAction}
      />
    </div>
  );
}
