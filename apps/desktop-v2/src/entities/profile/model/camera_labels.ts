/** Maximum length accepted for one camera label in the fingerprint. */
const MAX_CAMERA_LABEL_LENGTH = 160;

/** Read the engine's ordered label array into the form, keeping gaps empty. */
export function cameraLabelsFromFingerprint(
  value: unknown,
  count: number,
): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, Math.max(0, count))
    .map((label) => (typeof label === "string" ? label : ""));
}

/**
 * Normalize form labels for `media_devices.video_input_labels`.
 *
 * Empty entries stay empty because ShardX 158 falls back to the real device
 * name for that index. Returning undefined when no label is set keeps the
 * field out of the fingerprint instead of writing an all-empty override.
 */
export function cameraLabelsForFingerprint(
  labels: readonly string[] | undefined,
  count: number,
): string[] | undefined {
  const normalized = Array.from(
    { length: Math.max(0, count) },
    (_, index) =>
      (labels?.[index] ?? "").trim().slice(0, MAX_CAMERA_LABEL_LENGTH),
  );
  return normalized.some((label) => label.length > 0)
    ? normalized
    : undefined;
}
