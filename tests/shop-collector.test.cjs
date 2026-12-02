const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const JSZip = require('jszip');
const {
  parseSalePage,
  productFromPage,
  imageUrl,
  ShopCollector,
  readSkuPictureCells,
} = require('../dist-electron/electron/shop-collector');
const { parseWorkbook } = require('../dist-electron/electron/importer');
const { exportProductWorkbook } = require('../dist-electron/electron/workbook-export');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');
const { problems } = require('../dist-electron/src/domain');

function source() {
  const goods = { goodsId: '101', title: '泡脚桶', thumbnail: '', price: '' };
  const facts = {
    url: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=101&id=201',
    title: '泡脚桶',
    code: '0000123',
    specs: ['颜色', '容量'],
    attributes: [],
    skuImages: [],
    services: {},
  };
  const cell = (text = '', value = '') => ({
    text,
    value,
    selector: '',
    rowSpan: 1,
    colSpan: 1,
    control: {
      type: 'text',
      placeholder: '',
      valueAttribute: null,
      disabled: false,
      readOnly: false,
    },
  });
  const table = {
    headers: ['颜色', '容量', '拼单价（元）', '单买价（元）', '库存', '规格编码'],
    rows: [
      {
        index: 0,
        cells: [
          cell('紫色'),
          cell('10L'),
          cell('', '29.90'),
          cell('', '31.90'),
          cell('', ''),
          cell('', '00001'),
        ],
      },
      {
        index: 1,
        cells: [
          cell('灰色'),
          cell('20L'),
          cell('', '42.50'),
          cell('', '45.50'),
          cell('', '0'),
          cell('', '00002'),
        ],
      },
    ],
  };
  const sku = (color, volume, group, single, quantity) => ({
    spec: [
      { parent_name: '颜色', spec_name: color },
      { parent_name: '容量', spec_name: volume },
    ],
    multi_price: group,
    price: single,
    quantity,
  });
  // Offline schema check, not evidence of reading the current online editor.
  const commit = {
    success: true,
    result: {
      id: 201,
      goods_id: 101,
      goods_name: '泡脚桶',
      sku: [sku('灰色', '20L', 4250, 4550, 12), sku('紫色', '10L', 2990, 3190, 0)],
    },
  };
  const remote = { main: ['https://img.pddpic.com/main.png'], detail: [] };
  return { goods, facts, table, commit, remote };
}
test('在同一商品标签内刷新，等待新文档和当前草稿的库存响应后才下载图片', async () => {
  const { goods, facts, table, remote, commit } = source();
  const collector = new ShopCollector(
    '',
    '',
    async () => '',
    () => {},
    () => true,
  );
  collector.shop = { name: '测试店铺', account: '测试账号' };
  collector.openGoods = async () => {};
  const steps = [];
  let timeOrigin = 10;
  let polls = 0;
  collector.bridge.eval = async (code) => {
    if (code.includes('readProductFacts')) {
      assert.match(code, /performance\.timeOrigin !== 10/);
      assert.ok(code.includes(JSON.stringify(facts.url)));
      return timeOrigin++ > 10 && facts;
    }
    if (code.includes('timeOrigin')) return { url: facts.url, timeOrigin };
    if (code.includes('readSkuTable')) return table;
    if (code.includes('readRemoteImages')) return remote;
    if (code.includes('readSavedSettings')) return {};
    return {
      trusted: true,
      signedIn: true,
      names: ['测试店铺'],
      loginPage: false,
      structure: { logoutDomPresent: true },
    };
  };
  collector.bridge.call = async (action, args) => {
    steps.push(args.cmd || args.method);
    if (action === 'network' && args.cmd === 'list') {
      return {
        requests: [
          {
            requestId: 'test',
            url: 'https://mms.pinduoduo.com/glide/v2/mms/query/commit/detail',
            status: 200,
            completed: ++polls === 2,
          },
        ],
      };
    }
    if (action === 'network' && args.cmd === 'detail')
      return { requestBody: { goods_commit_id: 201 }, body: commit };
  };
  collector.download = async () => {
    throw Error('已到图片下载');
  };
  await assert.rejects(collector.readGoods(goods, ''), /已到图片下载/);
  assert.deepEqual(steps, ['start', 'Page.reload', 'list', 'list', 'detail', 'stop']);
  assert.equal(timeOrigin, 12);
});

