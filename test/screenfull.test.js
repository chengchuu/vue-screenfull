/** @jest-environment jsdom */
import { effectScope, h, ref, createApp, nextTick } from "vue";
import VueScreenfull, {
  Screenfull,
  createScreenfullController,
  detectFullscreenApi,
  resolveScreenfullTarget,
  useScreenfull,
  vScreenfull,
} from "../src/index";

let activeElement = null;
let requestImplementation;

function installNative(prefix = "standard") {
  const names =
    prefix === "old-webkit"
      ? [
          "webkitRequestFullScreen",
          "webkitCancelFullScreen",
          "webkitCurrentFullScreenElement",
          "webkitCancelFullScreen",
        ]
      : prefix === "webkit"
        ? [
            "webkitRequestFullscreen",
            "webkitExitFullscreen",
            "webkitFullscreenElement",
            "webkitFullscreenEnabled",
          ]
        : [
            "requestFullscreen",
            "exitFullscreen",
            "fullscreenElement",
            "fullscreenEnabled",
          ];
  requestImplementation = async function () {
    activeElement = this;
    document.dispatchEvent(
      new Event(
        prefix === "standard" ? "fullscreenchange" : "webkitfullscreenchange",
      ),
    );
  };
  Object.defineProperty(Element.prototype, names[0], {
    configurable: true,
    get: () => requestImplementation,
  });
  Object.defineProperty(document, names[1], {
    configurable: true,
    writable: true,
    value: async () => {
      activeElement = null;
      document.dispatchEvent(
        new Event(
          prefix === "standard" ? "fullscreenchange" : "webkitfullscreenchange",
        ),
      );
    },
  });
  Object.defineProperty(document, names[2], {
    configurable: true,
    get: () => activeElement,
  });
  if (names[3] !== names[1]) {
    Object.defineProperty(document, names[3], {
      configurable: true,
      value: true,
    });
  }
  return names;
}

afterEach(() => {
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("style");
  activeElement = null;
  for (const name of [
    "requestFullscreen",
    "webkitRequestFullscreen",
    "webkitRequestFullScreen",
    "exitFullscreen",
    "webkitExitFullscreen",
    "webkitCancelFullScreen",
    "fullscreenElement",
    "webkitFullscreenElement",
    "webkitCurrentFullScreenElement",
    "fullscreenEnabled",
    "webkitFullscreenEnabled",
  ]) {
    delete Element.prototype[name];
    delete document[name];
  }
  jest.restoreAllMocks();
});

test.each([
  ["standard", "requestFullscreen"],
  ["webkit", "webkitRequestFullscreen"],
  ["old-webkit", "webkitRequestFullScreen"],
])("detects the %s Fullscreen API", (prefix, requestName) => {
  installNative(prefix);
  expect(detectFullscreenApi(document).requestFullscreen).toBe(requestName);
});

test("requests, tracks native changes, toggles, and removes listeners", async () => {
  installNative();
  const target = document.body.appendChild(document.createElement("section"));
  const changes = jest.fn();
  const controller = createScreenfullController();
  controller.on("change", changes);
  await expect(controller.request(target)).resolves.toMatchObject({
    ok: true,
    mode: "native",
  });
  expect(controller.element).toBe(target);
  expect(controller.isFullscreen).toBe(true);
  await controller.toggle(target);
  expect(controller.isFullscreen).toBe(false);
  expect(changes).toHaveBeenCalled();
  const count = changes.mock.calls.length;
  await controller.destroy();
  document.dispatchEvent(new Event("fullscreenchange"));
  expect(changes).toHaveBeenCalledTimes(count);
});

