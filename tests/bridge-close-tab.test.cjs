const test = require('node:test');
const assert = require('node:assert/strict');

const { BrowserBridge } = require('../dist-electron/electron/browser-bridge.js');

test('closeTab 在桥接不可用时也不会抛（收尾不能把结论带崩）', async () => {
  const bridge = new BrowserBridge('https://example.com');
  await assert.doesNotReject(bridge.closeTab());
});

test('closeTab 是幂等的：连续调两次都安静返回', async () => {
  const bridge = new BrowserBridge('https://example.com');
  await bridge.closeTab();
  await assert.doesNotReject(bridge.closeTab());
});
