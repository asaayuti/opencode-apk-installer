"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createJpegExtractor, findAnnexBStart, isPng, findPngBytes } = require("../lib/capture");

function bytes(...values) {
  return Uint8Array.from(values);
}

function concat(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

test("findAnnexBStart finds 3- and 4-byte start codes", () => {
  assert.equal(findAnnexBStart(bytes(1, 2, 0, 0, 1, 9)), 2);
  assert.equal(findAnnexBStart(bytes(1, 2, 0, 0, 0, 1, 9)), 2);
  assert.equal(findAnnexBStart(bytes(1, 2, 3)), -1);
});

test("createJpegExtractor extracts JPEGs from mpjpeg across split chunks", () => {
  const jpeg1 = concat(bytes(0xff, 0xd8), bytes(0xff, 0xe0, 1, 2, 3), bytes(0xff, 0xd9));
  const jpeg2 = concat(bytes(0xff, 0xd8), bytes(0xff, 0xdb, 9, 8), bytes(0xff, 0xd9));
  const stream = concat(
    bytes(...Array.from("--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 9\r\n\r\n").map((c) => c.charCodeAt(0))),
    jpeg1,
    bytes(13, 10, 45, 45, 102, 102, 109, 112, 101, 103, 13, 10),
    jpeg2
  );
  const extractor = createJpegExtractor();
  const frames = [];
  // Feed one byte at a time to exercise split markers and headers.
  for (let i = 0; i < stream.length; i += 1) {
    const out = extractor.push(stream.slice(i, i + 1));
    for (const frame of out) frames.push(frame);
  }
  assert.equal(frames.length, 2);
  assert.deepEqual(Array.from(frames[0]), Array.from(jpeg1));
  assert.deepEqual(Array.from(frames[1]), Array.from(jpeg2));
});

test("createJpegExtractor ignores junk before the first SOI", () => {
  const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 7, 0xff, 0xd9);
  const extractor = createJpegExtractor();
  const frames = extractor.push(concat(bytes(1, 2, 3, 4), jpeg, bytes(5, 6)));
  assert.equal(frames.length, 1);
  assert.deepEqual(Array.from(frames[0]), Array.from(jpeg));
});

test("isPng recognises PNG signatures only", () => {
  assert.equal(isPng(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1)), true);
  assert.equal(isPng(bytes(0x89, 0x50, 0x4e, 0x47)), false);
  assert.equal(isPng(bytes(0xff, 0xd8, 0xff, 0xd9)), false);
});

test("findPngBytes skips adb exec-out warning text before the PNG", () => {
  const warning = Uint8Array.from(Buffer.from("/vendor/etc/hwdata/amdgpu.ids: No such file or directory\n"));
  const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 69, 78, 68);
  const combined = concat(warning, png);
  assert.equal(isPng(combined), false);
  const found = findPngBytes(combined);
  assert.ok(found);
  assert.equal(found.length, png.length);
  assert.deepEqual(Array.from(found), Array.from(png));
  assert.equal(findPngBytes(warning), null);
  assert.equal(findPngBytes(null), null);
});