test("waits for a fullscreen event when a legacy request returns void", async () => {
  installNative();
  let dispatchChange;
  requestImplementation = function () {
    activeElement = this;
    dispatchChange = () =>
      document.dispatchEvent(new Event("fullscreenchange"));
  };
  const target = document.body.appendChild(document.createElement("section"));
  const controller = createScreenfullController();
  let settled = false;
  const request = controller.request(target).then((result) => {
    settled = true;
    return result;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  dispatchChange();
  await expect(request).resolves.toMatchObject({ ok: true, mode: "native" });
  await controller.destroy();
});

test("emits when native fullscreen switches between similar elements", async () => {
  installNative();
  const first = document.body.appendChild(document.createElement("div"));
  const second = document.body.appendChild(document.createElement("div"));
  const changes = jest.fn();
  const controller = createScreenfullController();
  controller.on("change", changes);
  activeElement = first;
  document.dispatchEvent(new Event("fullscreenchange"));
  activeElement = second;
  document.dispatchEvent(new Event("fullscreenchange"));
  expect(changes).toHaveBeenCalledTimes(2);
  expect(changes.mock.calls[1][0].element).toBe(second);
  await controller.destroy();
});

test("a document without a root reports an invalid default target", async () => {
  const doc = document.implementation.createDocument(null, "");
  const controller = createScreenfullController({ document: doc });
  await expect(controller.request()).resolves.toMatchObject({
    error: { code: "INVALID_TARGET" },
  });
  await controller.destroy();
});

test("legacy requests ignore unrelated changes and release listeners on disposal", async () => {
  installNative();
  requestImplementation = () => undefined;
  const controller = createScreenfullController();
  const remove = jest.spyOn(document, "removeEventListener");
  const pending = controller.request(document.body);
  activeElement = document.documentElement;
  document.dispatchEvent(new Event("fullscreenchange"));
  const status = controller.status;
  await controller.destroy();
  expect(status).toBe("requesting");
  expect(remove).toHaveBeenCalledWith("fullscreenerror", expect.any(Function));
  await expect(pending).resolves.toMatchObject({ ok: false });
});

test("legacy requests accept a change retargeted to the shadow host", async () => {
  installNative("webkit");
  const host = document.body.appendChild(document.createElement("section"));
  const target = host
    .attachShadow({ mode: "open" })
    .appendChild(document.createElement("div"));
  requestImplementation = () => {
    activeElement = host;
    target.dispatchEvent(
      new Event("webkitfullscreenchange", { bubbles: true, composed: true }),
    );
  };
  const controller = createScreenfullController();
  jest.useFakeTimers();
  try {
    const pending = controller.request(target);
    jest.runOnlyPendingTimers();
    await expect(pending).resolves.toMatchObject({ ok: true, element: host });
  } finally {
    jest.useRealTimers();
    await controller.destroy();
  }
});

test("an independent native entry releases a CSS overlay and its scroll lock", async () => {
  installNative();
  window.scrollTo = jest.fn();
  const nativeRequest = requestImplementation;
  requestImplementation = async () => {
    throw new Error("denied");
  };
  const controller = createScreenfullController({ fallback: "css" });
  const target = document.body.appendChild(document.createElement("section"));
  await controller.request(target);
  requestImplementation = nativeRequest;
  const other = createScreenfullController();
  await other.request();
  await other.destroy();
  expect(controller.isFallback).toBe(false);
  expect(controller.status).toBe("fullscreen");
  expect(target.style.position).toBe("");
  expect(document.body.style.overflow).toBe("");
  await controller.destroy();
});

test("a delayed rejection cannot exit a different controller's native session", async () => {
  installNative();
  const onEnter = jest.fn();
  const nativeRequest = requestImplementation;
  let reject;
  requestImplementation = () =>
    new Promise((_, fail) => {
      reject = fail;
    });
  const controller = createScreenfullController({
    fallback: "css",
    lockScroll: false,
    onEnter,
  });
  const pending = controller.request(document.body);
  requestImplementation = nativeRequest;
  const other = createScreenfullController();
  await other.request();
  reject(new Error("denied"));
  const result = await pending;
  await controller.destroy();
  await other.destroy();
  expect(activeElement).toBe(document.documentElement);
  expect(onEnter).toHaveBeenCalledTimes(1);
  expect(result.error).toMatchObject({ code: "PERMISSION_DENIED" });
});

test("a rejected request does not steal focus on a later independent exit", async () => {
  installNative();
  const trigger = document.body.appendChild(document.createElement("button"));
  const other = document.body.appendChild(document.createElement("button"));
  trigger.focus();
  const controller = createScreenfullController();
  requestImplementation = async () => {
    throw new Error("denied");
  };
  await controller.request();
  other.focus();
  activeElement = document.body;
  document.dispatchEvent(new Event("fullscreenchange"));
  await document.exitFullscreen();
  await controller.destroy();
  expect(document.activeElement).toBe(other);
});

test("a localized denial is reported only once even with a later error event", async () => {
  installNative();
  const onError = jest.fn();
  const controller = createScreenfullController({ onError });
  requestImplementation = async () => {
    throw new DOMException("拒绝访问", "NotAllowedError");
  };
  const result = await controller.request();
  document.dispatchEvent(new Event("fullscreenerror"));
  await controller.destroy();
  expect(result.error.code).toBe("PERMISSION_DENIED");
  expect(onError).toHaveBeenCalledTimes(1);
});

test("switches native targets without exiting fullscreen first", async () => {
  installNative();
  const first = document.body.appendChild(document.createElement("div"));
  const second = document.body.appendChild(document.createElement("div"));
  const controller = createScreenfullController();
  await controller.request(first);
  const exit = jest.spyOn(document, "exitFullscreen");
  await expect(controller.request(second)).resolves.toMatchObject({
    ok: true,
    element: second,
  });
  expect(exit).not.toHaveBeenCalled();
  expect(controller.element).toBe(second);
  await controller.destroy();
});

test("a new controller reports an existing fullscreen session", async () => {
  installNative();
  activeElement = document.body;
  const controller = createScreenfullController();
  expect(controller.status).toBe("fullscreen");
  await controller.destroy();
});

test("disabling fallback preserves a denied switch and the active session", async () => {
  installNative();
  const controller = createScreenfullController({ fallback: "css" });
  await controller.request(document.body);
  requestImplementation = async () => {
    throw new DOMException("Permission denied", "NotAllowedError");
  };
  const result = await controller.request(document.documentElement, {
    fallback: "none",
  });
  await controller.destroy();
  expect(result.error.code).toBe("PERMISSION_DENIED");
  expect(activeElement).toBe(document.body);
});

test("a late native error does not replace a successful CSS fallback", async () => {
  installNative();
  requestImplementation = async () => {
    throw new DOMException("Permission denied", "NotAllowedError");
  };
  const onError = jest.fn();
  const controller = createScreenfullController({
    fallback: "css",
    onError,
    lockScroll: false,
  });
  await controller.request(document.body);
  document.body.dispatchEvent(new Event("fullscreenerror", { bubbles: true }));
  const status = controller.status;
  await controller.destroy();
  expect(status).toBe("fallback");
  expect(onError).not.toHaveBeenCalled();
});

test("delayed native exit events preserve the new fallback status", async () => {
  installNative();
  activeElement = document.body;
  document.exitFullscreen = async () => {
    activeElement = null;
  };
  requestImplementation = async () => {
    throw new Error("denied");
  };
  const events = [];
  const controller = createScreenfullController({
    fallback: "css",
    lockScroll: false,
    onExit: () => events.push("exit"),
    onEnter: () => events.push("enter"),
  });
  await controller.request();
  document.dispatchEvent(new Event("fullscreenchange"));
  const status = controller.status;
  await controller.destroy();
  expect(status).toBe("fallback");
  expect(events).toEqual(["exit", "enter"]);
});

test("a detached target cannot lock scrolling after a delayed denial", async () => {
  installNative();
  window.scrollTo = jest.fn();
  requestImplementation = async () => {
    throw new Error("denied");
  };
  const controller = createScreenfullController({ fallback: "css" });
  const target = document.body.appendChild(document.createElement("section"));
  const pending = controller.request(target);
  target.remove();
  const result = await pending;
  const overflow = document.body.style.overflow;
  await controller.destroy();
  expect(overflow).toBe("");
  expect(result.error).toMatchObject({ code: "TARGET_NOT_CONNECTED" });
});

test("an async fallback rolls back if its target unmounts during entry", async () => {
  const exit = jest.fn();
  const controller = createScreenfullController({
    fallback: { enter: async () => {}, exit },
  });
  const target = document.body.appendChild(document.createElement("div"));
  const pending = controller.request(target);
  target.remove();
  const result = await pending;
  const active = controller.isFallback;
  await controller.destroy();
  expect(active).toBe(false);
  expect(result.error).toMatchObject({ code: "TARGET_NOT_CONNECTED" });
  expect(exit).toHaveBeenCalledTimes(1);
});

test("destroying from a requesting callback prevents native entry", async () => {
  installNative();
  requestImplementation = jest.fn(requestImplementation);
  const controller = createScreenfullController({
    onChange: ({ status }) => {
      if (status === "requesting") void controller.destroy();
    },
  });
  const result = await controller.request();
  expect(requestImplementation).not.toHaveBeenCalled();
  expect(result.ok).toBe(false);
});

test("native enter and exit callbacks observe the completed statuses", async () => {
  installNative();
  const statuses = [];
  const controller = createScreenfullController({
    onEnter: ({ status }) => statuses.push(status),
    onExit: ({ status }) => statuses.push(status),
  });
  await controller.request();
  await controller.exit();
  await controller.destroy();
  expect(statuses).toEqual(["fullscreen", "idle"]);
});

test("disposal while switching fallback targets cannot report a successful entry", async () => {
  const controller = createScreenfullController({
    fallback: "css",
    lockScroll: false,
    onExit: () => void controller.destroy(),
  });
  await controller.request(document.body);
  const result = await controller.request(document.documentElement);
  expect(result.error).toMatchObject({ code: "REQUEST_FAILED" });
});

test("never overlays a native session left in the fullscreen stack", async () => {
  installNative();
  activeElement = document.body;
  document.exitFullscreen = async () => {
    activeElement = document.documentElement;
  };
  requestImplementation = async () => {
    throw new Error("denied");
  };
  const controller = createScreenfullController({
    fallback: "css",
    lockScroll: false,
  });
  const target = document.body.appendChild(document.createElement("div"));
  const result = await controller.request(target);
  await controller.destroy();
  expect(result.error).toMatchObject({ code: "EXIT_FAILED" });
  expect(activeElement).toBe(document.documentElement);
});

test("exits native fullscreen before falling back during a target switch", async () => {
  installNative();
  window.scrollTo = jest.fn();
  const first = document.body.appendChild(document.createElement("div"));
  const second = document.body.appendChild(document.createElement("div"));
  const controller = createScreenfullController({ fallback: "css" });
  await controller.request(first);
  const exit = jest.spyOn(document, "exitFullscreen");
  requestImplementation = async () => {
    throw new DOMException("Request denied", "NotAllowedError");
  };

  await expect(controller.request(second)).resolves.toMatchObject({
    ok: true,
    mode: "fallback",
    element: second,
  });
  expect(exit).toHaveBeenCalledTimes(1);
  expect(activeElement).toBeNull();
  expect(controller.element).toBe(second);
  expect(controller.isFallback).toBe(true);
  await controller.exit();
  expect(controller.isFullscreen).toBe(false);
  await controller.destroy();
});

test("rejects detached targets and normalizes denied requests", async () => {
  installNative();
  const controller = createScreenfullController();
  await expect(controller.request(null)).resolves.toMatchObject({
    error: { code: "INVALID_TARGET" },
  });
  await expect(
    controller.request(document.createElement("div")),
  ).resolves.toMatchObject({
    error: { code: "TARGET_NOT_CONNECTED" },
  });
  const target = document.body.appendChild(document.createElement("div"));
  requestImplementation = async () => {
    throw new DOMException("Permission denied", "NotAllowedError");
  };
  await expect(controller.request(target)).resolves.toMatchObject({
    error: { code: "PERMISSION_DENIED" },
  });
  await controller.destroy();
});

test("prevents overlapping native requests", async () => {
  installNative();
  let release;
  requestImplementation = () => new Promise((resolve) => (release = resolve));
  const target = document.body.appendChild(document.createElement("div"));
  const controller = createScreenfullController();
  const first = controller.request(target);
  await expect(controller.request(target)).resolves.toMatchObject({
    error: { code: "REQUEST_IN_PROGRESS" },
  });
  expect(controller.status).toBe("requesting");
  release();
  await first;
  await controller.destroy();
});

test("isolates throwing callbacks without leaving the controller pending", async () => {
  installNative();
  const consoleError = jest
    .spyOn(console, "error")
    .mockImplementation(() => {});
  const target = document.body.appendChild(document.createElement("div"));
  const laterListener = jest.fn();
  const controller = createScreenfullController({
    onChange: () => {
      throw new Error("consumer callback failed");
    },
  });
  controller.on("change", () => {
    throw new Error("consumer listener failed");
  });
  controller.on("change", laterListener);
  await expect(controller.request(target)).resolves.toMatchObject({ ok: true });
  expect(controller.status).toBe("fullscreen");
  expect(laterListener).toHaveBeenCalled();
  expect(consoleError).toHaveBeenCalled();
  await expect(controller.exit()).resolves.toMatchObject({ ok: true });
  await controller.destroy();
});

test("ignores a pending request transition after destroy", async () => {
  installNative();
  let release;
  requestImplementation = () => new Promise((resolve) => (release = resolve));
  const target = document.body.appendChild(document.createElement("div"));
  const controller = createScreenfullController();
  const changes = jest.fn();
  controller.on("change", changes);
  const pending = controller.request(target);
  expect(changes).toHaveBeenCalledTimes(1);
  await controller.destroy();
  release();
  await pending;
  expect(changes).toHaveBeenCalledTimes(1);
});

test("cleans a fallback that resolves after destroy without emitting", async () => {
  let release;
  const handler = {
    enter: jest.fn(() => new Promise((resolve) => (release = resolve))),
    exit: jest.fn(),
  };
  const target = document.body.appendChild(document.createElement("div"));
  const changes = jest.fn();
  const controller = createScreenfullController({ fallback: handler });
  controller.on("change", changes);
  const pending = controller.request(target);
  await controller.destroy();
  release();
  await expect(pending).resolves.toMatchObject({ ok: false, mode: "none" });
  expect(handler.exit).toHaveBeenCalledTimes(1);
  expect(changes).toHaveBeenCalledTimes(1);
});

test("activates CSS fallback and restores styles and body scroll", async () => {
  window.scrollTo = jest.fn();
  const target = document.body.appendChild(document.createElement("section"));
  target.style.position = "relative";
  document.body.style.overflow = "visible";
  const controller = createScreenfullController({ fallback: "css" });
  await expect(controller.request(target)).resolves.toMatchObject({
    ok: true,
    mode: "fallback",
  });
  expect(target.style.position).toBe("fixed");
  expect(target.classList.contains("vue-screenfull-fallback")).toBe(true);
  expect(document.body.style.overflow).toBe("hidden");
  await expect(controller.exit()).resolves.toMatchObject({
    ok: true,
    mode: "fallback",
    element: null,
  });
  expect(target.style.position).toBe("relative");
  expect(target.classList.contains("vue-screenfull-fallback")).toBe(false);
  expect(document.body.style.overflow).toBe("visible");
  await controller.destroy();
});

test("a custom fallback can dispose its controller from exit without a second exit", async () => {
  const exit = jest.fn(() => {
    void controller.destroy();
  });
  const controller = createScreenfullController({
    fallback: { enter: jest.fn(), exit },
  });
  await controller.request(document.body);
  await controller.exit();
  expect(exit).toHaveBeenCalledTimes(1);
});

test("a rejected custom exit can be retried", async () => {
  const exit = jest.fn().mockRejectedValueOnce(new Error("failed"));
  const controller = createScreenfullController({
    fallback: { enter: jest.fn(), exit },
  });
  await controller.request(document.body);
  await expect(controller.exit()).resolves.toMatchObject({ ok: false });
  expect(controller.isFallback).toBe(true);
  await expect(controller.exit()).resolves.toMatchObject({ ok: true });
  expect(controller.isFallback).toBe(false);
  await controller.destroy();
  expect(exit).toHaveBeenCalledTimes(2);
});

test("disposal during an async fallback exit cleans up once and stays silent", async () => {
  let finish;
  const exit = jest.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const onExit = jest.fn();
  const onChange = jest.fn();
  const controller = createScreenfullController({
    fallback: { enter: jest.fn(), exit },
    onExit,
    onChange,
  });
  await controller.request(document.body);
  const exiting = controller.exit();
  onChange.mockClear();
  const disposed = controller.destroy();
  finish();
  expect(exit).toHaveBeenCalledTimes(1);
  await Promise.all([exiting, disposed]);
  expect(onExit).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});

test("restores partial inline declarations without discarding live edits", async () => {
  const target = document.body.appendChild(document.createElement("div"));
  target.style.setProperty("margin-top", "13px", "important");
  target.style.backgroundColor = "red";
  const controller = createScreenfullController({
    fallback: "css",
    lockScroll: false,
  });
  await controller.request(target);
  target.style.color = "green";
  await controller.destroy();
  expect(target.style.marginTop).toBe("13px");
  expect(target.style.getPropertyPriority("margin-top")).toBe("important");
  expect(target.style.backgroundColor).toBe("red");
  expect(target.style.color).toBe("green");
});

test("keeps a target-local exit reachable and restores initiating focus", async () => {
  window.scrollTo = jest.fn();
  const trigger = document.body.appendChild(document.createElement("button"));
  const target = document.body.appendChild(document.createElement("section"));
  target.appendChild(document.createElement("video"));
  const exit = target.appendChild(document.createElement("button"));
  trigger.focus();
  const controller = createScreenfullController({
    fallback: "css",
    restoreFocus: true,
  });

  await expect(controller.request(target)).resolves.toMatchObject({
    ok: true,
    mode: "fallback",
    element: target,
  });
  exit.focus();
  expect(document.activeElement).toBe(exit);

  await controller.exit();
  expect(document.activeElement).toBe(trigger);
  expect(target.contains(exit)).toBe(true);
  await controller.destroy();
});

test.each([
  ["document root", () => document.documentElement],
  ["body", () => document.body],
])("keeps a %s CSS fallback scrollable", async (_label, getTarget) => {
  window.scrollTo = jest.fn();
  document.body.style.setProperty("overflow", "visible", "important");
  const target = getTarget();
  const controller = createScreenfullController({ fallback: "css" });

  await expect(controller.request(target)).resolves.toMatchObject({
    ok: true,
    mode: "fallback",
  });
  expect(target.style.getPropertyValue("overflow")).toBe("auto");
  expect(target.style.getPropertyPriority("overflow")).toBe("important");
  expect(document.body.style.getPropertyValue("overflow")).not.toBe("hidden");

  await controller.exit();
  expect(document.body.style.getPropertyValue("overflow")).toBe("visible");
  expect(document.body.style.getPropertyPriority("overflow")).toBe("important");
  expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  await controller.destroy();
});

test("rejects a second CSS fallback without leaking body scroll state", async () => {
  window.scrollTo = jest.fn();
  const first = document.body.appendChild(document.createElement("section"));
  const second = document.body.appendChild(document.createElement("section"));
  const controllerA = createScreenfullController({ fallback: "css" });
  const controllerB = createScreenfullController({ fallback: "css" });
  await expect(controllerA.request(first)).resolves.toMatchObject({
    ok: true,
    mode: "fallback",
  });
  await expect(controllerB.request(second)).resolves.toMatchObject({
    ok: false,
    error: { code: "FALLBACK_FAILED" },
  });
  expect(second.style.position).toBe("");
  await controllerA.exit();
  expect(document.body.style.overflow).toBe("");
  await controllerA.destroy();
  await controllerB.destroy();
});

test("preserves important styles and a pre-existing fallback class", async () => {
  window.scrollTo = jest.fn();
  const target = document.body.appendChild(document.createElement("section"));
  target.classList.add("existing-fallback");
  target.style.setProperty("position", "relative", "important");
  document.body.style.setProperty("overflow", "clip", "important");
  const controller = createScreenfullController({
    fallback: "css",
    fallbackClass: "existing-fallback",
  });
  await controller.request(target);
  expect(target.style.getPropertyValue("position")).toBe("fixed");
  await controller.exit();
  expect(target.style.getPropertyValue("position")).toBe("relative");
  expect(target.style.getPropertyPriority("position")).toBe("important");
  expect(target.classList.contains("existing-fallback")).toBe(true);
  expect(document.body.style.getPropertyValue("overflow")).toBe("clip");
  expect(document.body.style.getPropertyPriority("overflow")).toBe("important");
  await controller.destroy();
});

test("resolves elements, Vue refs, component refs, selectors, and defaults", () => {
  const target = document.body.appendChild(document.createElement("div"));
  target.id = "target";
  expect(resolveScreenfullTarget(undefined, document)).toBe(
    document.documentElement,
  );
  expect(resolveScreenfullTarget(null, document)).toBeNull();
  expect(resolveScreenfullTarget(ref(null), document)).toBeNull();
  expect(resolveScreenfullTarget("#target", document)).toBe(target);
  expect(resolveScreenfullTarget("[", document)).toBeNull();
  expect(resolveScreenfullTarget(ref(target), document)).toBe(target);
  expect(resolveScreenfullTarget(ref({ $el: target }), document)).toBe(target);
  expect(resolveScreenfullTarget({ nodeType: 1 }, document)).toBeNull();
});

test("composable instances synchronize through document events and clean up with scopes", async () => {
  installNative();
  const target = document.body.appendChild(document.createElement("div"));
  const scopeA = effectScope();
  const scopeB = effectScope();
  const a = scopeA.run(() => useScreenfull());
  const b = scopeB.run(() => useScreenfull());
  await a.request(ref(target));
  expect(a.isFullscreen.value).toBe(true);
  expect(b.isFullscreen.value).toBe(true);
  scopeA.stop();
  await b.exit();
  expect(b.isFullscreen.value).toBe(false);
  scopeB.stop();
});

test("returns a structured invalid-selector error from the composable", async () => {
  const scope = effectScope();
  const screenfull = scope.run(() => useScreenfull({ fallback: "css" }));
  await expect(screenfull.request("[")).resolves.toMatchObject({
    error: { code: "INVALID_TARGET" },
  });
  screenfull.clearError();
  expect(screenfull.error.value).toBeNull();
  expect(screenfull.status.value).toBe("idle");
  scope.stop();
});

test("invalid selectors keep the last error across later actions until cleared", async () => {
  installNative();
  const scope = effectScope();
  const screenfull = scope.run(() => useScreenfull());
  await screenfull.request("#missing");
  await screenfull.request(document.body);
  const error = screenfull.error.value;
  scope.stop();
  expect(error).toMatchObject({ code: "INVALID_TARGET" });
});

test("keeps invalid-target results structured when onError throws", async () => {
  const consoleError = jest
    .spyOn(console, "error")
    .mockImplementation(() => {});
  const scope = effectScope();
  const screenfull = scope.run(() =>
    useScreenfull({
      onError: () => {
        throw new Error("consumer callback failed");
      },
    }),
  );
  await expect(screenfull.request("#missing")).resolves.toMatchObject({
    ok: false,
    error: { code: "INVALID_TARGET" },
  });
  expect(consoleError).toHaveBeenCalled();
  scope.stop();
});

test("returns INVALID_TARGET for explicit null instead of fullscreening the page", async () => {
  installNative();
  const request = jest.fn(requestImplementation);
  requestImplementation = request;
  const scope = effectScope();
  const screenfull = scope.run(() => useScreenfull());
  await expect(screenfull.request(null)).resolves.toMatchObject({
    ok: false,
    error: { code: "INVALID_TARGET" },
  });
  expect(request).not.toHaveBeenCalled();
  scope.stop();
});

test("plugin registers the component and directive", () => {
  const component = jest.fn();
  const directive = jest.fn();
  VueScreenfull.install(
    { component, directive },
    { componentName: "Fs", directiveName: "fs" },
  );
  expect(component).toHaveBeenCalledWith("Fs", Screenfull);
  expect(directive).toHaveBeenCalledWith("fs", vScreenfull);
});

test("renderless component exposes slot actions and directive cleans its click listener", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  let slot;
  const app = createApp(() =>
    h(
      Screenfull,
      { fallback: "css" },
      {
        default: (value) => {
          slot = value;
          return h("span", "slot");
        },
      },
    ),
  );
  app.mount(root);
  expect(typeof slot.toggle).toBe("function");
  app.unmount();

  const button = document.body.appendChild(document.createElement("button"));
  const remove = jest.spyOn(button, "removeEventListener");
  vScreenfull.mounted(button, {
    value: { action: "exit" },
    arg: undefined,
    modifiers: {},
    instance: null,
    oldValue: undefined,
    dir: vScreenfull,
  });
  button.click();
  vScreenfull.unmounted(button);
  expect(remove).toHaveBeenCalledWith("click", expect.any(Function));
});

test("renderless component honors an explicit slot action target", async () => {
  window.scrollTo = jest.fn();
  const root = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("section"));
  let slot;
  const app = createApp(() =>
    h(
      Screenfull,
      { fallback: "css" },
      {
        default: (value) => {
          slot = value;
          return h("span", "slot");
        },
      },
    ),
  );
  app.mount(root);
  await slot.request(target);
  expect(target.style.position).toBe("fixed");
  expect(document.documentElement.style.position).toBe("");
  await slot.exit();
  app.unmount();
});

