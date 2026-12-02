// 多店铺切换：只验证「先切店再核验」这条路的行为边界，不碰真实浏览器。
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { DouyinAdapter } = require('../dist-electron/electron/platforms/douyin-adapter.js');

const shop = {
  id: 'shop-internal-1',
  name: '目标店',
  account: 'owner@example.com',
  credentialsSaved: true,
  platform: 'douyin',
  douyinShopId: '216893465',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

/** 用脚本内容区分要返回什么：三类页面脚本 + 「roleList 消失」轮询。 */
function fakeBridge(handlers) {
  const calls = { eval: [], cdp: [], navigate: [] };
  return {
    calls,
    async eval(code) {
      calls.eval.push(code);
      if (/!document\.querySelector\('div\[class\*=roleList\]'\)/.test(code)) return true;
      if (/roleList\]\s*>\s*div/.test(code)) return handlers.picker ? handlers.picker() : null;
      if (code.includes('切换店铺')) return handlers.entry ? handlers.entry() : null;
      if (code.includes('index_arrow')) return handlers.header ? handlers.header() : null;
      return null;
    },
    async call(action, payload) {
      calls.cdp.push({ action, payload });
      return { ok: true };
    },
    async navigate(url) {
      calls.navigate.push(url);
      return { ok: true };
    },
  };
}

function adapter() {
  return new DouyinAdapter(path.join(os.tmpdir(), 'douyin-switch-test'), async () => '');
}

test('停在别家店又找不到切换入口时，明确报错停手，不点任何东西', async () => {
  const bridge = fakeBridge({});
  await assert.rejects(() => adapter().switchShop(bridge, shop, '111111'), /找不到店名菜单/);
  assert.equal(bridge.calls.navigate.length, 1, '只允许导航一次到抖店首页');
  assert.match(bridge.calls.navigate[0], /fxg\.jinritemai\.com/);
  assert.equal(bridge.calls.cdp.length, 0, '找不到入口时不允许盲点');
});

test('店名菜单里有「切换店铺」时，点入口再按店名选卡片', async () => {
  // 真页面上「切换店铺」点下去才会出现店铺卡片：这里用 flag 复刻这个先后关系，
  // 否则一进首页就能看到卡片，等于没测到「先展开菜单」这一步。
  let switched = false;
  let menuOpen = false;
  const bridge = fakeBridge({
    header: () => ({ name: '别家店', arrow: { x: 10, y: 10 } }),
    // 真页面上「切换店铺」要展开店名菜单后才出现。
    entry: () => (menuOpen ? { text: '切换店铺', point: { x: 20, y: 20 } } : null),
    picker: () =>
      switched
        ? [
            { i: 0, name: '别家店', point: { x: 100, y: 100 } },
            { i: 1, name: '目标店', point: { x: 200, y: 200 } },
          ]
        : null,
  });
  const originalCall = bridge.call.bind(bridge);
  bridge.call = async (action, payload) => {
    const { x, y } = payload?.params || {};
    if (x === 10 && y === 10) menuOpen = true;
    if (x === 20 && y === 20) switched = true;
    return originalCall(action, payload);
  };
  await adapter().switchShop(bridge, shop, '111111');
  const pressed = bridge.calls.cdp
    .filter((c) => c.payload?.method === 'Input.dispatchMouseEvent')
    .filter((c) => c.payload.params.type === 'mousePressed')
    .map((c) => [c.payload.params.x, c.payload.params.y]);
  // 先点箭头(10,10) → 再点「切换店铺」(20,20) → 最后点目标店卡片(200,200)
  assert.deepEqual(pressed, [
    [10, 10],
    [20, 20],
    [200, 200],
  ]);
});

test('选店卡片重名时拒绝自动选择', async () => {
  const bridge = fakeBridge({
    picker: () => [
      { i: 0, name: '目标店', point: { x: 1, y: 1 } },
      { i: 1, name: '目标店', point: { x: 2, y: 2 } },
    ],
  });
  await assert.rejects(() => adapter().switchShop(bridge, shop, '111111'), /多家店铺名称/);
  const pressed = bridge.calls.cdp.filter((c) => c.payload?.params?.type === 'mousePressed');
  assert.equal(pressed.length, 0, '重名时不许点任何卡片');
});

test('卡片里没有目标店名时拒绝，不退回第一家', async () => {
  const bridge = fakeBridge({
    picker: () => [{ i: 0, name: '别家店', point: { x: 1, y: 1 } }],
  });
  await assert.rejects(() => adapter().switchShop(bridge, shop, '111111'), /没有与「目标店」完全一致/);
  const pressed = bridge.calls.cdp.filter((c) => c.payload?.params?.type === 'mousePressed');
  assert.equal(pressed.length, 0);
});

test('已绑定编号为空时不做任何切换（交给核对登录流程）', async () => {
  const bridge = fakeBridge({});
  await adapter().ensureTargetShop(bridge, { ...shop, douyinShopId: '' });
  assert.equal(bridge.calls.navigate.length, 0);
  assert.equal(bridge.calls.eval.length, 0);
});
