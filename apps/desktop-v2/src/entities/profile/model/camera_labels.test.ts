import assert from "node:assert/strict";
import test from "node:test";
import {
  cameraLabelsForFingerprint,
  cameraLabelsFromFingerprint,
} from "./camera_labels.ts";

test("reads every stored camera label by index", () => {
  assert.deepEqual(
    cameraLabelsFromFingerprint(
      ["Logitech C920", 42, "FaceTime HD Camera"],
      3,
    ),
    ["Logitech C920", "", "FaceTime HD Camera"],
  );
});

test("drops labels beyond the configured camera count", () => {
  assert.deepEqual(
    cameraLabelsFromFingerprint(["A", "B", "C"], 2),
    ["A", "B"],
  );
});

test("writes a sparse array so empty entries keep the real device name", () => {
  assert.deepEqual(
    cameraLabelsForFingerprint(["", "Logitech HD Pro Webcam C920"], 2),
    ["", "Logitech HD Pro Webcam C920"],
  );
});

test("writes a label at the OBS index without overwriting the first device", () => {
  assert.deepEqual(
    cameraLabelsForFingerprint(["", "", "Logitech HD Pro Webcam C920"], 3),
    ["", "", "Logitech HD Pro Webcam C920"],
  );
});

test("trims and caps labels at the engine limit", () => {
  const long = `  ${"x".repeat(200)}  `;
  const labels = cameraLabelsForFingerprint([long], 1);
  assert.equal(labels?.[0]?.length, 160);
});

test("omits the field when every entry is empty", () => {
  assert.equal(cameraLabelsForFingerprint(["", "   "], 2), undefined);
  assert.equal(cameraLabelsForFingerprint([], 2), undefined);
  assert.equal(cameraLabelsForFingerprint(["x"], 0), undefined);
});
