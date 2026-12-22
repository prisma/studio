import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  createContext,
  forwardRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { isGridInteractionSuppressionActive } from "@/ui/lib/grid-interaction-suppression";
import { cn } from "@/ui/lib/utils";

interface PopoverCellContextValue {
  /** Returns `"block"` when the editor must stay open. */
  commitInteractOutside: () => "block" | void;
  open: boolean;
  registerInteractOutsideAction: (
    action: (() => "block" | void) | null,
  ) => void;
  setOpen: (open: boolean) => void;
}

const PopoverCellContext = createContext<PopoverCellContextValue | null>(null);

const PopoverCell = ({
  children,
  onOpenChange,
  open: controlledOpen,
  ...props
}: PropsWithChildren<PopoverPrimitive.PopoverProps>) => {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const interactOutsideActionRef = useRef<(() => "block" | void) | null>(null);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(nextOpen);
      }

      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );
  const registerInteractOutsideAction = useCallback(
    (action: (() => "block" | void) | null) => {
      interactOutsideActionRef.current = action;
    },
    [],
  );
  const commitInteractOutside = useCallback(() => {
    return interactOutsideActionRef.current?.();
  }, []);

  return (
    <PopoverCellContext.Provider
      value={{
        commitInteractOutside,
        open,
        registerInteractOutsideAction,
        setOpen,
      }}
    >
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen} {...props}>
        {children}
      </PopoverPrimitive.Root>
    </PopoverCellContext.Provider>
  );
};
PopoverCell.displayName = "PopoverCell";

type PopoverCellTriggerProps = React.ComponentPropsWithoutRef<
  typeof PopoverPrimitive.Trigger
>;

const PopoverCellTrigger = forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Trigger>,
  PopoverCellTriggerProps
>(({ children, onDoubleClick, className, ...props }, ref) => {
  const context = useContext(PopoverCellContext);
  const { onClick, ...forwardedProps } = props;

  return (
    <PopoverPrimitive.Trigger
      className={cn("w-full h-full cursor-pointer", className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) {
          return;
        }

        if (shouldSuppressCellOpen(event)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        context?.setOpen(true);
      }}
      onDoubleClick={(event) => {
        onDoubleClick?.(event);
        if (event.defaultPrevented) {
          return;
        }

        if (shouldSuppressCellOpen(event)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        context?.setOpen(true);
      }}
      ref={(node) => {
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      {...forwardedProps}
    >
      {children}
    </PopoverPrimitive.Trigger>
  );
});
PopoverCellTrigger.displayName = "PopoverCellTrigger";

const PopoverCellContent = forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(
  (
    {
      className,
      align = "center",
      onInteractOutside,
      sideOffset = 4,
      ...props
    },
    ref,
  ) => {
    const context = useContext(PopoverCellContext);

    return (
      <PopoverPrimitive.Portal>
        <div className="ps">
          <PopoverPrimitive.Content
            {...props}
            align={align}
            className={cn(
              "flex flex-col gap-2 z-50 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg outline-none",
              className,
            )}
            data-studio-cell-editor="true"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
            }}
            onInteractOutside={(event) => {
              onInteractOutside?.(event);

              if (event.defaultPrevented) {
                return;
              }

              if (context?.commitInteractOutside() === "block") {
                event.preventDefault();
              }
            }}
            // we are handling this ourselves, do not let radix take over
            onEscapeKeyDown={(event) => event.preventDefault()}
            ref={ref}
            sideOffset={sideOffset}
          />
        </div>
      </PopoverPrimitive.Portal>
    );
  },
);
PopoverCellContent.displayName = PopoverPrimitive.Content.displayName;

function shouldSuppressCellOpen(event: MouseEvent<HTMLElement>): boolean {
  if (event.button !== 0) {
    return true;
  }

  if (isGridInteractionSuppressionActive()) {
    return true;
  }

  return false;
}

/**
 * Marks an editor footer action that the down arrow can reach from an empty
 * input (see `moveFocusAmongEditorActions`).
 */
export const EDITOR_ACTION_ATTRIBUTE = "data-studio-editor-action";

function isEditorAction(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    target.hasAttribute(EDITOR_ACTION_ATTRIBUTE)
  );
}

