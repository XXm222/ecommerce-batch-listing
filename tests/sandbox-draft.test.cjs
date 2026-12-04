const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const { solidPng } = require('../dist-electron/electron/sandbox-draft.js');

test('生成的占位图是合法 PNG（签名 + IHDR 尺寸）', () => {
  const buf = solidPng(800, [31, 42, 55]);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(buf.subarray(12, 16).toString('latin1'), 'IHDR');
  assert.equal(buf.readUInt32BE(16), 800);
  assert.equal(buf.readUInt32BE(20), 800);
  assert.equal(buf[24], 8); // bit depth
  assert.equal(buf[25], 2); // truecolor
});

test('IDAT 能被解压，长度等于 height*(1+width*3)', () => {
  const buf = solidPng(64, [1, 2, 3]);
  const idat = buf.indexOf(Buffer.from('IDAT', 'latin1'));
  assert.ok(idat > 0);
  const len = buf.readUInt32BE(idat - 4);
  const raw = zlib.inflateSync(buf.subarray(idat + 4, idat + 4 + len));
  assert.equal(raw.length, 64 * (1 + 64 * 3));
});

test('颜色不同则字节不同（不是写死一张图）', () => {
  const a = solidPng(32, [0, 0, 0]);
  const b = solidPng(32, [255, 255, 255]);
  assert.notEqual(a.toString('base64'), b.toString('base64'));
});
