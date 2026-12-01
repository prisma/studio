import { useCallback, useState } from "react";

/**
 * Pastes that change more cells than this ask first. A single copied value
 * fills the whole selection, so with Cmd/Ctrl+A one paste can stage a change
 * in every cell on the page.
 */
export const LARGE_PASTE_CELL_COUNT = 20;

/**
 * Holds a large paste until the user confirms it. Small pastes apply at once.
 */
export function usePasteConfirmation<T>(apply: (changes: T[]) => void) {
  const [pending, setPending] = useState<T[] | null>(null);

  const request = useCallback(
    (changes: T[]) => {
      if (changes.length > LARGE_PASTE_CELL_COUNT) {
        setPending(changes);
        return;
      }

      apply(changes);
    },
    [apply],
  );

  const confirm = useCallback(() => {
    if (pending) {
      apply(pending);
    }

    setPending(null);
  }, [apply, pending]);

  const cancel = useCallback(() => {
    setPending(null);
  }, []);

  return {
    cancel,
    confirm,
    isOpen: pending !== null,
    prompt: `Paste into ${pending?.length ?? 0} cells?`,
    request,
  };
}
