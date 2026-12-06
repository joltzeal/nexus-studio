import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  THEME_PRESETS,
  THEME_PRESET_STORAGE_KEY,
  applyStoredThemePreset,
  isThemePreset,
  parseThemePreset,
  savedThemePreset,
  useThemePreset,
} from "./themePreset.ts";

class FakeStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

function installFakeDom() {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Set<(event: StorageEvent) => void>>();
  const rafQueue: (() => void)[] = [];
  const storage = new FakeStorage();
  const prev = {
    localStorage: globalThis.localStorage,
    document: globalThis.document,
    window: globalThis.window,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "document", {
    value: {
      documentElement: {
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => attrs.set(name, value),
        removeAttribute: (name: string) => attrs.delete(name),
        hasAttribute: (name: string) => attrs.has(name),
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: {
      addEventListener: (type: string, fn: (event: StorageEvent) => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: (event: StorageEvent) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchStorage: (key: string | null, newValue: string | null) => {
        for (const fn of listeners.get("storage") ?? []) {
          fn({ key, newValue } as StorageEvent);
        }
      },
    },
    configurable: true,
  });
  let rafId = 1;
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    value: (cb: () => void) => {
      rafQueue.push(cb);
      return rafId++;
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    value: () => {},
    configurable: true,
  });
  return {
    attrs,
    storage,
    flushRaf: () => {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const cb of batch) cb();
    },
    dispatchStorage: (key: string | null, newValue: string | null) => {
      (globalThis.window as unknown as { dispatchStorage: (k: string | null, v: string | null) => void }).dispatchStorage(key, newValue);
    },
    restore: () => {
      Object.defineProperty(globalThis, "localStorage", { value: prev.localStorage, configurable: true });
      Object.defineProperty(globalThis, "document", { value: prev.document, configurable: true });
      Object.defineProperty(globalThis, "window", { value: prev.window, configurable: true });
      Object.defineProperty(globalThis, "requestAnimationFrame", { value: prev.requestAnimationFrame, configurable: true });
      Object.defineProperty(globalThis, "cancelAnimationFrame", { value: prev.cancelAnimationFrame, configurable: true });
    },
  };
}

describe("themePreset", () => {
  let env: ReturnType<typeof installFakeDom>;
  let dispose: () => void = () => {};

  beforeEach(() => {
    env = installFakeDom();
    dispose = applyStoredThemePreset();
  });

  afterEach(() => {
    dispose();
    env.restore();
  });

  it("validates canonical preset ids and falls back to default", () => {
    for (const id of THEME_PRESETS) {
      assert.equal(isThemePreset(id), true);
      assert.equal(parseThemePreset(id), id);
    }
    assert.equal(isThemePreset("neon"), false);
    assert.equal(parseThemePreset("neon"), "default");
    assert.equal(parseThemePreset(null), "default");
  });

  it("persists non-default presets, clears storage on default, and snaps transitions for two frames", () => {
    useThemePreset.getState().setPreset("ocean");
    assert.equal(useThemePreset.getState().preset, "ocean");
    assert.equal(savedThemePreset(), "ocean");
    assert.equal(env.storage.getItem(THEME_PRESET_STORAGE_KEY), "ocean");
    assert.equal(env.attrs.get("data-theme-preset"), "ocean");
    assert.equal(env.attrs.has("data-theme-switching"), true);

    env.flushRaf();
    assert.equal(env.attrs.has("data-theme-switching"), true);
    env.flushRaf();
    assert.equal(env.attrs.has("data-theme-switching"), false);

    useThemePreset.getState().setPreset("default");
    assert.equal(savedThemePreset(), "default");
    assert.equal(env.storage.getItem(THEME_PRESET_STORAGE_KEY), null);
    assert.equal(env.attrs.has("data-theme-preset"), false);
  });

  it("previews without writing to storage and keeps saved preset intact", () => {
    useThemePreset.getState().setPreset("forest");
    useThemePreset.getState().previewPreset("sand");
    assert.equal(useThemePreset.getState().preset, "sand");
    assert.equal(env.attrs.get("data-theme-preset"), "sand");
    assert.equal(savedThemePreset(), "forest");
    assert.equal(env.storage.getItem(THEME_PRESET_STORAGE_KEY), "forest");
  });

  it("syncs preset across windows via storage events", () => {
    env.storage.setItem(THEME_PRESET_STORAGE_KEY, "graphite");
    env.dispatchStorage(THEME_PRESET_STORAGE_KEY, "graphite");
    assert.equal(useThemePreset.getState().preset, "graphite");
    assert.equal(savedThemePreset(), "graphite");
    assert.equal(env.attrs.get("data-theme-preset"), "graphite");

    env.storage.removeItem(THEME_PRESET_STORAGE_KEY);
    env.dispatchStorage(THEME_PRESET_STORAGE_KEY, null);
    assert.equal(useThemePreset.getState().preset, "default");
    assert.equal(env.attrs.has("data-theme-preset"), false);
  });
});