/**
 * Keyboard route to the editor footer actions: the down arrow moves from an
 * empty input (or a checkbox) to the first action and on to the next, and the
 * up arrow moves back, ending on the input. Tab keeps moving between cells.
 * Returns whether the key was handled.
 */
function moveFocusAmongEditorActions(
  event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>,
): boolean {
  if (
    (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return false;
  }

  const container = event.currentTarget;
  const target = event.target;

  if (!(container instanceof HTMLElement) || !(target instanceof HTMLElement)) {
    return false;
  }

  const actions = [
    ...container.querySelectorAll<HTMLElement>(
      `[${EDITOR_ACTION_ATTRIBUTE}]:not(:disabled)`,
    ),
  ];

  if (actions.length === 0) {
    return false;
  }

  const actionIndex = actions.indexOf(target);

  if (actionIndex === -1) {
    const startsFromEmptyField =
      ((target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement) &&
        target.value === "") ||
      target.getAttribute("role") === "checkbox";

    if (event.key !== "ArrowDown" || !startsFromEmptyField) {
      return false;
    }

    actions[0]!.focus();
  } else if (event.key === "ArrowDown") {
    actions[Math.min(actionIndex + 1, actions.length - 1)]!.focus();
  } else if (actionIndex > 0) {
    actions[actionIndex - 1]!.focus();
  } else {
    container
      .querySelector<HTMLElement>('input, textarea, [role="checkbox"]')
      ?.focus();
  }

  event.preventDefault();
  event.stopPropagation();

  return true;
}

export function usePopoverActions(actions: {
  /**
   * Keep the editor open, with its draft, when a click outside it triggers a
   * save that `onSave` blocks. Without this, such a click closes the editor
   * and drops the rejected draft.
   */
  keepOpenOnBlockedOutsideInteraction?: boolean;
  /**
   * Stage the current value. Return `true` when a changed value was staged,
   * `false` when nothing changed, or `"block"` to reject the save: the editor
   * stays open with focus intact, nothing is staged, and keyboard navigation
   * does not move off the cell.
   */
  onSave?: () => boolean | "block" | void;
  onCancel?: () => void;
  onNavigate?: (
    direction: "down" | "left" | "right" | "shift-tab" | "tab" | "up",
  ) => void;
}) {
  const {
    keepOpenOnBlockedOutsideInteraction = false,
    onCancel,
    onNavigate,
    onSave,
  } = actions;

  const context = useContext(PopoverCellContext);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  // Set once Escape cancels: closing blurs the input, which the popover reads
  // as an interaction outside, and that must not commit the cancelled edit.
  const isCancellingRef = useRef(false);
  // Set while a keyboard save runs: saving can move focus out of the editor
  // (the table view hands it back to the grid), which the popover also reads
  // as an interaction outside, and that must not save a second time.
  const isSavingRef = useRef(false);
  const commitIfChanged = useCallback(() => {
    if (isCancellingRef.current || isSavingRef.current) {
      return;
    }

    const result = onSaveRef.current?.();

    return result === "block" && keepOpenOnBlockedOutsideInteraction
      ? result
      : undefined;
  }, [keepOpenOnBlockedOutsideInteraction]);

  useEffect(() => {
    if (!context) {
      return;
    }

    context.registerInteractOutsideAction(commitIfChanged);

    return () => {
      context.registerInteractOutsideAction(null);
    };
  }, [commitIfChanged, context]);

  const handleSave = useCallback(() => {
    const editorElement = document.activeElement;

    isSavingRef.current = true;

    let result: boolean | "block" | void;

    try {
      result = onSave?.();
    } finally {
      isSavingRef.current = false;
    }

    // A rejected save keeps the editor open: nothing was staged, so
    // dismissing here would silently throw the user's draft away.
    if (result === "block") {
      return result;
    }

    blurIfStillActive(editorElement);
    context?.setOpen(false);

    return result;
  }, [context, onSave]);

  const handleCancel = useCallback(() => {
    const editorElement = document.activeElement;

    isCancellingRef.current = true;
    onCancel?.();
    blurIfStillActive(editorElement);
    context?.setOpen(false);
  }, [context, onCancel]);

  const isComposingKeyEvent = useComposingKeyCheck();

  const handleKeyDown = useCallback(
    (event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>) => {
      // While an input method (e.g. Japanese or Chinese input) is composing,
      // Enter confirms the composition and Escape abandons it; neither may
      // save or cancel the edit.
      if (isComposingKeyEvent(event)) {
        return;
      }

      if (moveFocusAmongEditorActions(event)) {
        return;
      }

      // A focused editor action (such as "Set to NULL") handles Enter and
      // Space itself, as a native button does.
      if (
        isEditorAction(event.target) &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.stopPropagation();
        return;
      }

      if (
        (event.key === "Enter" || event.key === "Return") &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        handleSave();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        handleCancel();
        return;
      }

      if (event.key === "Tab") {
        // The save result decides before navigation: a blocked save keeps
        // the editor open, with or without a navigation callback, so
        // native focus movement cannot dismiss the draft.
        if (handleSave() === "block") {
          event.preventDefault();
          event.stopPropagation();

          return;
        }

        if (!onNavigate) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        onNavigate(event.shiftKey ? "shift-tab" : "tab");
        return;
      }

      if ((!event.metaKey && !event.ctrlKey) || !onNavigate) {
        return;
      }

      const direction =
        event.key === "ArrowLeft"
          ? "left"
          : event.key === "ArrowRight"
            ? "right"
            : event.key === "ArrowUp"
              ? "up"
              : event.key === "ArrowDown"
                ? "down"
                : null;

      if (!direction) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (handleSave() === "block") {
        return;
      }

      onNavigate(direction);
    },
    [handleCancel, handleSave, isComposingKeyEvent, onNavigate],
  );

  return { handleCancel, handleKeyDown, handleSave };
}

/**
 * Returns a check for whether a key belongs to the input method rather than
 * the editor. A key does while `isComposing` is set. A key reported with
 * keyCode 229 does only while a composition is active, or, in Apple's WebKit
 * (Safari and every iOS browser), when it is the first key after one ended:
 * Safari ends the composition first, then sends the Enter that confirmed it
 * with keyCode 229 and `isComposing` false. Otherwise keyCode 229 is an
 * ordinary key: some Android soft keyboards report it for every key, Enter
 * included, right after the word being typed ends its composition, and that
 * Enter must still save.
 */
function useComposingKeyCheck() {
  // "ended": a composition just ended and no key has been checked since.
  const compositionRef = useRef<"composing" | "ended" | "none">("none");

  useEffect(() => {
    const handleStart = () => {
      compositionRef.current = "composing";
    };
    const handleEnd = () => {
      compositionRef.current = "ended";
    };

    document.addEventListener("compositionstart", handleStart, true);
    document.addEventListener("compositionend", handleEnd, true);

    return () => {
      document.removeEventListener("compositionstart", handleStart, true);
      document.removeEventListener("compositionend", handleEnd, true);
    };
  }, []);

  return useCallback(
    (event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>): boolean => {
      const nativeEvent = "nativeEvent" in event ? event.nativeEvent : event;
      const composition = compositionRef.current;

      if (composition === "ended") {
        compositionRef.current = "none";
      }

      if (nativeEvent.isComposing) {
        return true;
      }

      if (nativeEvent.keyCode !== 229) {
        return false;
      }

      return (
        composition === "composing" ||
        (composition === "ended" && navigator.vendor.startsWith("Apple"))
      );
    },
    [],
  );
}

/**
 * Blurs the editor element that had focus before a save or cancel, unless
 * that action already moved focus somewhere else. Saving a changed value
 * closes the table view's editor synchronously and focuses the grid; blurring
 * whatever is active afterwards would drop that focus onto `<body>`, and the
 * grid would then ignore typing.
 */
function blurIfStillActive(element: Element | null) {
  if (
    element instanceof HTMLElement &&
    element !== document.body &&
    document.activeElement === element
  ) {
    element.blur();
  }
}

export { PopoverCell, PopoverCellTrigger, PopoverCellContent };