test("directive does not fullscreen the page when its target cannot be resolved", async () => {
  installNative();
  const request = jest.fn(requestImplementation);
  requestImplementation = request;
  const button = document.body.appendChild(document.createElement("button"));
  const binding = {
    value: "#missing-target",
    arg: "request",
    modifiers: {},
    instance: null,
    oldValue: undefined,
    dir: vScreenfull,
  };
  vScreenfull.mounted(button, binding);
  button.click();
  await Promise.resolve();
  expect(request).not.toHaveBeenCalled();
  expect(activeElement).toBeNull();
  vScreenfull.unmounted(button);
});

test("directive requests fullscreen in its own document", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const doc = frame.contentDocument;
  const button = doc.body.appendChild(doc.createElement("button"));
  vScreenfull.mounted(button, {
    value: { target: "body", options: { fallback: "css" } },
  });
  button.click();
  await Promise.resolve();
  const position = doc.body.style.position;
  frame.contentWindow.scrollTo = jest.fn();
  vScreenfull.unmounted(button);
  expect(position).toBe("fixed");
});

test("renderless component uses updated options for entry and navigation", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("section"));
  const enabled = ref(false);
  let slot;
  const app = createApp(() =>
    h(
      Screenfull,
      {
        target,
        fallback: enabled.value ? "css" : "none",
        lockScroll: !enabled.value,
        fallbackClass: enabled.value ? "overlay" : "initial",
        exitOnRouteChange: enabled.value,
      },
      {
        default: (value) => {
          slot = value;
          return h("span");
        },
      },
    ),
  );
  app.mount(root);
  try {
    enabled.value = true;
    await nextTick();
    await slot.request();
    expect(target.classList.contains("overlay")).toBe(true);
    expect(document.body.style.overflow).toBe("");
    window.dispatchEvent(new Event("popstate"));
    await Promise.resolve();
    await nextTick();
    expect(slot.isFullscreen.value).toBe(false);
    expect(target.classList.contains("overlay")).toBe(false);
  } finally {
    app.unmount();
  }
});
