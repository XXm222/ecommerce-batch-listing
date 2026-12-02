const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  DY_ASYNC_CHECK_ARM,
  DY_ASYNC_CHECK_READ,
} = require('../dist-electron/electron/platforms/douyin-page-scripts.js');

/** 造一个够用的页面沙箱：fetch 由用例控制返回什么 asyncCheck 结果 */
function page(body, reply) {
  const sandbox = {
    JSON,
    Date,
    console,
    document: { body: { innerText: body } },
    XMLHttpRequest: function XMLHttpRequest() {},
    __reply: reply,
  };
  sandbox.window = sandbox;
  sandbox.fetch = async function (url) {
    const text = String(sandbox.__reply || '{}');
    return { clone: () => ({ text: async () => text }) };
  };
  return sandbox;
}

async function arm(sandbox, url = '/product/tproduct/asyncCheck') {
  vm.runInNewContext(DY_ASYNC_CHECK_ARM, sandbox);
  await sandbox.fetch(url);
  // 钩子里的 .then 链要跑完
  for (let i = 0; i < 3; i++) await Promise.resolve();
  return vm.runInNewContext(DY_ASYNC_CHECK_READ, sandbox);
}

test('asyncCheck 返回 code 0 时只记录页面诊断，并读到面板「必填项已完成」', async () => {
  const sandbox = page('温馨提示：必填项已完成，可提交发布商品', '{"code":0,"msg":"","data":{}}');
  const read = await arm(sandbox);
  assert.equal(read.seen, 1);
  assert.equal(read.code, 0);
  assert.match(read.panel, /必填项已完成/);
});

test('asyncCheck 返回非 0 时把站点原文带出来，不留空错误', async () => {
  const sandbox = page('请完善必填项', '{"code":40001,"msg":"商品标题不能为空"}');
  const read = await arm(sandbox);
  assert.equal(read.seen, 1);
  assert.equal(read.code, 40001);
  assert.equal(read.msg, '商品标题不能为空');
});

test('不是 asyncCheck 的请求不会被误记', async () => {
  const sandbox = page('', '{"code":0}');
  const read = await arm(sandbox, '/product/tproduct/previewDetail?product_id=1');
  assert.equal(read.seen, 0);
  assert.equal(read.code, null);
});

test('面板出现「组件数据解析失败」只做提示，不影响 code 判据', async () => {
  const sandbox = page('组件数据解析失败 必填项已完成', '{"code":0}');
  const read = await arm(sandbox);
  assert.equal(read.parseFail, true);
  assert.equal(read.code, 0);
});

test('重复装钩子不叠加监听，结果不会翻倍', async () => {
  const sandbox = page('必填项已完成', '{"code":0}');
  vm.runInNewContext(DY_ASYNC_CHECK_ARM, sandbox);
  vm.runInNewContext(DY_ASYNC_CHECK_ARM, sandbox);
  await sandbox.fetch('/product/tproduct/asyncCheck');
  for (let i = 0; i < 3; i++) await Promise.resolve();
  const read = vm.runInNewContext(DY_ASYNC_CHECK_READ, sandbox);
  assert.equal(read.seen, 1);
});
