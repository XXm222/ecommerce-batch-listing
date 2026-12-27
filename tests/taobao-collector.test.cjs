const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TaobaoCollector,
  parseJsonOrJsonp,
  normalizeTaobaoImageUrl,
  normalizeTaobaoEditUrl,
  buildTaobaoEditCandidates,
  detectTaobaoEditPageError,
  extractTaobaoListFromJson,
  extractTaobaoItemFromJson,
  mergeTaobaoCollectedSkus,
} = require('../dist-electron/electron/platforms/taobao-collector');

test('parseJsonOrJsonp 能同时解析 JSON 和淘宝 mtop JSONP 响应', () => {
  assert.deepEqual(parseJsonOrJsonp('{"ok":true}'), { ok: true });
  assert.deepEqual(parseJsonOrJsonp('mtopjsonp12({"data":{"totalCount":42}});'), {
    data: { totalCount: 42 },
  });
  assert.equal(parseJsonOrJsonp('not-json'), null);
});

test('normalizeTaobaoImageUrl 补全协议并去除缩略图后缀', () => {
  assert.equal(
    normalizeTaobaoImageUrl('//img.alicdn.com/bao/uploaded/i1/demo.jpg_120x120q90_.webp'),
    'https://img.alicdn.com/bao/uploaded/i1/demo.jpg',
  );
  assert.equal(
    normalizeTaobaoImageUrl('https://img.alicdn.com/imgextra/a.png_80x80.jpg'),
    'https://img.alicdn.com/imgextra/a.png',
  );
});

test('extractTaobaoListFromJson 从千牛列表接口 JSON 中提取商品与总数', () => {
  const payload = parseJsonOrJsonp(
    'mtopjsonp3(' +
      JSON.stringify({
        data: {
          totalCount: 2,
          items: [
            {
              itemId: '7890123456',
              title: '赛轮轮胎 205/55R16 91V',
              price: '328.00',
              picUrl: '//img.alicdn.com/i1/a.jpg_120x120.jpg',
              editUrl: '//item.publish.taobao.com/sell/publish.htm?itemId=7890123456',
            },
            {
              numIid: 7890123457,
              itemName: '邓禄普轮胎 215/60R17',
              reservePrice: 458,
              img: 'https://img.alicdn.com/i2/b.jpg',
            },
          ],
        },
      }) +
      ')',
  );
  const res = extractTaobaoListFromJson(payload);
  assert.equal(res.total, 2);
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].goodsId, '7890123456');
  assert.equal(
    res.items[0].editUrl,
    'https://item.publish.taobao.com/sell/publish.htm?itemId=7890123456',
  );
  assert.equal(res.items[1].goodsId, '7890123457');
  assert.equal(res.items[1].price, '458');
});

test('extractTaobaoItemFromJson 从编辑页接口响应提取主图、详情图与 SKU', () => {
  const payload = {
    data: {
      itemId: '7890123456',
      title: '赛轮轮胎 205/55R16',
      outerId: 'SL-2055516',
      catName: '乘用车轮胎',
      brandName: '赛轮',
      price: '328',
      quantity: '80',
      mainImages: [{ url: '//img.alicdn.com/i1/main1.jpg_120x120q90_.webp' }],
      desc: '<p><img src="//img.alicdn.com/i1/detail1.jpg"/></p>',
      skuList: [
        {
          props: [{ text: '205/55R16 91V' }],
          skuPrice: '328',
          skuQuantity: '80',
          skuOuterId: 'SL-01',
        },
      ],
    },
  };
  const item = extractTaobaoItemFromJson(payload, '7890123456');
  assert.ok(item);
  assert.equal(item.title, '赛轮轮胎 205/55R16');
  assert.equal(item.brand, '赛轮');
  assert.deepEqual(item.main, ['https://img.alicdn.com/i1/main1.jpg']);
  assert.deepEqual(item.detail, ['https://img.alicdn.com/i1/detail1.jpg']);
  assert.equal(item.skus.length, 1);
  assert.equal(item.skus[0].code, 'SL-01');
  assert.equal(extractTaobaoItemFromJson(payload, '9999999999'), null);
});

