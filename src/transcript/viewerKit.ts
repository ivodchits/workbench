// What the media viewer and the compare view (efficiency plan M1) share: their
// element helpers, and the one overlay a host shows at a time.

export interface MediaViewer {
  close(): void;
  /** Which item it shows, by position in its list (the compare view: its first). */
  readonly index: number;
}

/** The overlay open over each host: opening another closes it. */
export const hostViewers = new WeakMap<HTMLElement, MediaViewer>();

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", "wb-media-btn", label);
  b.type = "button";
  b.title = title;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}
