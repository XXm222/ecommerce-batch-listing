const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { DY_NET_HOOK, DY_NET_UNHOOK } = require('../dist-electron/electron/platforms/douyin-page-scripts.js');

function makePage() {
  const sandbox = {};
  sandbox.window = sandbox;
  const originalFetch = () => Promise.resolve({ clone: () => ({ text: () => Promise.resolve('') }) });
  sandbox.fetch = originalFetch;
  function XHR() {}
  XHR.prototype.open = function () {};
  XHR.prototype.send = function () {};
  sandbox.XMLHttpRequest = XHR;
  sandbox.setTimeout = setTimeout;
  return { sandbox, originalFetch, XHR };
}

test('钩子装上后能还原成原始 fetch 与 XHR，重复摘除不报错', () => {
  const { sandbox, originalFetch, XHR } = makePage();
  const hook = vm.runInNewContext(DY_NET_HOOK, sandbox);
  assert.equal(hook, 'hooked');
  assert.notEqual(sandbox.fetch, originalFetch, '装完 fetch 应被包装');
  assert.equal(typeof sandbox.__dyNetRestore, 'function');

  const restored = vm.runInNewContext(DY_NET_UNHOOK, sandbox);
  assert.equal(restored, 'restored');
  assert.equal(sandbox.fetch, originalFetch, '摘完必须是同一个函数引用');
  assert.equal(sandbox.__dyNetRestore, undefined);
  assert.equal(sandbox.__dyNetHooked, false);

  assert.equal(vm.runInNewContext(DY_NET_UNHOOK, sandbox), 'no-hook');
});

test('重复安装只包一层，摘一次就干净', () => {
  const { sandbox, originalFetch } = makePage();
  assert.equal(vm.runInNewContext(DY_NET_HOOK, sandbox), 'hooked');
  assert.equal(vm.runInNewContext(DY_NET_HOOK, sandbox), 'already-kept');
  const wrapped = sandbox.fetch;
  assert.notEqual(wrapped, originalFetch);
  vm.runInNewContext(DY_NET_UNHOOK, sandbox);
  assert.equal(sandbox.fetch, originalFetch);
});
