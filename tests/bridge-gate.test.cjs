const test = require('node:test');
const assert = require('node:assert/strict');
const { BrowserBridge, setBridgeGate } = require('../dist-electron/electron/browser-bridge');
const { ExecutionError } = require('../dist-electron/electron/execution');

/** 记录被发出的命令；返回一条"服务端成功"的假响应。 */
const recordingFetch = (calls) => async (url) => {
  calls.push(String(url));
  return Response.json({
    ok: true,
    data: { success: true, url: 'https://mms.pinduoduo.com/home/', tabId: 1, tree: [] },
  });
};

async function withFetch(implementation, work) {
  const original = global.fetch;
  global.fetch = implementation;
  try {
    return await work(new BrowserBridge('https://mms.pinduoduo.com/home/'));
  } finally {
    global.fetch = original;
    setBridgeGate(null);
  }
}

test('暂停之后新的浏览器命令直接被拦下，不再发网络请求', async () => {
  const calls = [];
  await withFetch(recordingFetch(calls), async (bridge) => {
    setBridgeGate(() => {
      throw new ExecutionError('paused', '执行已暂停，可继续原任务', 'inspect_form');
    });
    await assert.rejects(
      bridge.call('snapshot'),
      (error) => error instanceof ExecutionError && error.code === 'paused',
    );
    assert.equal(calls.length, 0, '被闸拦住的命令不应产生任何 fetch');
  });
});

test('超时闸的文案独立于暂停，便于用户区分该点「继续」还是「处理页面」', async () => {
  const calls = [];
  await withFetch(recordingFetch(calls), async (bridge) => {
    setBridgeGate(() => {
      throw new ExecutionError('paused', '执行已超时中止，旧操作结果已丢弃', 'inspect_form');
    });
    await assert.rejects(bridge.call('snapshot'), (error) => /超时中止/.test(error.message));
    assert.equal(calls.length, 0);
  });
});

test('闸清空后命令恢复正常，不会永久锁死浏览器', async () => {
  const calls = [];
  await withFetch(recordingFetch(calls), async (bridge) => {
    setBridgeGate(() => {
      throw new ExecutionError('paused', '执行已暂停，可继续原任务', 'inspect_form');
    });
    await assert.rejects(bridge.call('snapshot'));
    setBridgeGate(null);
    const data = await bridge.call('snapshot');
    assert.deepEqual(data.tree, []);
    assert.equal(calls.length, 1);
  });
});

test('默认没有闸，采集与诊断这类非任务调用不受影响', async () => {
  const calls = [];
  await withFetch(recordingFetch(calls), async (bridge) => {
    await bridge.call('snapshot');
    assert.equal(calls.length, 1);
  });
});

test('闸抛出非 paused 的错误也照样阻止命令（闸是唯一出口，不做类型过滤）', async () => {
  const calls = [];
  await withFetch(recordingFetch(calls), async (bridge) => {
    setBridgeGate(() => {
      throw new Error('正在停止');
    });
    await assert.rejects(bridge.call('snapshot'), /正在停止/);
    assert.equal(calls.length, 0);
  });
});
