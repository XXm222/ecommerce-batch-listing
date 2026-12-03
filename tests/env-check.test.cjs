const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateEnvironment } = require('../dist-electron/electron/env-check.js');

/** 一份「一切正常」的基线，单条用例只改需要变化的那一项。 */
function baseline(overrides = {}) {
  return {
    platform: 'win32',
    arch: 'x64',
    is64: true,
    windowsBuild: 19045,
    windowsRelease: 'Windows 10 22H2',
    dpiScale: 1,
    screenWidth: 1920,
    screenHeight: 1080,
    userDataPath: 'C:/Users/a/AppData/Roaming/商品运营台',
    userDataWritable: true,
    diskFreeMb: 8192,
    longPathsEnabled: true,
    chrome: { path: 'C:/Program Files/Google/Chrome/Application/chrome.exe', major: 141 },
    bridge: { reachable: true, latencyMs: 8 },
    locale: 'zh-CN',
    ...overrides,
  };
}

const byKey = (report, key) => report.items.find((one) => one.key === key);

test('基线环境下判定为 ok', () => {
  const report = evaluateEnvironment(baseline());
  assert.equal(report.verdict, 'ok');
  assert.ok(report.items.length >= 8);
  assert.equal(byKey(report, 'platform').status, 'ok');
  assert.equal(byKey(report, 'bridge').status, 'ok');
  assert.match(report.createdAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('Windows 32 位进程与过旧版本都判 fail', () => {
  const report = evaluateEnvironment(
    baseline({ is64: false, windowsBuild: 17134, windowsRelease: 'Windows 10 1803' }),
  );
  assert.equal(report.verdict, 'fail');
  assert.equal(byKey(report, 'bits').status, 'fail');
  assert.equal(byKey(report, 'windows').status, 'fail');
  assert.ok(byKey(report, 'windows').hint);
});

test('Windows ARM 与旧一点点的系统只警告', () => {
  const report = evaluateEnvironment(
    baseline({ arch: 'arm64', windowsBuild: 17763, windowsRelease: 'Windows 10 1809' }),
  );
  assert.equal(report.verdict, 'warn');
  assert.equal(byKey(report, 'arch').status, 'warn');
  assert.equal(byKey(report, 'windows').status, 'warn');
});

test('缩放过高、分辨率过小都提示点不准', () => {
  const report = evaluateEnvironment(
    baseline({ dpiScale: 2, screenWidth: 1280, screenHeight: 720 }),
  );
  assert.equal(byKey(report, 'dpi').status, 'warn');
  assert.match(byKey(report, 'dpi').hint, /100%~150%/);
  // 1280x720 不算小屏（判定是 < 1280 或 < 720）
  assert.equal(byKey(report, 'screen').status, 'ok');
});

test('数据目录不可写是 fail，磁盘分档 2GB / 500MB', () => {
  const blocked = evaluateEnvironment(baseline({ userDataWritable: false }));
  assert.equal(byKey(blocked, 'userdata').status, 'fail');
  assert.equal(blocked.verdict, 'fail');

  assert.equal(byKey(evaluateEnvironment(baseline({ diskFreeMb: 900 })), 'disk').status, 'warn');
  assert.equal(byKey(evaluateEnvironment(baseline({ diskFreeMb: 200 })), 'disk').status, 'fail');
});

test('找不到浏览器只警告，连接服务不通是 fail', () => {
  const report = evaluateEnvironment(
    baseline({ chrome: null, bridge: { reachable: false } }),
  );
  assert.equal(byKey(report, 'browser').status, 'warn');
  assert.equal(byKey(report, 'bridge').status, 'fail');
  assert.match(byKey(report, 'bridge').hint, /10086/);
});

test('长路径未开启只在 Windows 上提示', () => {
  const win = evaluateEnvironment(baseline({ longPathsEnabled: false }));
  assert.equal(byKey(win, 'longpath').status, 'warn');
  const mac = evaluateEnvironment(baseline({ platform: 'darwin', arch: 'arm64' }));
  assert.equal(byKey(mac, 'longpath'), undefined);
  assert.equal(byKey(mac, 'windows'), undefined);
});

test('不支持的平台直接 fail', () => {
  const report = evaluateEnvironment(baseline({ platform: 'linux' }));
  assert.equal(byKey(report, 'platform').status, 'fail');
  assert.equal(report.verdict, 'fail');
});
