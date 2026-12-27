const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const {
  BitBrowserClient,
  maskBitBrowserRemark,
  normalizeBitBrowserApiUrl,
} = require('../dist-electron/electron/bitbrowser-client');
const { CdpTransport, buildAxTree } = require('../dist-electron/electron/cdp-transport');
const { BrowserBridge } = require('../dist-electron/electron/browser-bridge');
const { ShopService } = require('../dist-electron/electron/shop-service');
const { Store } = require('../dist-electron/electron/store');

test('normalizeBitBrowserApiUrl 仅允许本机回环 HTTP 地址并拒绝外网或带凭据地址', () => {
  assert.equal(normalizeBitBrowserApiUrl(), 'http://127.0.0.1:54345');
  assert.equal(normalizeBitBrowserApiUrl('http://localhost:54345/'), 'http://localhost:54345');
  assert.throws(() => normalizeBitBrowserApiUrl('https://evil.example:54345'), /本机/);
  assert.throws(() => normalizeBitBrowserApiUrl('http://user:pass@127.0.0.1:54345'), /凭据/);
});

test('BitBrowserClient.listProfiles 正确识别 Chrome/Firefox 内核且绝不泄露代理凭据', async () => {
  const fetchMock = async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:54345/browser/list');
    assert.equal(init.method, 'POST');
    return {
      ok: true,
      async json() {
        return {
          success: true,
          data: {
            totalNum: 2,
            list: [
              {
                id: '36c698cdc37c456dadaf3fcf363dfbc4',
                seq: 3,
                name: '拼多多',
                coreProduct: 'chrome',
                coreVersion: '148',
                status: 1,
                remark: '主店',
                proxyPassword: 'SECRET_PASSWORD_SHOULD_NOT_LEAK',
              },
              {
                id: '93653211a6d2440e9dfff942b2f152e3',
                seq: 1,
                name: '123',
                coreProduct: 'firefox',
                coreVersion: '128',
                status: 0,
                remark: '',
              },
            ],
          },
        };
      },
    };
  };

  const client = new BitBrowserClient(undefined, fetchMock);
  const profiles = await client.listProfiles();
  assert.equal(profiles.length, 2);
  assert.equal(profiles[0].seq, 1);
  assert.equal(profiles[0].id, '93653211a6d2440e9dfff942b2f152e3');
  assert.equal(profiles[0].cdpSupported, false);
  assert.equal(profiles[1].seq, 3);
  assert.equal(profiles[1].id, '36c698cdc37c456dadaf3fcf363dfbc4');
  assert.equal(profiles[1].cdpSupported, true);
  assert.equal('proxyPassword' in profiles[1], false);
});

test('BitBrowserClient.openProfile 校验并提取本机 CDP WebSocket 地址', async () => {
  const calls = [];
  const fetchMock = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      async json() {
        return {
          success: true,
          data: {
            http: '127.0.0.1:55245',
            ws: 'ws://127.0.0.1:55245/devtools/browser/abc-123',
          },
        };
      },
    };
  };

  const client = new BitBrowserClient(undefined, fetchMock);
  const res = await client.openProfile('36c698cdc37c456dadaf3fcf363dfbc4');
  assert.equal(res.ws, 'ws://127.0.0.1:55245/devtools/browser/abc-123');
  assert.equal(res.http, '127.0.0.1:55245');
  assert.equal(calls[0].body.id, '36c698cdc37c456dadaf3fcf363dfbc4');
  assert.equal(calls[0].body.queue, true);
});

test('buildAxTree 将 CDP 无障碍节点还原为 BrowserBridge 可用的层级 Node 树', () => {
  const tree = buildAxTree([
    {
      nodeId: '1',
      role: { value: 'RootWebArea' },
      name: { value: '商品列表' },
      childIds: ['2'],
    },
    {
      nodeId: '2',
      role: { value: 'row' },
      name: { value: '商品ID:1036376560488' },
      childIds: ['3'],
    },
    {
      nodeId: '3',
      role: { value: 'button' },
      name: { value: '编辑' },
      backendDOMNodeId: 9012,
      childIds: [],
    },
  ]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].role, 'document');
  assert.equal(tree[0].children[0].role, 'row');
  assert.equal(tree[0].children[0].children[0].role, 'button');
  assert.equal(tree[0].children[0].children[0].name, '编辑');
  assert.equal(tree[0].children[0].children[0].ref, 'ax:9012');
});

