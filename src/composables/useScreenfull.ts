import {
  getCurrentScope,
  onScopeDispose,
  readonly,
  ref,
  shallowReadonly,
  shallowRef,
} from "vue";
import { createScreenfullController } from "../core/controller";
import { resolveScreenfullTarget } from "../core/target";
import type {
  ScreenfullChangeListener,
  ScreenfullError,
  ScreenfullErrorListener,
  ScreenfullOptions,
  ScreenfullRequestOptions,
  ScreenfullStatus,
  ScreenfullTarget,
  UseScreenfullReturn,
} from "../typing";

export function useScreenfull(
  options: ScreenfullOptions = {},
): UseScreenfullReturn {
  const controller = createScreenfullController(options);
  const isEnabled = ref(controller.isEnabled);
  const isFullscreen = ref(controller.isFullscreen);
  const isFallback = ref(controller.isFallback);
  const fullscreenElement = shallowRef<Element | null>(controller.element);
  const targetElement = shallowRef<Element | null>(null);
  const status = ref<ScreenfullStatus>(controller.status);
  const error = shallowRef<ScreenfullError | null>(controller.error);
  const doc =
    options.document ??
    (typeof document === "undefined" ? undefined : document);

  const sync: ScreenfullChangeListener = (state) => {
    isEnabled.value = state.isEnabled;
    isFullscreen.value = state.isFullscreen;
    isFallback.value = state.isFallback;
    fullscreenElement.value = state.element;
    status.value = state.status;
    error.value = controller.error;
  };
  const syncError: ScreenfullErrorListener = (value) => {
    error.value = value;
    status.value = controller.status;
  };
  controller.on("change", sync);
  controller.on("error", syncError);

  const resolve = (target?: ScreenfullTarget) => {
    const value = resolveScreenfullTarget(target, doc);
    targetElement.value = value;
    return value;
  };
  const request = (
    target?: ScreenfullTarget,
    requestOptions?: ScreenfullRequestOptions,
  ) => controller.request(resolve(target), requestOptions);
  const toggle = (
    target?: ScreenfullTarget,
    requestOptions?: ScreenfullRequestOptions,
  ) =>
    controller.isFullscreen
      ? controller.exit()
      : request(target, requestOptions);
  const clearError = () => {
    controller.clearError();
    error.value = null;
  };

  if (getCurrentScope()) {
    onScopeDispose(() => {
      controller.off("change", sync);
      controller.off("error", syncError);
      void controller.destroy();
    });
  }

  return {
    isEnabled: readonly(isEnabled),
    isFullscreen: readonly(isFullscreen),
    isFallback: readonly(isFallback),
    fullscreenElement: shallowReadonly(fullscreenElement),
    targetElement: shallowReadonly(targetElement),
    status: readonly(status),
    error: readonly(error),
    request,
    exit: () => controller.exit(),
    toggle,
    clearError,
  };
}

export function useScreenfullTarget(
  target: ScreenfullTarget,
  options: ScreenfullOptions = {},
): UseScreenfullReturn {
  const screenfull = useScreenfull(options);
  return {
    ...screenfull,
    request: (_target, requestOptions) =>
      screenfull.request(target, requestOptions),
    toggle: (_target, requestOptions) =>
      screenfull.toggle(target, requestOptions),
  };
}
