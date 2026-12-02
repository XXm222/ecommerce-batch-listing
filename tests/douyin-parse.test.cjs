const test = require('node:test');
const assert = require('node:assert/strict');
const {
  deriveTireAttributes,
  parseTireSpec,
  sizeBucketFromSpec,
} = require('../dist-electron/electron/platforms/douyin-parse.js');

test('标题含 205/45R17 时反解宽度、扁平比、轮网、负荷和速度级别', () => {
  const title = '邓禄普 SPORT MAXX LUX 205/45R17 88W XL 防爆胎';
  const spec = parseTireSpec(title);
  assert.ok(spec);
  assert.equal(spec.width, '205');
  assert.equal(spec.aspect, '45');
  assert.equal(spec.rim, '17');
  assert.equal(spec.load, '88');
  assert.equal(spec.speed, 'W');
  assert.equal(spec.extraLoad, true);

  const attributes = deriveTireAttributes({ title });
  assert.equal(attributes['规格'], '205/45R17');
  assert.equal(attributes['扁平比'], '45');
  assert.equal(attributes['轮网直径'], '17');
  assert.equal(attributes['负荷指数'], '88');
  assert.equal(attributes['速度级别'], 'W');
  assert.equal(attributes['轮胎类型'], '防爆轮胎');
  assert.equal(sizeBucketFromSpec(title), '16-17寸');
});

test('规格串中的 RF 标记与防爆胎标题都能识别', () => {
  const spec = parseTireSpec('型号:205/55R16 91V RF');
  assert.ok(spec);
  assert.equal(spec.extraLoad, true);
  assert.equal(
    deriveTireAttributes({
      title: '邓禄普防爆胎',
      skus: [{ spec: '型号:205/55R16 91V RF' }],
    })['轮胎类型'],
    '防爆轮胎',
  );
});

test('纯中文且无尺寸时不猜轮胎属性', () => {
  assert.deepEqual(
    deriveTireAttributes({
      title: '邓禄普高性能汽车轮胎',
      skus: [{ spec: '型号:SPORT MAXX LUX' }],
    }),
    {},
  );
});
