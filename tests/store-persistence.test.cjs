const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { Store } = require('../dist-electron/electron/store');

const LOCK_BUSY = /本地数据正在被另一个商品运营台实例使用/;
const LOCK_FILE = 'workspace.lock';
const DB_FILE = 'workspace.sqlite';

async function withTempDir(prefix, fn) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await fn(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

function product(id, title) {
  return { id, code: `CODE-${id}`, title, skus: [], main: [], detail: [], images: {} };
}

/**
 * 只替换磁盘动作，其余全部委托给真实 fs：故障注入不改变生产代码的调用语义。
 * renameFails 用次数控制，alwaysFail 用来模拟持续占用。
 */
function makeIo() {
  const state = {
    renames: [],
    writes: [],
    renameFails: 0,
    alwaysFail: false,
    failCode: 'EPERM',
  };
  const io = new Proxy(fs, {
    get(target, prop) {
      if (prop === 'renameSync') {
        return (from, to) => {
          state.renames.push({ from, to });
          if (state.alwaysFail || state.renameFails > 0) {
            if (!state.alwaysFail) state.renameFails -= 1;
            const error = new Error(`${state.failCode}: injected rename failure`);
            error.code = state.failCode;
            throw error;
          }
          return fs.renameSync(from, to);
        };
      }
      if (prop === 'writeFileSync') {
        return (file, data, options) => {
          if (typeof file === 'string' && file.endsWith('.tmp')) state.writes.push(file);
          return fs.writeFileSync(file, data, options);
        };
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { io, state };
}

function tempLeftovers(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
}

test('偶发 EPERM 有界重试后保存成功，重开数据一致', async () => {
  await withTempDir('store-persist-retry-', async (dir) => {
    const { io, state } = makeIo();
    const db = await Store.open(dir, { fs: io });
    try {
      // 打开时的首次 flush 已成功落盘一次。
      assert.equal(state.renames.length, 1);
      state.renameFails = 1;
      db.saveProducts([product('p1', '第一次保存')]);
      // 同一份临时文件被重试，而不是重新导出另一个文件。
      assert.equal(state.renames.length, 3);
      assert.equal(state.renames[1].from, state.renames[2].from);
      assert.equal(state.renames[2].to, path.join(dir, DB_FILE));
      assert.equal(db.all('products')[0].title, '第一次保存');
    } finally {
      db.close();
    }
    const reopened = await Store.open(dir);
    try {
      assert.deepEqual(
        reopened.all('products').map((p) => [p.id, p.title]),
        [['p1', '第一次保存']],
      );
    } finally {
      reopened.close();
    }
  });
});

test('持续 EPERM：事务抛错、内存回滚到旧快照、磁盘原库仍可读', async () => {
  await withTempDir('store-persist-broken-', async (dir) => {
    const { io, state } = makeIo();
    const db = await Store.open(dir, { fs: io });
    const dbFile = path.join(dir, DB_FILE);
    try {
      db.saveProducts([product('p1', '旧数据')]);
      const before = fs.readFileSync(dbFile);
      state.alwaysFail = true;
      const startedAt = Date.now();
      assert.throws(
        () => db.saveProducts([product('p2', '新数据')]),
        (error) => error.code === 'EPERM',
      );
      assert.ok(Date.now() - startedAt >= 100, '临时占用错误应退避重试而不是立刻放弃');
      // 内存回滚：新数据不能留在内存里冒充已保存。
      assert.deepEqual(
        db.all('products').map((p) => p.id),
        ['p1'],
      );
      // 磁盘上一个字节都没变，原库完好。
      assert.deepEqual(fs.readFileSync(dbFile), before);
      assert.deepEqual(tempLeftovers(dir), [], '失败的本次临时文件必须清掉');
    } finally {
      db.close();
    }
    const reopened = await Store.open(dir);
    try {
      assert.deepEqual(
        reopened.all('products').map((p) => [p.id, p.title]),
        [['p1', '旧数据']],
      );
    } finally {
      reopened.close();
    }
  });
});

test('非临时错误立即失败，不重试', async () => {
  await withTempDir('store-persist-hard-error-', async (dir) => {
    const { io, state } = makeIo();
    const db = await Store.open(dir, { fs: io });
    try {
      state.failCode = 'EIO';
      state.renameFails = 99;
      const attemptsBefore = state.renames.length;
      assert.throws(
        () => db.saveProducts([product('p1', '写不进去')]),
        (error) => error.code === 'EIO',
      );
      assert.equal(state.renames.length - attemptsBefore, 1, '非临时错误只尝试一次');
      assert.deepEqual(db.all('products'), []);
      assert.deepEqual(tempLeftovers(dir), []);
    } finally {
      db.close();
    }
  });
});

test('每次 flush 的临时文件名唯一，失败后不残留本次临时文件', async () => {
  await withTempDir('store-persist-tmp-', async (dir) => {
    const { io, state } = makeIo();
    const db = await Store.open(dir, { fs: io });
    try {
      db.saveProducts([product('p1', '一')]);
      db.saveProducts([product('p2', '二')]);
      const names = state.writes.map((file) => path.basename(file));
      // 打开 1 次 + 两次保存。
      assert.equal(names.length, 3);
      assert.equal(new Set(names).size, names.length, '临时文件名必须互不相同');
      for (const name of names) {
        assert.match(name, /^workspace\.sqlite\.\d+\.[0-9a-f-]{36}\.tmp$/);
      }
      state.alwaysFail = true;
      assert.throws(() => db.saveProducts([product('p3', '三')]));
      const failedTmp = path.basename(state.writes[state.writes.length - 1]);
      assert.ok(!fs.existsSync(path.join(dir, failedTmp)), '失败这次创建的临时文件必须被删除');
      assert.deepEqual(tempLeftovers(dir), []);
    } finally {
      db.close();
    }
  });
});

test('单写入者锁：第二个实例被拒绝，关闭后释放且可重新打开', async () => {
  await withTempDir('store-lock-busy-', async (dir) => {
    const first = await Store.open(dir);
    const lockPath = path.join(dir, LOCK_FILE);
    try {
      assert.equal(fs.readFileSync(lockPath, 'utf8'), String(process.pid));
      await assert.rejects(Store.open(dir), LOCK_BUSY);
    } finally {
      first.close();
    }
    assert.equal(fs.existsSync(lockPath), false, 'close() 必须交还锁文件');
    const reopened = await Store.open(dir);
    reopened.close();
  });
});

test('另一个进程持锁时本进程被拒绝，进程被杀后残留锁可被接管', async () => {
  await withTempDir('store-lock-cross-', async (dir) => {
    const storePath = require.resolve('../dist-electron/electron/store.js');
    const script = [
      `const { Store } = require(${JSON.stringify(storePath)});`,
      `Store.open(${JSON.stringify(dir)}).then(`,
      `  () => { process.stdout.write('LOCKED\\n'); setInterval(() => {}, 1000); },`,
      `  (error) => { process.stderr.write(String(error && error.message)); process.exit(1); },`,
      `);`,
    ].join('\n');
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await new Promise((resolve, reject) => {
        let out = '';
        const timer = setTimeout(() => reject(new Error(`子进程未就绪：${out}`)), 15000);
        child.stdout.on('data', (chunk) => {
          out += chunk;
          if (out.includes('LOCKED')) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.once('error', reject);
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`子进程提前退出：${code}`));
        });
      });
      await assert.rejects(Store.open(dir), LOCK_BUSY);
    } finally {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    // 进程被强杀后锁文件还在，pid 已经退出：下一次启动必须能接管。
    const db = await Store.open(dir);
    db.close();
  });
});

test('打开过程失败不泄漏锁文件，也不留临时文件', async () => {
  await withTempDir('store-lock-failure-', async (dir) => {
    const { io, state } = makeIo();
    state.alwaysFail = true;
    await assert.rejects(Store.open(dir, { fs: io }), (error) => error.code === 'EPERM');
    assert.equal(fs.existsSync(path.join(dir, LOCK_FILE)), false);
    assert.deepEqual(tempLeftovers(dir), []);
    const db = await Store.open(dir);
    db.close();
  });
});

test('残留锁里的进程已退出时被接管，不会永久卡住启动', async () => {
  await withTempDir('store-lock-stale-', async (dir) => {
    const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    assert.ok(exited.pid > 0, '需要一个已经退出的进程号');
    const lockPath = path.join(dir, LOCK_FILE);
    fs.writeFileSync(lockPath, String(exited.pid));
    const db = await Store.open(dir);
    try {
      assert.equal(
        fs.readFileSync(lockPath, 'utf8'),
        String(process.pid),
        '接管后应写入自己的 pid',
      );
    } finally {
      db.close();
    }
    assert.equal(fs.existsSync(lockPath), false);
  });
});

test('锁文件刚创建但 pid 不可读时按占用处理，不抢锁', async () => {
  await withTempDir('store-lock-unreadable-', async (dir) => {
    const lockPath = path.join(dir, LOCK_FILE);
    fs.writeFileSync(lockPath, '');
    await assert.rejects(Store.open(dir), LOCK_BUSY);
    fs.unlinkSync(lockPath);
    const db = await Store.open(dir);
    db.close();
  });
});