test('collection matches SKU combinations independently of response order and preserves actual zero/positive quantities', () => {
  const s = source();
  const { product: p } = productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit);
  assert.deepEqual(
    p.skus.map((v) => [v.options.map((o) => o.value), v.group, v.single, v.stock, v.code]),
    [
      [['紫色', '10L'], '29.90', '31.90', '0', '00001'],
      [['灰色', '20L'], '42.50', '45.50', '12', '00002'],
    ],
  );
  assert.equal(p.services.invoice, '');
  assert.throws(
    () =>
      productFromPage(
        s.goods,
        s.facts,
        { ...s.table, rows: s.table.rows.slice(0, 1) },
        {},
        s.remote,
        s.commit,
      ),
    /数量不同/,
  );
  s.facts.code = '';
  s.commit.result.out_goods_sn = '0000123';
  assert.equal(
    productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit).product.code,
    '0000123',
  );
  assert.throws(() => productFromPage(s.goods, s.facts, s.table, {}, s.remote), /实际库存/);
  s.commit.result.goods_id = 999;
  assert.throws(
    () => productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit),
    /实际库存/,
  );
  s.commit.result.goods_id = 101;
  s.commit.result.sku[0].price = 1;
  assert.throws(() => productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit), /不一致/);
  s.facts.url = s.facts.url.replace('goods_id=101', 'goods_id=102');
  assert.throws(() => productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit), /身份/);
});
test('当前库存与库存增减分开读取，实际零库存保留并与响应核对', () => {
  const s = source();
  s.table.headers[4] = '当前库存';
  s.table.headers.push('库存增减', '改后库存');
  s.table.rows.forEach((row, i) => {
    row.cells[4].text = i ? '12' : '0';
    row.cells.push({ text: '', value: '999' }, { text: '', value: '999' });
  });
  const p = productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit).product;
  assert.equal(p.skus[0].stock, '0');
  assert.equal(p.skus[1].stock, '12');
  s.table.rows[0].cells[4].text = '999';
  assert.throws(
    () => productFromPage(s.goods, s.facts, s.table, {}, s.remote, s.commit),
    /当前库存.*不一致/,
  );
});
test('list requires confirmed sale state, unique IDs, recognized pagination and safe image/editor origins', () => {
  const raw = {
    ready: true,
    active: true,
    paginationKnown: true,
    hasNext: false,
    goods: [
      {
        goodsId: '00101',
        title: '泡脚桶',
        editUrl: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=00101',
        thumbnail: 'https://img.pddpic.com/1.png',
      },
    ],
  };
  assert.equal(parseSalePage(raw).goods[0].goodsId, '00101');
  assert.equal(parseSalePage(raw).goods[0].editUrl, undefined);
  assert.throws(() => parseSalePage({ ...raw, active: false }), /在售/);
  assert.throws(() => parseSalePage({ ...raw, paginationKnown: false }), /分页/);
  assert.throws(() => parseSalePage({ ...raw, goods: [...raw.goods, ...raw.goods] }), /唯一/);
  assert.throws(
    () =>
      parseSalePage({
        ...raw,
        goods: [{ ...raw.goods[0], editUrl: 'https://evil.example/goods/?goods_id=00101' }],
      }),
    /地址/,
  );
  assert.throws(() => imageUrl('https://img.pddpic.com.evil.example/a.png'));
  assert.throws(() => imageUrl('https://127.0.0.1/a.png'));
  assert.throws(() => imageUrl('http://img.pddpic.com/a.png'));
});
test('listing waits for the sale entry after navigation and deduplicates the same snapshot ref', async () => {
  // Offline navigation lifecycle regression; this is not a real PDD page fixture.
  const collector = new ShopCollector(
    '',
    '',
    async () => '',
    () => {},
    () => true,
  );
  const calls = [];
  let snapshots = 0;
  collector.login = async () => {};
  collector.bridge = {
    navigate: async () => calls.push('navigate'),
    snapshot: async () => ({
      tree:
        ++snapshots === 1
          ? []
          : [
              { ref: '@sale', role: 'tab', name: '在售\n（ 1 ）' },
              { ref: '@sale', role: 'tab', name: '在售（1）' },
            ],
    }),
    wait: async (check, timeout, message) => {
      assert.equal(timeout, 15000);
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await check();
        if (result) return result;
      }
      throw Error(message);
    },
    call: async (action, args) => calls.push([action, args.selector]),
    eval: async (code) => {
      if (code.includes('saleListEntry')) return { count: 0 };
      calls.push('read');
      return {
        ready: true,
        active: true,
        paginationKnown: true,
        hasNext: false,
        goods: [{ goodsId: '101', title: '泡脚桶' }],
      };
    },
  };
  const result = await collector.list({ id: 'shop', name: '样例店铺', updatedAt: 'now' });
  assert.equal(snapshots, 2);
  assert.deepEqual(calls, ['navigate', ['click', '@sale'], 'read']);
  assert.equal(result.status, 'ready');
  assert.equal(result.completeList, true);
  assert.equal(result.goods[0].goodsId, '101');
  assert.equal(collector.busy, false);
});
test('distinct sale entries remain ambiguous and never click or read a possibly wrong list', async () => {
  const collector = new ShopCollector(
    '',
    '',
    async () => '',
    () => {},
    () => true,
  );
  collector.login = async () => {};
  collector.bridge = {
    navigate: async () => {},
    snapshot: async () => ({
      tree: [
        { ref: '@sale1', role: 'tab', name: '在售（1）' },
        { ref: '@sale2', role: 'tab', name: '在售（2）' },
      ],
    }),
    wait: async (check, timeout, message) => {
      assert.equal(await check(), false);
      assert.equal(await check(), false);
      throw Error(message);
    },
    call: async () => assert.fail('ambiguous entry must not be clicked'),
    eval: async (code) => {
      if (code.includes('saleListEntry')) return { count: 0 };
      assert.fail('unconfirmed list must not be read');
    },
  };
  const result = await collector.list({ id: 'shop', name: '样例店铺', updatedAt: 'now' });
  assert.equal(result.status, 'error');
  assert.match(result.message, /加载后仍未找到唯一/);
  assert.equal(result.completeList, false);
  assert.deepEqual(result.goods, []);
  assert.equal(collector.busy, false);
});
test('merged picture cells retain the same image for each covered SKU row', () => {
  const previous = global.document;
  try {
    global.document = {
      querySelectorAll: (selector) => [
        { querySelector: () => ({ currentSrc: `https://img.pddpic.com/${selector}.png` }) },
      ],
    };
    assert.deepEqual(readSkuPictureCells(['purple', 'purple', 'gray']), [
      'https://img.pddpic.com/purple.png',
      'https://img.pddpic.com/purple.png',
      'https://img.pddpic.com/gray.png',
    ]);
  } finally {
    if (previous === undefined) delete global.document;
    else global.document = previous;
  }
});
test('batch produces separate pictured workbooks, preserves source/zero stock/unknown promises and reports partial failures', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-collection-'));
  try {
    const [p] = await parseWorkbook(path.resolve('resources/templates/商品资料示例.xlsx'), dir);
    p.skus[0].stock = '0';
    p.code = '0000123';
    p.source = '拼多多采集：样例店铺；商品ID 101';
    p.services = { invoice: '', sevenDay: '', authenticity: '' };
    const bytes = await exportProductWorkbook(
      p,
      path.resolve('resources/templates/商品资料模板.xlsx'),
      dir,
    );
    const [saved] = sanitizeProducts(
      { all: (table) => (table === 'assets' ? Object.values(p.images) : []) },
      [p],
    );
    assert.equal(saved.services.invoice, '');
    // 空的服务项不再算「问题」：执行时按类目规则取默认，并在执行记录里写明，
    // 所以这里断言不会因为没填就拦下商品（旧行为会写死「否」并报错）。
    assert.equal(
      problems(saved).some((message) => /正品发票|假一赔十|7天无理由/.test(message)),
      false,
    );
    const output = path.join(dir, 'batch.zip'),
      seen = [];
    const collector = new ShopCollector(
      path.join(dir, 'cache'),
      '',
      async () => '',
      (state) => seen.push(state.status),
      () => true,
    );
    collector.shop = { id: 'source', name: '样例店铺', updatedAt: 'now' };
    collector.state = {
      ...collector.state,
      shopId: 'source',
      shopName: '样例店铺',
      goods: ['101', '102', '103'].map((goodsId) => ({
        goodsId,
        title: '同编码商品',
        thumbnail: '',
        price: '',
      })),
      status: 'ready',
    };
    collector.login = async () => {};
    collector.readWorkbook = async (g) => {
      if (g.goodsId === '103') throw Error('实际库存未读取');
      return { bytes, warnings: ['品牌待核对'] };
    };
    const result = await collector.export(['101', '102', '103'], output);
    assert.equal(result.status, 'done');
    assert.equal(result.completed, 3);
    assert.equal(collector.busy, false);
    assert.equal(result.goods.find((g) => g.goodsId === '103').status, 'failed');
    const archive = await JSZip.loadAsync(await fs.readFile(output));
    const files = Object.keys(archive.files).filter((n) => n.endsWith('.xlsx'));
    assert.equal(files.length, 2);
    assert.match(await archive.file('导出结果.txt').async('string'), /实际库存未读取/);
    for (const name of files) {
      const file = path.join(dir, name);
      await fs.writeFile(file, await archive.file(name).async('nodebuffer'));
      const [back] = await parseWorkbook(file, dir);
      assert.equal(back.code, '0000123');

      assert.equal(back.skus[0].stock, '0');
      assert.equal(back.source, p.source);
      assert.equal(back.services.invoice, '');
      assert.deepEqual(
        back.main.map((n) => back.images[n].id),
        p.main.map((n) => p.images[n].id),
      );
      assert.deepEqual(
        back.skus.map((v) => [v.options, v.group, v.single, v.stock]),
        p.skus.map((v) => [v.options, v.group, v.single, v.stock]),
      );
    }
    assert(seen.includes('exporting'));
    assert.deepEqual(await fs.readdir(path.join(dir, 'cache')), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('stopping the second item saves the first completed workbook and marks remaining items stopped', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-stop-'));
  try {
    const collector = new ShopCollector(
      path.join(dir, 'cache'),
      '',
      async () => '',
      () => {},
      () => true,
    );
    collector.shop = { id: 'source', name: '样例店铺', updatedAt: 'now' };
    collector.state = {
      ...collector.state,
      shopId: 'source',
      goods: ['101', '102', '103'].map((goodsId) => ({
        goodsId,
        title: '商品',
        price: '',
        thumbnail: '',
      })),
    };
    collector.login = async () => {};
    collector.readWorkbook = async (g) => {
      if (g.goodsId === '102') {
        collector.cancel();
        throw Error('停止');
      }
      return { bytes: Buffer.from('completed-workbook'), warnings: [] };
    };
    const output = path.join(dir, 'partial.zip');
    const state = await collector.export(['101', '102', '103'], output);
    assert.equal(state.status, 'cancelled');
    assert.equal(state.outputPath, output);
    assert.equal(state.completed, 1);
    assert.equal(collector.busy, false);
    assert.deepEqual(
      state.goods.map((g) => g.status),
      ['done', 'stopped', 'stopped'],
    );
    const zip = await JSZip.loadAsync(await fs.readFile(output));
    assert.equal(Object.keys(zip.files).filter((n) => n.endsWith('.xlsx')).length, 1);
    assert.match(await zip.file('导出结果.txt').async('string'), /保存已完成的 1 件/);
    assert.deepEqual(await fs.readdir(path.join(dir, 'cache')), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('直接入库保留图片和实际库存，跳过已编辑的同来源商品，重试失败项', async () => {
  const { Store } = require('../dist-electron/electron/store');
  const { saveCollectedProduct } = require('../dist-electron/electron/product-service');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-library-'));
  try {
    const store = await Store.open(dir);
    const assetsDir = path.join(dir, 'assets');
    const cache = path.join(dir, 'cache');
    const c = new ShopCollector(
      cache,
      '',
      async () => '',
      () => {},
      () => true,
    );
    c.shop = { id: 'source', name: '测试店铺' };
    c.state = {
      ...c.state,
      shopId: 'source',
      goods: ['101', '102', '103'].map((goodsId) => ({
        goodsId,
        title: '示例',
        thumbnail: '',
        price: '',
      })),
    };
    let logins = 0;
    c.login = async () => {
      logins++;
    };
    let fail = true;
    const seen = [];
    c.readGoods = async (g, temp) => {
      seen.push(g.goodsId);
      if (fail && g.goodsId === '102') throw Error('库存读取失败');
      const [p] = await parseWorkbook(path.resolve('resources/templates/商品资料示例.xlsx'), temp);
      p.code = g.goodsId;
      p.skus[0].stock = '0';
      return { product: p, warnings: [] };
    };
    const exists = (id) =>
      store
        .all('products')
        .some((p) => p.collectionSource?.shopId === 'source' && p.collectionSource.goodsId === id);
    const save = (p, goodsId, temp) =>
      saveCollectedProduct(store, p, { shopId: 'source', goodsId }, temp, assetsDir);
    const first = await c.saveToLibrary(['101', '102'], exists, save);
    assert.deepEqual(
      first.goods.slice(0, 2).map((g) => g.status),
      ['done', 'failed'],
    );
    assert.equal(first.outputPath, undefined);
    const [original] = store.all('products');
    assert.equal(original.skus[0].stock, '0');
    assert(original.main.length);
    for (const a of Object.values(original.images)) {
      const bytes = await fs.readFile(path.join(assetsDir, a.id));
      assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), a.id);
    }
    const [edited] = sanitizeProducts(store, [
      { ...original, code: '用户已修改', title: '我的修改', collectionSource: undefined },
    ]);
    store.saveProducts([edited]);
    fail = false;
    await c.saveToLibrary(['101', '102'], exists, save);
    assert.deepEqual(seen, ['101', '102', '102']);
    assert.equal(store.all('products').length, 2);
    assert.equal(store.all('products').find((p) => p.id === original.id).title, '我的修改');
    await c.saveToLibrary(['101'], exists, save);
    assert.equal(logins, 2);
    assert.deepEqual(await fs.readdir(cache), []);
    // 单写入者锁占着真实目录，读回要看一份快照，等价"另一个实例重启后读盘"。
    const snapshot = await fs.mkdtemp(path.join(os.tmpdir(), 'collect-snapshot-'));
    for (const name of await fs.readdir(dir)) {
      if (name === 'workspace.lock') continue;
      await fs.cp(path.join(dir, name), path.join(snapshot, name), { recursive: true });
    }
    const disk = await Store.open(snapshot);
    assert.deepEqual(disk.all('products'), store.all('products'));
    assert.deepEqual(disk.all('assets'), store.all('assets'));
    disk.close();
    await fs.rm(snapshot, { recursive: true, force: true });
    c.readGoods = async (g, temp) => {
      const [p] = await parseWorkbook(path.resolve('resources/templates/商品资料示例.xlsx'), temp);
      p.code = '用户已修改';
      return { product: p, warnings: [] };
    };
    const conflict = await c.saveToLibrary(['103'], exists, save);
    assert.equal(conflict.status, 'error');
    assert.match(conflict.goods[2].message, /商品编码.*已存在/);
    assert.equal(store.all('products').length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('入库中止保留已保存商品，未完成的商品没有写入', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-library-stop-'));
  try {
    const c = new ShopCollector(
      dir,
      '',
      async () => '',
      () => {},
      () => true,
    );
    c.shop = { id: 'source', name: '测试店铺' };
    c.state = {
      ...c.state,
      goods: ['1', '2', '3'].map((goodsId) => ({
        goodsId,
        title: '示例',
        thumbnail: '',
        price: '',
      })),
    };
    c.login = async () => {};
    c.readGoods = async (g) => {
      if (g.goodsId === '2') c.cancel();
      return { product: {}, warnings: [] };
    };
    const writes = [];
    const state = await c.saveToLibrary(
      ['1', '2', '3'],
      () => false,
      (_p, id) => writes.push(id),
    );
    assert.equal(state.status, 'cancelled');
    assert.deepEqual(writes, ['1']);
    assert.deepEqual(
      state.goods.map((g) => g.status),
      ['done', 'stopped', 'stopped'],
    );
    assert.deepEqual(await fs.readdir(dir), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('资料库离线导出单件 Excel 和多件 ZIP，同名文件可逐件回读', async () => {
  const { exportProductFiles } = require('../dist-electron/electron/workbook-export');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'saved-products-export-'));
  try {
    const [p] = await parseWorkbook(path.resolve('resources/templates/商品资料示例.xlsx'), dir);
    const template = () => path.resolve('resources/templates/商品资料模板.xlsx');
    const read = async (bytes) => {
      const file = path.join(dir, 'read.xlsx');
      await fs.writeFile(file, bytes);
      return (await parseWorkbook(file))[0];
    };
    const a = { ...p, code: 'A/B' };
    const b = { ...p, code: 'A-B', title: '另一个示例' };
    const single = await read(await exportProductFiles([a], template, dir));
    assert.equal(single.code, a.code);
    const zip = await JSZip.loadAsync(await exportProductFiles([a, b], template, dir));
    assert.deepEqual(Object.keys(zip.files), ['01-A-B.xlsx', '02-A-B.xlsx']);
    for (const [index, name] of Object.keys(zip.files).entries()) {
      const back = await read(await zip.file(name).async('nodebuffer'));
      assert.equal(back.code, [a, b][index].code);
      assert.deepEqual(
        back.skus.map((s) => s.stock),
        p.skus.map((s) => s.stock),
      );
      assert.equal(back.images[back.main[0]].id, p.images[p.main[0]].id);
    }
    await assert.rejects(exportProductFiles([], template, dir), /50/);
    await assert.rejects(exportProductFiles(Array(51).fill(a), template, dir), /50/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