test('CdpTransport 完整支持 find_tab / evaluate / network / upload / screenshot / cdp', async () => {
  const sent = [];
  let onMessage;
  const fakeSocket = {
    readyState: 1,
    addEventListener(event, handler) {
      if (event === 'open') queueMicrotask(() => handler());
      if (event === 'message') onMessage = handler;
    },
    send(raw) {
      const req = JSON.parse(raw);
      sent.push(req);
      const reply = (result) =>
        queueMicrotask(() => onMessage({ data: JSON.stringify({ id: req.id, result }) }));

      if (req.method === 'Target.getTargets') {
        return reply({
          targetInfos: [
            {
              targetId: 't-1',
              type: 'page',
              title: '首页',
              url: 'https://mms.pinduoduo.com/home/',
            },
          ],
        });
      }
      if (req.method === 'Target.attachToTarget') {
        return reply({ sessionId: 's-1' });
      }
      if (req.method === 'Runtime.evaluate') {
        if (req.params.expression === '1 + 1') return reply({ result: { value: 2 } });
        return reply({ result: { value: 'https://mms.pinduoduo.com/home/' } });
      }
      if (req.method === 'Network.enable') {
        reply({});
        queueMicrotask(() => {
          onMessage({
            data: JSON.stringify({
              method: 'Network.requestWillBeSent',
              sessionId: 's-1',
              params: {
                requestId: 'req-1',
                request: {
                  url: 'https://mms.pinduoduo.com/glide/v2/mms/query/commit/detail',
                  method: 'POST',
                  postData: '{"goods_commit_id":"207650900292"}',
                },
              },
            }),
          });
          onMessage({
            data: JSON.stringify({
              method: 'Network.responseReceived',
              sessionId: 's-1',
              params: {
                requestId: 'req-1',
                response: {
                  url: 'https://mms.pinduoduo.com/glide/v2/mms/query/commit/detail',
                  status: 200,
                },
              },
            }),
          });
          onMessage({
            data: JSON.stringify({
              method: 'Network.loadingFinished',
              sessionId: 's-1',
              params: { requestId: 'req-1' },
            }),
          });
        });
        return;
      }
      if (req.method === 'Network.getResponseBody') {
        return reply({
          body: '{"success":true,"result":{"id":207650900292}}',
          base64Encoded: false,
        });
      }
      if (req.method === 'DOM.getDocument') {
        return reply({ root: { nodeId: 1 } });
      }
      if (req.method === 'DOM.querySelector') {
        return reply({ nodeId: 42 });
      }
      if (req.method === 'DOM.setFileInputFiles') {
        return reply({});
      }
      if (req.method === 'Page.captureScreenshot') {
        return reply({ data: Buffer.from('fake-png-bytes').toString('base64') });
      }
      return reply({});
    },
    close() {
      this.readyState = 3;
    },
  };

  const transport = new CdpTransport(
    'ws://127.0.0.1:55245/devtools/browser/test',
    () => fakeSocket,
  );
  await transport.connect();

  const tab = await transport.call('find_tab', { url: 'https://mms.pinduoduo.com' });
  assert.equal(tab.success, true);
  assert.equal(tab.url, 'https://mms.pinduoduo.com/home/');

  const evalRes = await transport.call('evaluate', { code: '1 + 1' });
  assert.equal(evalRes.value, 2);

  await transport.call('network', { cmd: 'start' });
  await new Promise((r) => setTimeout(r, 15));
  const netList = await transport.call('network', { cmd: 'list', filter: '/commit/detail' });
  assert.equal(netList.requests.length, 1);
  assert.equal(netList.requests[0].completed, true);

  const netDetail = await transport.call('network', { cmd: 'detail', requestId: 'req-1' });
  assert.equal(netDetail.requestBody, '{"goods_commit_id":"207650900292"}');
  assert.match(netDetail.body, /207650900292/);

  await transport.call('upload', { selector: 'input[type="file"]', files: ['/tmp/a.jpg'] });
  const uploadCmd = sent.find((m) => m.method === 'DOM.setFileInputFiles');
  assert.ok(uploadCmd);
  assert.deepEqual(uploadCmd.params.files, ['/tmp/a.jpg']);

  const tmpShot = path.join(os.tmpdir(), `cdp-shot-${Date.now()}.png`);
  try {
    await transport.call('screenshot', { format: 'png', path: tmpShot });
    const bytes = await fs.readFile(tmpShot);
    assert.equal(bytes.toString(), 'fake-png-bytes');
  } finally {
    await fs.rm(tmpShot, { force: true }).catch(() => {});
  }

  transport.close();
});

