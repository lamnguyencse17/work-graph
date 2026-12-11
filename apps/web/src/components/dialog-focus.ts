import { useEffect, useRef, type RefObject } from "react";

/**
 * The dialog keeps its frame while its contents swap between the list and a
 * form, so the frame's own mount focus only fires once. Each body takes focus
 * when it appears, which is what makes Add profile reachable from the keyboard.
 */
export function useBodyFocus<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>("[data-dialog-initial-focus]")
      ?.focus();
  }, []);
  return ref;
}
