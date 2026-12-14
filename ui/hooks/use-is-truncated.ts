import { useEffect, useState } from "react";

/**
 * Tracks whether an element's text is cut off (wider than the element), for
 * example a `truncate` label in a narrow grid column.
 *
 * Returns a callback ref for the element and whether it is truncated. It
 * measures again when the element is resized and when `content` changes, so
 * pass the text the element shows.
 */
export function useIsTruncated<T extends HTMLElement>(
  content: unknown,
): [(node: T | null) => void, boolean] {
  const [node, setNode] = useState<T | null>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  useEffect(() => {
    if (!node) {
      setIsTruncated(false);
      return;
    }

    const measure = () => {
      setIsTruncated(node.scrollWidth > node.clientWidth);
    };

    measure();

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(measure);

    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [node, content]);

  return [setNode, isTruncated];
}
