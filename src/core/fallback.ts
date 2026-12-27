import type {
  ScreenfullFallbackContext,
  ScreenfullFallbackHandler,
  ScreenfullOptions,
} from "./typing";

interface PropertySnapshot {
  property: string;
  value: string;
  priority: string;
}

const overflowProperties = ["overflow", "overflow-x", "overflow-y"];
const properties = [
  "position",
  "inset",
  "top",
  "right",
  "bottom",
  "left",
  "width",
  "height",
  "max-width",
  "max-height",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "z-index",
  ...overflowProperties,
  "background-color",
  "box-sizing",
];

function snapshotStyles(style: CSSStyleDeclaration, names: string[]) {
  // A shorthand can be empty even when some of its longhands are set.
  const snapshot: PropertySnapshot[] = Array.from(style)
    .filter((property) => names.indexOf(property) !== -1)
    .map((property) => ({
      property,
      value: style.getPropertyValue(property),
      priority: style.getPropertyPriority(property),
    }));
  return () => {
    for (const name of names) style.removeProperty(name);
    for (const { property, value, priority } of snapshot)
      style.setProperty(property, value, priority);
  };
}

const activeCssFallbacks = new WeakMap<Document, CssFallback>();

export class CssFallback implements ScreenfullFallbackHandler {
  private element: HTMLElement | null = null;
  private restoreStyles: (() => void) | null = null;
  private restoreOverflow: (() => void) | null = null;
  private scrollX = 0;
  private scrollY = 0;
  private className = "";
  private addedClass = false;
  private lockedScroll = false;

  enter({ element, document: doc, options }: ScreenfullFallbackContext): void {
    const HTMLElementConstructor = doc.defaultView?.HTMLElement;
    if (
      !HTMLElementConstructor ||
      !(element instanceof HTMLElementConstructor)
    ) {
      throw new TypeError("CSS fallback requires an HTMLElement.");
    }
    const active = activeCssFallbacks.get(doc);
    if (active && active !== this) {
      throw new Error("Another CSS fullscreen fallback is already active.");
    }
    activeCssFallbacks.set(doc, this);
    try {
      this.element = element as HTMLElement;
      this.className = options.fallbackClass ?? "vue-screenfull-fallback";
      this.restoreStyles = snapshotStyles(this.element.style, properties);
      this.scrollX = doc.defaultView?.scrollX ?? 0;
      this.scrollY = doc.defaultView?.scrollY ?? 0;
      const fallbackStyles: ReadonlyArray<readonly [string, string]> = [
        ["position", "fixed"],
        ["inset", "0"],
        ["top", "0"],
        ["right", "0"],
        ["bottom", "0"],
        ["left", "0"],
        ["box-sizing", "border-box"],
        ["width", "100vw"],
        ["height", "100vh"],
        ["height", "100dvh"],
        ["max-width", "none"],
        ["max-height", "none"],
        ["margin", "0"],
        ["z-index", "2147483647"],
        ["overflow", "auto"],
        ["background-color", this.element.style.backgroundColor || "Canvas"],
      ];
      for (const [property, value] of fallbackStyles)
        this.element.style.setProperty(property, value, "important");
      if (!this.element.classList.contains(this.className)) {
        this.element.classList.add(this.className);
        this.addedClass = true;
      }
      this.lockedScroll = options.lockScroll !== false;
      if (
        this.lockedScroll &&
        doc.body &&
        this.element !== doc.documentElement &&
        this.element !== doc.body
      ) {
        this.restoreOverflow = snapshotStyles(
          doc.body.style,
          overflowProperties,
        );
        doc.body.style.setProperty("overflow", "hidden", "important");
      }
    } catch (cause) {
      try {
        this.exit({ element, document: doc, options });
      } finally {
        if (activeCssFallbacks.get(doc) === this)
          activeCssFallbacks.delete(doc);
      }
      throw cause;
    }
  }

  exit({ document: doc }: ScreenfullFallbackContext): void {
    if (!this.element || !this.restoreStyles) return;
    try {
      this.restoreStyles();
      if (this.addedClass) this.element.classList.remove(this.className);
      this.restoreOverflow?.();
      if (this.lockedScroll)
        doc.defaultView?.scrollTo?.(this.scrollX, this.scrollY);
    } finally {
      if (activeCssFallbacks.get(doc) === this) activeCssFallbacks.delete(doc);
      this.element = null;
      this.restoreStyles = null;
      this.restoreOverflow = null;
      this.addedClass = false;
      this.lockedScroll = false;
    }
  }
}

export function createFallback(
  options: ScreenfullOptions,
): ScreenfullFallbackHandler | null {
  if (!options.fallback || options.fallback === "none") return null;
  return options.fallback === "css" ? new CssFallback() : options.fallback;
}
