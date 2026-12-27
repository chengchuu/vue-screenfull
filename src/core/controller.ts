import { detectFullscreenApi } from "./api-map";
import { createFallback } from "./fallback";
import { makeError, normalizeError } from "./errors";
import type {
  RawFullscreenApi,
  ScreenfullChangeListener,
  ScreenfullController,
  ScreenfullError,
  ScreenfullErrorListener,
  ScreenfullFallbackHandler,
  ScreenfullOptions,
  ScreenfullRequestOptions,
  ScreenfullResult,
  ScreenfullState,
  ScreenfullStatus,
} from "./typing";

const success = (
  mode: "native" | "fallback",
  element: Element | null,
): ScreenfullResult => ({
  ok: true,
  mode,
  element,
  error: null,
});

// Document-level fullscreen events and fullscreenElement expose the outer shadow host.
function documentTarget(element: Element): Element {
  const root = element.getRootNode();
  return root === element.ownerDocument
    ? element
    : documentTarget((root as ShadowRoot).host);
}

export function createScreenfullController(
  supplied: ScreenfullOptions = {},
): ScreenfullController {
  const doc =
    supplied.document ??
    (typeof document === "undefined" ? undefined : document);
  const raw = doc ? detectFullscreenApi(doc) : null;
  const changes = new Set<ScreenfullChangeListener>();
  const errors = new Set<ScreenfullErrorListener>();
  let fallback: ScreenfullFallbackHandler | null = null;
  let fallbackExit: Promise<void> | null = null;
  let fallbackElement: Element | null = null;
  let activeFallbackOptions: ScreenfullOptions = supplied;
  let previousFocus: HTMLElement | null = null;
  let pending = false;
  let pendingTarget: Element | null = null;
  let destroyed = false;
  let currentError: ScreenfullError | null = null;
  const requestInterruption = (target: Element) => {
    if (destroyed)
      return makeError(
        "REQUEST_FAILED",
        "The fullscreen controller was destroyed.",
      );
    if (!target.isConnected || target.ownerDocument !== doc)
      return makeError(
        "TARGET_NOT_CONNECTED",
        "The fullscreen target must be connected to the current document.",
      );
    return null;
  };
  const nativeElement = (): Element | null =>
    doc && raw
      ? ((doc as unknown as Record<string, unknown>)[
          raw.fullscreenElement
        ] as Element | null)
      : null;
  let currentStatus: ScreenfullStatus = !doc
    ? "unsupported"
    : nativeElement()
      ? "fullscreen"
      : "idle";
  const state = (): ScreenfullState => ({
    isEnabled: Boolean(
      doc &&
      raw &&
      (doc as unknown as Record<string, unknown>)[raw.fullscreenEnabled] !==
        false,
    ),
    isFullscreen: Boolean(nativeElement() || fallbackElement),
    isFallback: Boolean(fallbackElement),
    element: nativeElement() || fallbackElement,
    status: currentStatus,
  });
  const notify = <T>(listener: ((value: T) => void) | undefined, value: T) => {
    if (destroyed || !listener) return;
    try {
      listener(value);
    } catch (cause) {
      if (typeof console !== "undefined")
        console.error("[vue-screenfull] Listener failed.", cause);
    }
  };
  let lastState: ScreenfullState | null = null;
  let lastFullscreen = state().isFullscreen;
  const emitChange = () => {
    const value = state();
    if (
      lastState &&
      lastState.isEnabled === value.isEnabled &&
      lastState.isFullscreen === value.isFullscreen &&
      lastState.isFallback === value.isFallback &&
      lastState.status === value.status &&
      lastState.element === value.element
    )
      return;
    lastState = value;
    notify(supplied.onChange, value);
    changes.forEach((listener) => notify(listener, value));
  };
  const report = (
    error: ScreenfullError,
    preserveStatus = false,
  ): ScreenfullResult => {
    currentError = error;
    if (!preserveStatus)
      currentStatus =
        error.code === "NOT_SUPPORTED" || error.code === "NOT_IN_BROWSER"
          ? "unsupported"
          : "error";
    if (!destroyed) {
      notify(supplied.onError, error);
      errors.forEach((listener) => notify(listener, error));
      emitChange();
    }
    if (supplied.debug && typeof console !== "undefined")
      console.warn("[vue-screenfull]", error);
    return { ok: false, mode: "none", element: state().element, error };
  };
  const restoreFocus = () => {
    const focus = previousFocus;
    previousFocus = null;
    try {
      focus?.focus?.({ preventScroll: true });
    } catch {
      // Focus restoration is best-effort and cannot undo a successful exit.
    }
  };
  const exitFallback = async (): Promise<void> => {
    if (fallbackExit) return fallbackExit;
    if (!fallback || !fallbackElement || !doc) return;
    // A custom exit may synchronously dispose the controller.
    const handler = fallback;
    fallback = null;
    try {
      fallbackExit = Promise.resolve(
        handler.exit({
          element: fallbackElement,
          document: doc,
          options: activeFallbackOptions,
        }),
      );
      await fallbackExit;
      fallbackElement = null;
    } finally {
      if (fallbackElement) fallback = handler;
      fallbackExit = null;
    }
  };
  const onNativeChange = () => {
    if (fallbackElement) {
      if (!nativeElement() || fallbackExit) return;
      previousFocus = null;
      void exitFallback().then(onNativeChange, (cause) =>
        report(normalizeError(cause, "exit", doc)),
      );
      return;
    }
    const active = nativeElement();
    if (!pendingTarget || pendingTarget === active)
      currentStatus = active ? "fullscreen" : "idle";
    const value = state();
    if (value.isFullscreen !== lastFullscreen) {
      lastFullscreen = value.isFullscreen;
      if (value.isFullscreen) notify(supplied.onEnter, value);
      else {
        notify(supplied.onExit, value);
        if (!pending) restoreFocus();
      }
    }
    emitChange();
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && fallbackElement) void api.exit();
  };
  const onNavigation = () => {
    if (supplied.exitOnRouteChange && state().isFullscreen) void api.exit();
  };

  let cancelTransition: (() => void) | undefined;
  const waitForNativeTransition = (target: Element | null) => {
    const initial = nativeElement();
    let settled = false;
    let timeoutId: number | undefined;
    let resolveOutcome: (
      outcome: { ok: true } | { ok: false; cause: unknown },
    ) => void;
    const promise = new Promise<{ ok: true } | { ok: false; cause: unknown }>(
      (resolve) => {
        resolveOutcome = resolve;
      },
    );
    const cleanup = () => {
      cancelTransition = undefined;
      if (!doc || !raw) return;
      doc.removeEventListener(raw.fullscreenchange, onChange);
      doc.removeEventListener(raw.fullscreenerror, onError);
      if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId);
    };
    const settle = (outcome: { ok: true } | { ok: false; cause: unknown }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveOutcome(outcome);
    };
    const onChange = () => {
      if (target ? nativeElement() === target : nativeElement() !== initial)
        settle({ ok: true });
    };
    const onError = (event: Event) => {
      if (event.target === doc || event.target === (target ?? initial))
        settle({ ok: false, cause: event });
    };
    if (doc && raw) {
      cancelTransition = () =>
        settle({ ok: false, cause: new Error("Controller destroyed.") });
      doc.addEventListener(raw.fullscreenchange, onChange);
      doc.addEventListener(raw.fullscreenerror, onError);
      timeoutId = globalThis.setTimeout(
        () =>
          settle({
            ok: false,
            cause: new Error("Timed out waiting for a fullscreen event."),
          }),
        3000,
      );
    }
    return { promise, cleanup };
  };

  const runNativeTransition = async (
    invoke: () => PromiseLike<void> | void,
    target?: Element,
  ): Promise<void> => {
    // Only legacy void methods need events. Promise failures may also emit a later error.
    pendingTarget = target ? documentTarget(target) : null;
    const transition = waitForNativeTransition(pendingTarget);
    try {
      const returned = invoke();
      if (returned && typeof returned.then === "function") {
        transition.cleanup();
        await returned;
      } else {
        const outcome = await transition.promise;
        if (!outcome.ok) throw outcome.cause;
      }
    } finally {
      pendingTarget = null;
      transition.cleanup();
    }
  };
  const exitNativeTransition = async (): Promise<void> => {
    if (!doc || !raw || !nativeElement()) return;
    const method = (doc as unknown as Record<string, unknown>)[
      raw.exitFullscreen
    ];
    await runNativeTransition(() =>
      (method as () => PromiseLike<void> | void).call(doc),
    );
  };

  if (doc && raw) {
    doc.addEventListener(raw.fullscreenchange, onNativeChange);
  }
  if (doc) {
    doc.addEventListener("keydown", onKeydown);
    doc.defaultView?.addEventListener("popstate", onNavigation);
  }

  async function enterFallback(
    element: Element,
    requestOptions?: ScreenfullRequestOptions,
  ): Promise<ScreenfullResult> {
    const selected = requestOptions?.fallback ?? supplied.fallback;
    const options = { ...supplied, fallback: selected };
    fallback = createFallback(options);
    if (!doc || !fallback) {
      return report(
        makeError(
          "NOT_SUPPORTED",
          "The Fullscreen API is unavailable and no fallback is enabled.",
        ),
      );
    }
    if (nativeElement())
      return report(
        makeError("EXIT_FAILED", "Native fullscreen is still active."),
      );
    try {
      activeFallbackOptions = options;
      await fallback.enter({ element, document: doc, options });
      const interrupted = requestInterruption(element);
      if (interrupted || nativeElement()) {
        await fallback.exit({ element, document: doc, options });
        return report(
          interrupted ??
            makeError("FALLBACK_FAILED", "Native fullscreen became active."),
        );
      }
      fallbackElement = element;
      currentStatus = "fallback";
      const value = state();
      lastFullscreen = true;
      notify(supplied.onFallback, value);
      notify(supplied.onEnter, value);
      emitChange();
      return success("fallback", element);
    } catch (cause) {
      return report(normalizeError(cause, "fallback", doc));
    }
  }

  const api: ScreenfullController = {
    get isEnabled() {
      return state().isEnabled;
    },
    get isFullscreen() {
      return state().isFullscreen;
    },
    get isFallback() {
      return state().isFallback;
    },
    get element() {
      return state().element;
    },
    get status() {
      return currentStatus;
    },
    get error() {
      return currentError;
    },
    get raw(): Readonly<RawFullscreenApi> | null {
      return raw;
    },
    async request(element, requestOptions) {
      if (destroyed || !doc)
        return report(
          makeError(
            "NOT_IN_BROWSER",
            "Fullscreen is unavailable outside a browser document.",
          ),
        );
      if (pending || fallbackExit)
        return report(
          makeError(
            "REQUEST_IN_PROGRESS",
            "A fullscreen transition is already in progress.",
          ),
          true,
        );
      const target = element === undefined ? doc.documentElement : element;
      if (!target || (target as Node).nodeType !== 1)
        return report(
          makeError(
            "INVALID_TARGET",
            "The fullscreen target is not an Element.",
          ),
        );
      const invalid = requestInterruption(target);
      if (invalid) return report(invalid);
      if (state().isFullscreen) {
        if (state().element === target)
          return success(fallbackElement ? "fallback" : "native", target);
        if (fallbackElement) {
          const exited = await api.exit();
          if (!exited.ok) return exited;
        }
      }
      const initialElement = nativeElement();
      const focus =
        supplied.restoreFocus === false
          ? null
          : (doc.activeElement as HTMLElement | null);
      pending = true;
      currentStatus = "requesting";
      emitChange();
      try {
        const interrupted = requestInterruption(target);
        if (interrupted) return report(interrupted);
        if (!raw || !api.isEnabled)
          return await enterFallback(target, requestOptions);
        const method = (target as unknown as Record<string, unknown>)[
          raw.requestFullscreen
        ];
        const nativeOptions = { ...requestOptions };
        delete nativeOptions.fallback;
        await runNativeTransition(
          () =>
            (
              method as (
                options?: FullscreenOptions,
              ) => PromiseLike<void> | void
            ).call(target, nativeOptions),
          target,
        );
        if (!destroyed) onNativeChange();
        if (nativeElement()) previousFocus = focus;
        return success("native", nativeElement() || target);
      } catch (cause) {
        if (destroyed) {
          const error = normalizeError(cause, "request", doc);
          return { ok: false, mode: "none", element: null, error };
        }
        const normalized = normalizeError(cause, "request", doc);
        const selected = requestOptions?.fallback ?? supplied.fallback;
        if (selected && selected !== "none") {
          const interrupted = requestInterruption(target);
          if (interrupted) return report(interrupted);
          if (nativeElement()) {
            // Another controller may have entered fullscreen while this request was pending.
            if (nativeElement() !== initialElement) return report(normalized);
            try {
              await exitNativeTransition();
              onNativeChange();
              const interrupted = requestInterruption(target);
              if (interrupted) return report(interrupted);
            } catch (exitCause) {
              return report(normalizeError(exitCause, "exit", doc));
            }
          }
          return await enterFallback(target, requestOptions);
        }
        return report(normalized);
      } finally {
        if (!state().isFullscreen) previousFocus = null;
        else if (fallbackElement) previousFocus = focus;
        pending = false;
      }
    },
    async exit() {
      if (destroyed || !doc)
        return report(
          makeError(
            "NOT_IN_BROWSER",
            "Fullscreen is unavailable outside a browser document.",
          ),
        );
      if (pending || fallbackExit)
        return report(
          makeError(
            "REQUEST_IN_PROGRESS",
            "A fullscreen transition is already in progress.",
          ),
          true,
        );
      if (!state().isFullscreen) return success("native", null);
      pending = true;
      currentStatus = "exiting";
      emitChange();
      const exitMode = fallbackElement ? "fallback" : "native";
      try {
        if (fallbackElement) {
          await exitFallback();
        } else if (raw && nativeElement()) {
          await exitNativeTransition();
        }
        if (!destroyed) {
          onNativeChange();
          if (!nativeElement()) restoreFocus();
        }
        return success(exitMode, state().element);
      } catch (cause) {
        return report(normalizeError(cause, "exit", doc));
      } finally {
        pending = false;
      }
    },
    async toggle(element, requestOptions) {
      return state().isFullscreen
        ? api.exit()
        : api.request(element, requestOptions);
    },
    on(event, listener) {
      if (event === "change") changes.add(listener as ScreenfullChangeListener);
      else errors.add(listener as ScreenfullErrorListener);
    },
    off(event, listener) {
      if (event === "change")
        changes.delete(listener as ScreenfullChangeListener);
      else errors.delete(listener as ScreenfullErrorListener);
    },
    clearError() {
      currentError = null;
      if (currentStatus === "error")
        currentStatus = state().isFullscreen
          ? fallbackElement
            ? "fallback"
            : "fullscreen"
          : "idle";
      emitChange();
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelTransition?.();
      if (doc && raw) {
        doc.removeEventListener(raw.fullscreenchange, onNativeChange);
      }
      doc?.removeEventListener("keydown", onKeydown);
      doc?.defaultView?.removeEventListener("popstate", onNavigation);
      changes.clear();
      errors.clear();
      if (fallbackElement) {
        try {
          await exitFallback();
          restoreFocus();
        } catch (cause) {
          currentError = normalizeError(cause, "fallback", doc);
        }
      }
    },
  };
  return api;
}