test('extractTaobaoListFromJson 兼容千牛新版多层嵌套与对象包装字段', () => {
  const payload = {
    ret: ['SUCCESS::调用成功'],
    data: {
      page: {
        components: {
          table: {
            props: {
              pagination: { totalCount: '12' },
              dataSource: [
                {
                  item_id: '8881234567',
                  title: { text: '天猫测试女装连衣裙' },
                  price: { value: '199.00' },
                  picUrl: { src: '//img.alicdn.com/i2/dress.jpg_120x120q90_.webp' },
                  editLink: {
                    url: '//sell.publish.tmall.com/tmall/itemEdit.htm?itemId=8881234567',
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
  const res = extractTaobaoListFromJson(payload);
  assert.equal(res.total, 12);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].goodsId, '8881234567');
  assert.equal(res.items[0].title, '天猫测试女装连衣裙');
  assert.equal(res.items[0].price, '199.00');
  assert.equal(res.items[0].thumbnail, 'https://img.alicdn.com/i2/dress.jpg');
  assert.equal(
    res.items[0].editUrl,
    'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=8881234567',
  );
});

test('normalizeTaobaoEditUrl 放行淘宝与天猫编辑域名并拒绝非编辑链接', () => {
  assert.equal(
    normalizeTaobaoEditUrl('//item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330'),
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
  );
  assert.equal(
    normalizeTaobaoEditUrl('https://item.publish.taobao.com/sell/publish.htm?itemId=1106596544330'),
    'https://item.publish.taobao.com/sell/publish.htm?itemId=1106596544330',
  );
  assert.equal(
    normalizeTaobaoEditUrl(
      'https://upload.taobao.com/auction/publish/edit.htm?item_num_id=1106596544330',
    ),
    'https://upload.taobao.com/auction/publish/edit.htm?item_num_id=1106596544330',
  );
  assert.equal(
    normalizeTaobaoEditUrl(
      'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=1106596544330',
    ),
    'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=1106596544330',
  );
  assert.equal(normalizeTaobaoEditUrl('https://item.taobao.com/item.htm?id=1106596544330'), '');
  assert.equal(normalizeTaobaoEditUrl('https://sycm.taobao.com/cc/item?itemId=1106596544330'), '');
  assert.equal(
    normalizeTaobaoEditUrl('https://evil.example/sell/publish.htm?itemId=1106596544330'),
    '',
  );
  assert.equal(
    normalizeTaobaoEditUrl('http://item.upload.taobao.com/sell/v2/publish.htm?itemId=1'),
    '',
  );
});

test('buildTaobaoEditCandidates 优先保留淘宝真实编辑页且默认不硬跳天猫', () => {
  const fromCaptured = buildTaobaoEditCandidates('1106596544330', {
    editUrl: 'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
  });
  assert.equal(
    fromCaptured[0],
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
  );

  const defaultCandidates = buildTaobaoEditCandidates('1106596544330');
  assert.equal(
    defaultCandidates[0],
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
  );
  assert.equal(
    defaultCandidates[1],
    'https://item.publish.taobao.com/sell/publish.htm?itemId=1106596544330',
  );
  assert.equal(
    defaultCandidates[2],
    'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=1106596544330',
  );

  const tmallCandidates = buildTaobaoEditCandidates('1106596544330', { shopChannel: 'tmall' });
  assert.equal(
    tmallCandidates[0],
    'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=1106596544330',
  );
  assert.ok(
    tmallCandidates.includes(
      'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
    ),
  );

  const fromTemplate = buildTaobaoEditCandidates('1104371366396', {
    preferredEditUrl:
      'https://upload.taobao.com/auction/publish/edit.htm?item_num_id=1106596544330&catId=50012345',
  });
  assert.equal(
    fromTemplate[0],
    'https://upload.taobao.com/auction/publish/edit.htm?item_num_id=1104371366396',
  );
});

test('extractTaobaoListFromJson 能从操作按钮数组提取淘宝编辑链接并忽略商品详情页链接', () => {
  const payload = {
    data: {
      totalCount: 2,
      list: [
        {
          itemId: '1106596544330',
          title: '福字发财喜乐祝福语贴纸2027羊年新年快乐不干胶标签定制礼盒烘焙',
          price: '19.80',
          operations: [
            { text: '查看商品', url: 'https://item.taobao.com/item.htm?id=1106596544330' },
            {
              text: '编辑商品',
              url: '//item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
            },
          ],
        },
        {
          itemId: '1106277593730',
          title: '新年快乐祝福语贴纸定制喜乐纳福包装礼盒烘焙奶茶罐子不干胶标签',
          price: '18.00',
          editUrl: 'https://item.taobao.com/item.htm?id=1106277593730',
        },
      ],
    },
  };
  const res = extractTaobaoListFromJson(payload);
  assert.equal(res.items.length, 2);
  assert.equal(
    res.items[0].editUrl,
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
  );
  assert.equal(res.items[1].editUrl, '');
});

test('detectTaobaoEditPageError 识别天猫商品发布错误与类目未授权页面', () => {
  const tmallError =
    '天猫首页 Hi, srhui2011 退出 天猫商家 | 商家中心 商品发布错误 商品类目未授权，请重新选择类目。您可以点此重新编辑类目品牌。';
  assert.match(detectTaobaoEditPageError(tmallError), /商品发布错误|商品类目未授权/);
  assert.equal(detectTaobaoEditPageError('宝贝标题 类目 价格 库存 发布商品'), '');
});

test('readGoods 遇到天猫类目未授权错误页时自动回退到淘宝编辑页并记住店铺编辑入口', async () => {
  const collector = new TaobaoCollector(
    '/tmp',
    '/tmp/template.xlsx',
    async () => '',
    () => {},
    () => true,
  );
  collector.shop = { id: 'shop-tb', name: '见思文印', platform: 'taobao', account: 'srhui2011' };

  const visited = [];
  let currentUrl = '';
  collector.bridge = {
    async call() {
      return { requests: [] };
    },
    async navigate(url) {
      currentUrl = url;
      visited.push(url);
    },
    async eval(code) {
      if (code.includes('safeClose')) return 0;
      if (currentUrl.includes('sell.publish.tmall.com')) {
        return JSON.stringify({
          title: null,
          pageUrl: currentUrl,
          pageError: '商品发布错误：商品类目未授权',
        });
      }
      if (currentUrl.includes('item.upload.taobao.com')) {
        return JSON.stringify({
          title: '福字发财喜乐祝福语贴纸',
          price: '19.80',
          quantity: '100',
          category: '包装 > 不干胶标签',
          main: ['https://img.alicdn.com/i1/main1.jpg'],
          detail: [],
          threeToFour: [],
          whiteBg: [],
          skus: [],
          pageUrl: currentUrl,
          pageError: '',
        });
      }
      return JSON.stringify({ title: null, pageUrl: currentUrl, pageError: '' });
    },
    async wait(check, _timeout, message) {
      const value = await check();
      if (value) return value;
      throw new Error(message);
    },
  };
  collector.fetchImage = async (_url, name) => ({
    name,
    asset: { path: `/tmp/${name}`, hash: 'h1', width: 800, height: 800, size: 1024 },
  });

  // 1) 即便传入了错误的天猫编辑链接，检测到类目未授权后也应立即切到淘宝编辑页并成功采集
  const first = await collector.readGoods(
    {
      goodsId: '1106596544330',
      title: '福字发财喜乐祝福语贴纸',
      thumbnail: '',
      price: '19.80',
      editUrl: 'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=1106596544330',
    },
    '/tmp',
  );
  assert.equal(first.product.title, '福字发财喜乐祝福语贴纸');
  assert.deepEqual(visited, [
    'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=1106596544330',
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1106596544330',
  ]);

  // 2) 同一店铺第二件没有 editUrl 的商品，直接复用已验证成功的淘宝编辑页入口，不再访问天猫
  visited.length = 0;
  const second = await collector.readGoods(
    {
      goodsId: '1104371366396',
      title: '2027羊年卡通贴纸',
      thumbnail: '',
      price: '18.00',
    },
    '/tmp',
  );
  assert.equal(second.product.title, '福字发财喜乐祝福语贴纸');
  assert.deepEqual(visited, [
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=1104371366396',
  ]);
});

test('readGoods 天猫店铺在淘宝编辑页报错时自动回退到天猫编辑页', async () => {
  const collector = new TaobaoCollector(
    '/tmp',
    '/tmp/template.xlsx',
    async () => '',
    () => {},
    () => true,
  );
  collector.shop = { id: 'shop-tm', name: '某天猫旗舰店', platform: 'taobao', account: 'tm_admin' };

  const visited = [];
  let currentUrl = '';
  collector.bridge = {
    async call() {
      return { requests: [] };
    },
    async navigate(url) {
      currentUrl = url;
      visited.push(url);
    },
    async eval(code) {
      if (code.includes('safeClose')) return 0;
      if (currentUrl.includes('sell.publish.tmall.com')) {
        return JSON.stringify({
          title: '天猫旗舰商品',
          price: '299.00',
          quantity: '50',
          main: ['https://img.alicdn.com/i1/tm1.jpg'],
          detail: [],
          threeToFour: [],
          whiteBg: [],
          skus: [],
          pageUrl: currentUrl,
          pageError: '',
        });
      }
      return JSON.stringify({
        title: null,
        pageUrl: currentUrl,
        pageError: '无权限编辑',
      });
    },
    async wait(check, _timeout, message) {
      const value = await check();
      if (value) return value;
      throw new Error(message);
    },
  };
  collector.fetchImage = async (_url, name) => ({
    name,
    asset: { path: `/tmp/${name}`, hash: 'h2', width: 800, height: 800, size: 1024 },
  });

  const res = await collector.readGoods(
    { goodsId: '8881234567', title: '天猫旗舰商品', thumbnail: '', price: '299.00' },
    '/tmp',
  );
  assert.equal(res.product.title, '天猫旗舰商品');
  assert.deepEqual(visited, [
    'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=8881234567',
    'https://item.publish.taobao.com/sell/publish.htm?itemId=8881234567',
    'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=8881234567',
  ]);
});

test('readGoods 浏览器断连等非超时异常不会吞掉重试，全部失败时带出错误页原因', async () => {
  const collector = new TaobaoCollector(
    '/tmp',
    '/tmp/template.xlsx',
    async () => '',
    () => {},
    () => true,
  );
  collector.shop = { id: 'shop-err', name: '测试店', platform: 'taobao', account: 'u1' };

  const visited = [];
  collector.bridge = {
    async call() {
      return { requests: [] };
    },
    async navigate(url) {
      visited.push(url);
    },
    async eval() {
      return JSON.stringify({ title: null, pageError: '商品发布错误：商品类目未授权' });
    },
    async wait() {
      throw new Error('浏览器连接已断开');
    },
  };

  await assert.rejects(
    () =>
      collector.readGoods(
        { goodsId: '1106596544330', title: '测试', thumbnail: '', price: '10' },
        '/tmp',
      ),
    /浏览器连接已断开/,
  );
  assert.equal(visited.length, 1);

  visited.length = 0;
  collector.bridge.wait = async (check) => await check();
  await assert.rejects(
    () =>
      collector.readGoods(
        { goodsId: '1106596544330', title: '测试', thumbnail: '', price: '10' },
        '/tmp',
      ),
    /商品编辑页未加载（商品发布错误：商品类目未授权）/,
  );
  assert.equal(visited.length, 3);
});

test('mergeTaobaoCollectedSkus：虚拟滚动 DOM 只采到部分 SKU 时优先采用更全的接口 SKU 并互补字段 (#17)', () => {
  const domSkus = [
    { props: ['黑色', 'M'], price: '99', qty: '10' },
    { props: ['黑色', 'L'], price: '99', qty: '12' },
  ];
  const netSkus = [
    { props: ['黑色', 'M'], price: '', qty: '', code: 'BK-M' },
    { props: ['黑色', 'L'], price: '99', qty: '0', code: 'BK-L' },
    { props: ['白色', 'M'], price: '109', qty: '8', code: 'WH-M' },
    { props: ['白色', 'L'], price: '109', qty: '5', code: 'WH-L' },
  ];
  const merged = mergeTaobaoCollectedSkus(domSkus, netSkus);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged[0], { props: ['黑色', 'M'], price: '99', qty: '10', code: 'BK-M' });
  // 接口里合法的 0 库存不被覆写
  assert.deepEqual(merged[1], { props: ['黑色', 'L'], price: '99', qty: '0', code: 'BK-L' });
  assert.deepEqual(merged[3], { props: ['白色', 'L'], price: '109', qty: '5', code: 'WH-L' });
});
