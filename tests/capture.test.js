"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isPng, findPngBytes, parsePngSize } = require("../lib/capture");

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

function pngWithSize(width, height) {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  out.set([0, 0, 0, 13], 8);
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  out[16] = (width >>> 24) & 255;
  out[17] = (width >>> 16) & 255;
  out[18] = (width >>> 8) & 255;
  out[19] = width & 255;
  out[20] = (height >>> 24) & 255;
  out[21] = (height >>> 16) & 255;
  out[22] = (height >>> 8) & 255;
  out[23] = height & 255;
  return out;
}

test("isPng recognises PNG signatures only", () => {
  assert.equal(isPng(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1)), true);
  assert.equal(isPng(bytes(0x89, 0x50, 0x4e, 0x47)), false);
  assert.equal(isPng(bytes(0xff, 0xd8, 0xff, 0xd9)), false);
});

test("findPngBytes skips adb exec-out warning text before the PNG", () => {
  const warning = Uint8Array.from(Buffer.from("/vendor/etc/hwdata/amdgpu.ids: No such file or directory\n"));
  const png = pngWithSize(1080, 2400);
  const combined = concat(warning, png);
  assert.equal(isPng(combined), false);
  const found = findPngBytes(combined);
  assert.ok(found);
  assert.equal(found.length, png.length);
  assert.deepEqual(Array.from(found.slice(0, 8)), Array.from(png.slice(0, 8)));
  assert.equal(findPngBytes(warning), null);
  assert.equal(findPngBytes(null), null);
});

test("parsePngSize reads IHDR width and height", () => {
  assert.deepEqual(parsePngSize(pngWithSize(1080, 2400)), { width: 1080, height: 2400 });
  assert.deepEqual(parsePngSize(pngWithSize(2400, 1080)), { width: 2400, height: 1080 });
  assert.equal(parsePngSize(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), null);
  assert.equal(parsePngSize(null), null);
  const wrongChunk = pngWithSize(100, 100);
  wrongChunk[12] = 0;
  assert.equal(parsePngSize(wrongChunk), null);
});