test('ShopService 保存/清除比特浏览器窗口绑定并拦截同平台重复绑定', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shop-bitbrowser-'));
  const store = await Store.open(dir);
  const service = new ShopService(
    store,
    async (pw) => Buffer.from(pw).toString('base64'),
    () => false,
  );
  try {
    const shopA = await service.save({
      name: 'Mandla旗舰店',
      account: 'Mandla旗舰店:小秘',
      password: 'demo-password',
      platform: 'pdd',
      browserProfile: {
        provider: 'bitbrowser',
        profileId: '36c698cdc37c456dadaf3fcf363dfbc4',
        profileSeq: 3,
        profileName: '拼多多',
      },
    });
    assert.equal(shopA.browserProfile?.provider, 'bitbrowser');
    assert.equal(shopA.browserProfile?.profileId, '36c698cdc37c456dadaf3fcf363dfbc4');
    assert.equal(shopA.browserProfile?.profileSeq, 3);

    // 同平台第二家店重复绑定同一个比特窗口应被拦住
    await assert.rejects(
      () =>
        service.save({
          name: '另一家拼多多店',
          account: 'other:sub',
          password: 'demo-password',
          platform: 'pdd',
          browserProfile: {
            provider: 'bitbrowser',
            profileId: '36c698cdc37c456dadaf3fcf363dfbc4',
          },
        }),
      /已绑定到店铺「Mandla旗舰店」/,
    );

    // 显式传 null 时清除比特绑定，切回系统浏览器
    const cleared = await service.save({
      id: shopA.id,
      name: shopA.name,
      account: shopA.account,
      password: '',
      platform: 'pdd',
      browserProfile: null,
    });
    assert.equal(cleared.browserProfile, undefined);

    // 单独通过 bindBrowser 绑定、防冲突、解绑（不改动原有密码凭据）
    const reBound = service.bindBrowser(shopA.id, {
      provider: 'bitbrowser',
      profileId: '36c698cdc37c456dadaf3fcf363dfbc4',
      profileSeq: 3,
      profileName: '拼多多',
    });
    assert.equal(reBound.browserProfile?.profileId, '36c698cdc37c456dadaf3fcf363dfbc4');
    assert.equal(reBound.credentialsSaved, true);
    assert.ok(store.secret(shopA.id));

    const shopB = await service.save({
      name: '拼多多二号店',
      account: 'shopb:sub',
      password: 'demo-password',
      platform: 'pdd',
    });
    assert.throws(
      () =>
        service.bindBrowser(shopB.id, {
          provider: 'bitbrowser',
          profileId: '36c698cdc37c456dadaf3fcf363dfbc4',
        }),
      /已绑定到店铺「Mandla旗舰店」/,
    );
    const unbound = service.bindBrowser(shopA.id, null);
    assert.equal(unbound.browserProfile, undefined);

    const bridge = new BrowserBridge('https://mms.pinduoduo.com/home/');
    assert.equal(bridge.sameProfile(undefined), true);
    assert.equal(
      bridge.sameProfile({ provider: 'bitbrowser', profileId: '36c698cdc37c456dadaf3fcf363dfbc4' }),
      false,
    );
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('maskBitBrowserRemark 脱敏备注中的手机号，inspectProfiles 合并运行状态与调试端口', async () => {
  assert.equal(
    maskBitBrowserRemark('业务二部 | 主账号 13112347187'),
    '业务二部 | 主账号 131****7187',
  );
  assert.equal(maskBitBrowserRemark('编号 1234567890123 不误伤'), '编号 1234567890123 不误伤');

  const fetchMock = async (url) => {
    if (url.endsWith('/browser/list')) {
      return {
        ok: true,
        async json() {
          return {
            success: true,
            data: {
              list: [
                {
                  id: 'win-1',
                  seq: 1,
                  name: '拼多多-01 Mandla旗舰店',
                  coreProduct: 'chrome',
                  coreVersion: '148',
                  status: 1,
                  remark: '主账号 13100007187',
                },
                {
                  id: 'win-2',
                  seq: 2,
                  name: '抖音-01',
                  coreProduct: 'chrome',
                  coreVersion: '148',
                  status: 0,
                  remark: '',
                },
              ],
            },
          };
        },
      };
    }
    if (url.endsWith('/browser/pids/all')) {
      return {
        ok: true,
        async json() {
          return { success: true, data: { 'win-1': 81028 } };
        },
      };
    }
    if (url.endsWith('/browser/ports')) {
      return {
        ok: true,
        async json() {
          return { success: true, data: { 'win-1': '60730' } };
        },
      };
    }
    throw new Error(`unexpected ${url}`);
  };

  const client = new BitBrowserClient('http://127.0.0.1:54345', fetchMock);
  const res = await client.inspectProfiles();
  assert.equal(res.available, true);
  assert.equal(res.profiles.length, 2);
  assert.equal(res.profiles[0].remark, '主账号 131****7187');
  assert.equal(res.profiles[0].running, true);
  assert.equal(res.profiles[0].debugPort, '60730');
  assert.equal(res.profiles[1].running, false);
  assert.equal(res.profiles[1].debugPort, undefined);
});
