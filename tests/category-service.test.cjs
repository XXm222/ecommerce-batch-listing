const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { CategoryService } = require('../dist-electron/electron/category-service');

function bridge({ origin = 'https://mms.pinduoduo.com', responses = {} } = {}) {
  const calls = [];
  return {
    calls,
    eval: async (code) => {
      calls.push(code);
      return vm.runInNewContext(code, {
        location: { origin },
        window: { __mms: { fetch: { get: async (path) => responses[path] } } },
        fetch: async () => ({ json: async () => ({ result: [] }) }),
      });
    },
  };
}

test('类别服务走签名运行时接口，正确解析 roots/children/detail', async () => {
  const b = bridge({
    responses: {
      '/vodka/v2/mms/cat1List': [{ id: 7639, name: '汽车用品' }],
      '/vodka/v2/mms/categories?parentId=7639': [{ id: 7640, cat_name: '汽车配件', is_leaf: 0 }],
      '/vodka/v2/mms/category/detail?catId=7640': {
        id: 7640,
        level: 2,
        cat_id_1_name: '汽车用品',
        cat_id_2_name: '汽车配件',
      },
    },
  });
  const svc = new CategoryService(b, 'shop-A');
  assert.deepEqual(await svc.roots(), [{ id: 7639, name: '汽车用品', leaf: false }]);
  assert.deepEqual(await svc.children(7639), [{ id: 7640, name: '汽车配件', leaf: false }]);
  assert.deepEqual(await svc.detail(7640), {
    id: 7640,
    path: '汽车用品 > 汽车配件',
    names: ['汽车用品', '汽车配件'],
    leaf: true,
  });
});

test('类目缓存按店铺隔离', async () => {
  let a = 0;
  let bCount = 0;
  const make = (value) => ({
    eval: async (code) =>
      vm.runInNewContext(code, {
        location: { origin: 'https://mms.pinduoduo.com' },
        window: { __mms: { fetch: { get: async () => [{ id: value, name: String(value) }] } } },
        fetch: async () => {
          throw new Error('should not use unsigned fetch');
        },
      }),
  });
  const sa = new CategoryService({ ...make(1), marker: () => a++ }, 'A');
  const sb = new CategoryService({ ...make(2), marker: () => bCount++ }, 'B');
  assert.deepEqual(await sa.roots(), [{ id: 1, name: '1', leaf: false }]);
  assert.deepEqual(await sb.roots(), [{ id: 2, name: '2', leaf: false }]);
});

test('错误域名和签名挑战明确失败，不伪装成空列表', async () => {
  const wrong = new CategoryService(bridge({ origin: 'https://example.com' }), 'A');
  await assert.rejects(wrong.roots(), /当前页面不是拼多多商家后台/);
  const challenge = new CategoryService(
    bridge({
      responses: {
        '/vodka/v2/mms/cat1List': { verifyAuthToken: 'challenge' },
      },
    }),
    'A',
  );
  await assert.rejects(challenge.roots(), /读取拼多多类目失败/);
});
