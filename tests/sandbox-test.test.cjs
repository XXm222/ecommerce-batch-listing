const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { runSandboxTests, sandboxReportText, sandboxProduct } = require(
  '../dist-electron/electron/sandbox-test.js',
);

test('隔离测试：离线部分全部通过，真店用例如实标成跳过', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-userdata-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const report = await runSandboxTests({ appRoot: root, userDataPath: userData });
  const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]));
  for (const id of ['T-ENV', 'T-TPL', 'T-XLSX', 'T-ATTR', 'T-STORE', 'T-GATE', 'T-IMG'])
    assert.equal(byId[id]?.status, 'pass', `${id} 应该通过：${byId[id]?.detail}`);
  assert.equal(report.verdict, 'pass');
  const skipped = report.checks.filter((check) => check.status === 'skip').map((check) => check.id);
  assert.deepEqual(skipped, ['E-READ', 'E-DRAFT', 'D-01']);
});

test('隔离测试报告能转成可直接贴进缺陷单的文本', () => {
  const text = sandboxReportText({
    startedAt: '2026-12-03T00:00:00.000Z',
    finishedAt: '2026-12-03T00:00:02.000Z',
    verdict: 'pass',
    checks: [
      { id: 'T-ENV', title: '运行环境', level: 'S', status: 'pass', detail: '正常' },
      { id: 'D-01', title: '串店防护', level: 'S', status: 'skip', detail: '需要真店' },
    ],
  });
  assert.match(text, /隔离测试：通过/);
  assert.match(text, /T-ENV 运行环境/);
  assert.match(text, /D-01 串店防护/);
});

test('隔离测试用的样例资料是抖店模板、单规格、可导出', () => {
  const product = sandboxProduct();
  assert.equal(product.templateFormat, '运营模板 v3');
  assert.equal(product.skus.length, 1);
  assert.equal(product.skus[0].code, 'SANDBOX-001-01');
});
