"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  surfacePointToDevice,
  isSwipeDistance,
  scrollEventToSwipe,
  keyCodeFor,
  planInputText,
  escapeInputSegment,
  INPUT_TEXT_CHUNK,
} = require("../src/input");

test("surfacePointToDevice maps normalized coordinates and clamps edges", () => {
  assert.deepEqual(surfacePointToDevice({ nx: 0.25, ny: 0.5, inside: true }, 1080, 2400), {
    x: 270,
    y: 1200,
    nx: 0.25,
    ny: 0.5,
  });
  const right = surfacePointToDevice({ nx: 1, ny: 1, inside: true }, 1080, 2400);
  assert.equal(right.x, 1079);
  assert.equal(right.y, 2399);
  const left = surfacePointToDevice({ nx: -1, ny: -1, inside: true }, 1080, 2400);
  assert.equal(left.x, 0);
  assert.equal(left.y, 0);
  assert.equal(surfacePointToDevice({ nx: 0.5, ny: 0.5, inside: false }, 1080, 2400), null);
  assert.equal(surfacePointToDevice({ nx: 0.5, ny: 0.5 }, 0, 2400), null);
  assert.equal(surfacePointToDevice(null, 1080, 2400), null);
});

test("isSwipeDistance uses the normalized threshold", () => {
  assert.equal(isSwipeDistance(0.5, 0.5, 0.5, 0.51), false);
  assert.equal(isSwipeDistance(0.5, 0.5, 0.5, 0.7), true);
  assert.equal(isSwipeDistance(0.5, 0.5, 0.6, 0.6), true);
  assert.equal(isSwipeDistance(NaN, 0.5, 0.6, 0.6), false);
});

test("scrollEventToSwipe turns wheel deltas into centered swipes", () => {
  const down = scrollEventToSwipe({ dy: 40, dx: 0, inside: true }, 1000, 2000);
  assert.ok(down);
  assert.equal(down.x1, 500);
  assert.equal(down.y1 > down.y2, true);
  const up = scrollEventToSwipe({ dy: -40, dx: 0, inside: true }, 1000, 2000);
  assert.ok(up);
  assert.equal(up.y1 < up.y2, true);
  const right = scrollEventToSwipe({ dx: 30, dy: 1, inside: true }, 1000, 2000);
  assert.ok(right);
  assert.equal(right.x1 > right.x2, true);
  assert.equal(scrollEventToSwipe({ dx: 0, dy: 0 }, 1000, 2000), null);
  assert.equal(scrollEventToSwipe({ dy: 10, inside: false }, 1000, 2000), null);
});

test("planInputText escapes shell text, spaces and control keys", () => {
  assert.deepEqual(planInputText("hello world"), [{ kind: "text", value: "hello%sworld" }]);
  assert.deepEqual(planInputText("a\nb\tc"), [
    { kind: "text", value: "a" },
    { kind: "key", keycode: "KEYCODE_ENTER" },
    { kind: "text", value: "b" },
    { kind: "key", keycode: "KEYCODE_TAB" },
    { kind: "text", value: "c" },
  ]);
  assert.equal(escapeInputSegment("a'b;c$"), "a\\'b\\;c\\$");
  const percent = planInputText("a%sb");
  assert.equal(percent.length >= 2, true);
  for (const step of percent) {
    if (step.kind === "text") assert.equal(step.value.includes("%s"), false);
  }
  const long = planInputText("x".repeat(INPUT_TEXT_CHUNK * 2 + 5));
  assert.equal(long.length, 3);
  assert.equal(long[0].value.length, INPUT_TEXT_CHUNK);
  assert.deepEqual(planInputText("bar\r\nbaz"), [
    { kind: "text", value: "bar" },
    { kind: "key", keycode: "KEYCODE_ENTER" },
    { kind: "text", value: "baz" },
  ]);
});

test("keyCodeFor only allows known navigation keys", () => {
  assert.equal(keyCodeFor("back"), "4");
  assert.equal(keyCodeFor("HOME"), "3");
  assert.equal(keyCodeFor("recents"), "187");
  assert.equal(keyCodeFor("enter"), "66");
  assert.equal(keyCodeFor("rm -rf"), "");
  assert.equal(keyCodeFor(""), "");
});
