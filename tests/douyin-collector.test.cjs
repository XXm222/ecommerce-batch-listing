const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { writeWorkbook, DouyinCollector } = require('../dist-electron/electron/douyin-collector.js');

async function tempFile(name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dy-collect-'));
  return path.join(dir, name);
}

test('导出的 Excel 是合法 xlsx：有工作簿、工作表与内联文本', async () => {
  const file = await tempFile('在售商品.xlsx');
  await writeWorkbook(
    [
      {
        name: '在售商品',
        widths: [22, 52],
        rows: [
          ['商品编号', '商品标题', '售价'],
          ['3768611606653698089', '玲珑轮胎 205/55R16 91V & <测试>', '659.00'],
          ['1234567890123456789', '带数字单元格', 92],
        ],
      },
    ],
    file,
  );
  const bytes = await fs.readFile(file);
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  assert.ok(names.includes('[Content_Types].xml'), '要有内容类型描述');
  assert.ok(names.includes('xl/workbook.xml'), '要有工作簿');
  assert.ok(names.includes('xl/worksheets/sheet1.xml'), '要有工作表');

  const workbook = await zip.file('xl/workbook.xml').async('string');
  assert.match(workbook, /name="在售商品"/);

  const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(sheet, /3768611606653698089/, '商品编号要写进去');
  assert.match(sheet, /&amp;/, 'XML 特殊字符要转义');
  assert.match(sheet, /1234567890123456789/, '超过 15 位的编号按文本写，避免 double 丢精度');
  assert.match(sheet, /<v>92<\/v>/);
});

test('抖店采集只出 Excel：saveToLibrary 明确拒绝', async () => {
  const collector = new DouyinCollector(
    async () => '',
    () => {},
    () => true,
  );
  await assert.rejects(() => collector.saveToLibrary(), /只支持导出 Excel/);
});

test('列表接口按上架时间倒序翻页，pageSize 用驼峰', async () => {
  const { fetchProductPage } = require('../dist-electron/electron/douyin-collector.js');
  const seen = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    seen.push(String(url));
    return {
      json: async () => ({
        code: 0,
        st: 0,
        total: 78,
        data: [
          {
            product_id: '3768611606653698089',
            name: '邓禄普 EC300+',
            discount_price: 65900,
            price_lower: 0,
            price_higher: 0,
            sell_num: 3,
            img: '',
            out_product_id: 'DL-EC300',
            first_cid: '1000007248',
          },
        ],
      }),
    };
  };
  try {
    const raw = JSON.parse(await fetchProductPage(2, 20));
    assert.equal(raw.code, 0);
    assert.equal(raw.total, 78);
    assert.equal(raw.rows[0].productId, '3768611606653698089');
    assert.equal(raw.rows[0].priceCents, 65900);
    assert.equal(raw.rows[0].outProductId, 'DL-EC300');
    const query = new URL(seen[0], 'https://fxg.jinritemai.com').searchParams;
    assert.equal(query.get('page'), '2');
    assert.equal(query.get('pageSize'), '20', '驼峰 pageSize，写成 page_size 后台会回 500');
    assert.equal(query.get('tab'), 'onSale');
    assert.equal(query.get('is_online'), '1');
    assert.equal(query.get('order_field'), 'audit_time');
    assert.equal(query.get('sort'), 'desc');
  } finally {
    global.fetch = original;
  }
});

test('图片后缀按 Content-Type 与 URL 兜底判断，协议相对地址补 https', () => {
  const { imageExtension, imageUrlOf } = require('../dist-electron/electron/douyin-collector.js');
  assert.equal(imageExtension('https://a/x.png'), 'png');
  assert.equal(imageExtension('https://a/x', 'image/webp; charset=utf-8'), 'webp');
  assert.equal(imageExtension('https://a/x.jpeg?v=2'), 'jpg');
  assert.equal(imageExtension('https://a/x', 'image/jpeg'), 'jpg');
  assert.equal(imageExtension('https://a/x.bin', 'application/octet-stream'), 'jpg');
  assert.equal(imageUrlOf('//p3-aio.ecombdimg.com/obj/a.jpg'), 'https://p3-aio.ecombdimg.com/obj/a.jpg');
  assert.equal(imageUrlOf('https://p3-aio.ecombdimg.com/obj/a.jpg'), 'https://p3-aio.ecombdimg.com/obj/a.jpg');
  assert.equal(imageUrlOf('data:image/png;base64,AAAA'), '');
  assert.equal(imageUrlOf(null), '');
});

test('轮辋直径从规格文案解析，解析不到就留空', () => {
  const { rimOf } = require('../dist-electron/electron/douyin-collector.js');
  assert.equal(rimOf('225/45R17'), '17英寸');
  assert.equal(rimOf('175/60R15 84H EC300+'), '15英寸');
  assert.equal(rimOf('195/65R16C 104/102T'), '16英寸');
  assert.equal(rimOf('13-15寸全系'), '');
  assert.equal(rimOf('EC300+ 售后专用链接'), '');
  assert.equal(rimOf(''), '');
});

test('多规格只认自己那条规格的轮辋，绝不回退标题', () => {
  const { rimForSku } = require('../dist-electron/electron/douyin-collector.js');
  // 自己带就用自己
  assert.equal(rimForSku('175/60R15 81H SP31', '玲珑轮胎 13-15寸', true), '15英寸');
  // 自己不带：多规格必须留空，否则所有 SKU 会写成同一个值
  assert.equal(rimForSku('普通花纹', '玲珑轮胎 225/45R17', true), '');
  // 单规格才允许回退标题
  assert.equal(rimForSku('普通花纹', '玲珑轮胎 225/45R17', false), '17英寸');
  assert.equal(rimForSku('', '', true), '');
});

test('只允许从已知图床下载，且必须 https', () => {
  const { isAllowedImageUrl } = require('../dist-electron/electron/douyin-collector.js');
  assert.equal(isAllowedImageUrl('https://p3-aio.ecombdimg.com/obj/a.jpg'), true);
  assert.equal(isAllowedImageUrl('//p9-aio.ecombdimg.com/obj/a.jpg'), true);
  assert.equal(isAllowedImageUrl('https://img.pddpic.com/a.png'), true);
  assert.equal(isAllowedImageUrl('http://p3-aio.ecombdimg.com/obj/a.jpg'), false);
  assert.equal(isAllowedImageUrl('https://p3-aio.ecombdimg.com.evil.com/a.jpg'), false);
  assert.equal(isAllowedImageUrl('https://127.0.0.1/a.jpg'), false);
  assert.equal(isAllowedImageUrl('file:///C:/a.jpg'), false);
  assert.equal(isAllowedImageUrl('data:image/png;base64,AAAA'), false);
  assert.equal(isAllowedImageUrl(''), false);
});
