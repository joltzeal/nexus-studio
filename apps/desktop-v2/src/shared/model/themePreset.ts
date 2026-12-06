import { create } from "zustand";

export const THEME_PRESET_STORAGE_KEY = "shardx.themePreset";

/** Built-in multi-theme presets, each shipping calibrated light and dark pairs in tokens.css. */
export const THEME_PRESETS = ["default", "graphite", "ocean", "forest", "sand"] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];

export function isThemePreset(value: unknown): value is ThemePreset {
  return typeof value === "string" && (THEME_PRESETS as readonly string[]).includes(value);
}

export function parseThemePreset(value: unknown): ThemePreset {
  return isThemePreset(value) ? value : "default";
}

function readStored(): ThemePreset {
  try {
    return parseThemePreset(localStorage.getItem(THEME_PRESET_STORAGE_KEY));
  } catch {
    return "default";
  }
}

let firstRaf = 0;
let secondRaf = 0;

function cancelSnap() {
  if (typeof cancelAnimationFrame !== "function") return;
  if (firstRaf) cancelAnimationFrame(firstRaf);
  if (secondRaf) cancelAnimationFrame(secondRaf);
  firstRaf = 0;
  secondRaf = 0;
}

/**
 * Writes `data-theme-preset` onto `<html>`, snapping transitions across two
 * animation frames when changing live so no frame blends two palettes (PERF-07).
 */
function apply(preset: ThemePreset, snap = true) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const current = parseThemePreset(root.getAttribute("data-theme-preset"));
  const changed = current !== preset;
  if (snap && changed) {
    cancelSnap();
    root.setAttribute("data-theme-switching", "");
  }
  if (preset === "default") root.removeAttribute("data-theme-preset");
  else root.setAttribute("data-theme-preset", preset);
  if (snap && changed) {
    if (typeof requestAnimationFrame === "function") {
      firstRaf = requestAnimationFrame(() => {
        firstRaf = 0;
        secondRaf = requestAnimationFrame(() => {
          secondRaf = 0;
          root.removeAttribute("data-theme-switching");
        });
      });
    } else {
      root.removeAttribute("data-theme-switching");
    }
  }
}

/** What is stored (or applied since a private window could not store it), whatever is shown. */
let saved: ThemePreset = readStored();
export const savedThemePreset = (): ThemePreset => saved;

/// The user's theme style preset, orthogonal to light/dark/system polarity.
/// Applied as `html[data-theme-preset="<id>"]` (omitted for `"default"`).
/// Kept in this window's storage, like Reduce motion and Interface size.
export const useThemePreset = create<{
  preset: ThemePreset;
  setPreset: (preset: ThemePreset) => void;
  previewPreset: (preset: ThemePreset) => void;
  syncFromStorage: () => void;
}>((set) => ({
  preset: saved,
  setPreset: (preset) => {
    const normalized = parseThemePreset(preset);
    try {
      if (normalized === "default") localStorage.removeItem(THEME_PRESET_STORAGE_KEY);
      else localStorage.setItem(THEME_PRESET_STORAGE_KEY, normalized);
    } catch {
      /* private mode: applies until reload */
    }
    saved = normalized;
    apply(normalized, true);
    set({ preset: normalized });
  },
  previewPreset: (preset) => {
    const normalized = parseThemePreset(preset);
    apply(normalized, true);
    set({ preset: normalized });
  },
  syncFromStorage: () => {
    const next = readStored();
    saved = next;
    apply(next, true);
    set({ preset: next });
  },
}));

let storageSubscribed = false;

/** Applies the stored preset and listens for cross-window updates; run once at startup. */
export function applyStoredThemePreset(): () => void {
  const initial = readStored();
  saved = initial;
  apply(initial, false);
  if (useThemePreset.getState().preset !== initial) {
    useThemePreset.setState({ preset: initial });
  }
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_PRESET_STORAGE_KEY && event.key !== null) return;
    useThemePreset.getState().syncFromStorage();
  };
  if (!storageSubscribed) {
    storageSubscribed = true;
    window.addEventListener("storage", onStorage);
    return () => {
      storageSubscribed = false;
      window.removeEventListener("storage", onStorage);
      cancelSnap();
    };
  }
  return () => {};
}
