import initSqlJs, { type Database } from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Asset, Product, Shop, Task, TaskUpdate } from '../src/types';
import { normalizePlatform } from '../src/platforms';

/** flush 与单写入者锁真正用到的文件系统能力；测试可注入替身模拟磁盘故障。 */
export type StoreFileSystem = Pick<
  typeof fs,
  | 'mkdirSync'
  | 'existsSync'
  | 'readFileSync'
  | 'writeFileSync'
  | 'renameSync'
  | 'unlinkSync'
  | 'openSync'
  | 'writeSync'
  | 'closeSync'
  | 'statSync'
>;

export interface StoreOpenOptions {
  /** 仅测试注入用；生产调用方不传，默认 node:fs。 */
  fs?: StoreFileSystem;
}

export const WORKSPACE_LOCK_FILE = 'workspace.lock';
const LOCK_BUSY_MESSAGE = '本地数据正在被另一个商品运营台实例使用';
/** Windows 上索引/备份/杀毒软件短暂持有句柄时会返回这几个码，值得有界重试。 */
const RETRYABLE_WRITE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** 锁文件被创建但 pid 还没写进去（进程在两步之间崩溃）时，超过这个年龄才认定是残留。 */
const UNREADABLE_LOCK_STALE_MS = 10_000;

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** 同步 Store 事务没有可 await 的写入队列，只能有界阻塞等待；Atomics.wait 是同步睡眠。 */
function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class Store {
  private taskListeners = new Set<(task: TaskUpdate) => void>();
  private lockPath: string | undefined;
  private closed = false;
  private constructor(
    private db: Database,
    private file: string,
    private io: StoreFileSystem,
    lockPath: string,
  ) {
    this.lockPath = lockPath;
  }
  static async open(directory: string, options: StoreOpenOptions = {}) {
    const io = options.fs ?? fs;
    io.mkdirSync(directory, { recursive: true, mode: 0o700 });
    // 先占住单写入者锁，再碰数据库文件：两个实例同时导出 sql.js 会互相覆盖整个库。
    const lockPath = Store.acquireLock(directory, io);
    let db: Database | undefined;
    try {
      const SQL = await initSqlJs({
        wasmBinary: Uint8Array.from(io.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm')))
          .buffer,
      });
      const file = path.join(directory, 'workspace.sqlite');
      db = io.existsSync(file) ? new SQL.Database(io.readFileSync(file)) : new SQL.Database();
      db.run(
        'CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS shops (id TEXT PRIMARY KEY, account TEXT UNIQUE NOT NULL, json TEXT NOT NULL, secret TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, json TEXT NOT NULL); PRAGMA user_version = 1;',
      );
      db.run(
        'CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, json TEXT NOT NULL, secret TEXT NOT NULL);',
      );
      // 2.0：shops.account 曾经是 UNIQUE，导致「一个手机号两家抖店」根本存不进去。
      // 唯一性改由 ShopService 按平台规则判断（抖店按账号 + 店铺编号），这里把约束拆掉。
      const version = Number(db.exec('PRAGMA user_version')[0]?.values?.[0]?.[0] ?? 0);
      if (version < 2) {
        db.run('ALTER TABLE shops RENAME TO shops_v1;');
        db.run(
          'CREATE TABLE shops (id TEXT PRIMARY KEY, account TEXT NOT NULL, json TEXT NOT NULL, secret TEXT NOT NULL);',
        );
        db.run(
          'INSERT INTO shops (id, account, json, secret) SELECT id, account, json, secret FROM shops_v1;',
        );
        db.run('DROP TABLE shops_v1;');
        db.run('PRAGMA user_version = 2;');
      }
      const store = new Store(db, file, io, lockPath);
      store.flush();
      return store;
    } catch (error) {
      // 打开失败也必须把锁交还，否则下次启动会被自己的残留锁挡在门外。
      try {
        db?.close();
      } catch {
        /* 初始化阶段数据库可能只开了一半，关不掉也不影响交还锁。 */
      }
      try {
        Store.releaseLock(lockPath, io);
      } catch {
        /* 原始打开错误更重要；锁里的 pid 在进程退出后会被下次启动接管。 */
      }
      throw error;
    }
  }
  all<T>(table: 'products' | 'shops' | 'tasks' | 'assets'): T[] {
    const s = this.db.prepare(`SELECT json FROM ${table}`);
    const rows: T[] = [];
    try {
      while (s.step()) rows.push(JSON.parse(String(s.get()[0])) as T);
    } finally {
      s.free();
    }
    return rows;
  }
  secret(id: string) {
    const s = this.db.prepare('SELECT secret FROM shops WHERE id=?');
    try {
      s.bind([id]);
      return s.step() ? String(s.get()[0]) : '';
    } finally {
      s.free();
    }
  }
  setting<T>(id: string): { value: T; secret: string } | undefined {
    const s = this.db.prepare('SELECT json,secret FROM settings WHERE id=?');
    try {
      s.bind([id]);
      if (!s.step()) return;
      const row = s.get();
      return { value: JSON.parse(String(row[0])) as T, secret: String(row[1]) };
    } finally {
      s.free();
    }
  }
  saveSetting(id: string, value: unknown, secret: string) {
    this.transaction(() =>
      this.db.run(
        'INSERT INTO settings(id,json,secret) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json,secret=excluded.secret',
        [id, JSON.stringify(value), secret],
      ),
    );
  }
  transaction(fn: () => void) {
    const snapshot = this.db.export();
    this.db.run('BEGIN');
    try {
      fn();
      this.db.run('COMMIT');
      this.flush();
    } catch (error) {
      this.db.close();
      const ctor = this.db.constructor as new (data: Uint8Array) => Database;
      this.db = new ctor(snapshot);
      throw error;
    }
  }
  saveProducts(products: Product[], assets: Asset[] = []) {
    this.transaction(() => {
      this.writeAssets(assets);
      for (const p of products)
        this.db.run(
          'INSERT INTO products(id,code,json) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,json=excluded.json',
          [p.id, p.code, JSON.stringify(p)],
        );
    });
  }
  saveShop(shop: Shop, secret: string) {
    this.transaction(() =>
      this.db.run(
        'INSERT INTO shops(id,account,json,secret) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET account=excluded.account,json=excluded.json,secret=excluded.secret',
        [shop.id, shop.account, JSON.stringify(shop), secret],
      ),
    );
  }
  /**
   * 写入后台身份绑定。绑定只是核对用的元数据：不动账号，也不改 `updatedAt`，
   * 免得把正在采集或正在执行的店铺当成「资料被别人改过」。
   */
  bindShopIdentity(id: string, anchor: { mallId?: number; userId?: number }): Shop | undefined {
    const shop = this.all<Shop>('shops').find((s) => s.id === id);
    if (!shop || !anchor.mallId || !anchor.userId) return shop;
    if (shop.mallId === anchor.mallId && shop.userId === anchor.userId) return shop;
    const next: Shop = {
      ...shop,
      mallId: anchor.mallId,
      userId: anchor.userId,
      boundAt: new Date().toISOString(),
    };
    this.transaction(() =>
      this.db.run('UPDATE shops SET json=? WHERE id=?', [JSON.stringify(next), id]),
    );
    return next;
  }
  /**
   * 写入抖店店铺编号（来自 getSchema 的 context.shop_id）。
   * 一个手机号下可能有多家抖店，所以编号是「店铺」的唯一身份：
   * 同一个编号不允许挂在两条店铺记录上，否则任务会互相串。
   */
  bindDouyinShop(id: string, identity: { shopId: string; name?: string }): Shop | undefined {
    const shopId = String(identity.shopId || '').trim();
    if (!shopId) return this.all<Shop>('shops').find((s) => s.id === id);
    const shops = this.all<Shop>('shops');
    const owner = shops.find(
      (s) =>
        s.id !== id &&
        normalizePlatform(s.platform) === 'douyin' &&
        String(s.douyinShopId || '') === shopId,
    );
    if (owner)
      throw new Error(
        `这个抖店店铺编号 ${shopId} 已经绑定在「${owner.name}」（账号 ${owner.account}）上；如果是同一家店请直接编辑那条记录，不要重复添加。`,
      );
    const shop = shops.find((s) => s.id === id);
    if (!shop) throw new Error('店铺不存在，请刷新后重试');
    if (String(shop.douyinShopId || '') === shopId && shop.douyinBoundAt)
      return shop;
    const next: Shop = {
      ...shop,
      douyinShopId: shopId,
      douyinBoundAt: new Date().toISOString(),
    };
    this.transaction(() =>
      this.db.run('UPDATE shops SET json=? WHERE id=?', [JSON.stringify(next), id]),
    );
    return next;
  }
  /**
   * 删除店铺：只删这一条记录，不碰商品与执行记录
   * （执行记录里带店铺快照，删店后仍能看懂历史）。
   */
  deleteShop(id: string) {
    this.transaction(() => this.db.run('DELETE FROM shops WHERE id=?', [id]));
  }
  /** 记住这家店的到店安装模板：只动这一个字段，账号与绑定都不碰。 */
  bindInstallTemplate(shopId: string, template: { id: string; label: string }): Shop | undefined {
    const shop = this.all<Shop>('shops').find((s) => s.id === shopId);
    if (!shop) return undefined;
    if (shop.installTemplate?.id === template.id && shop.installTemplate?.label === template.label)
      return shop;
    const next: Shop = { ...shop, installTemplate: { id: template.id, label: template.label } };
    this.transaction(() =>
      this.db.run('UPDATE shops SET json=? WHERE id=?', [JSON.stringify(next), shopId]),
    );
    return next;
  }
  saveAssets(assets: Asset[]) {
    this.transaction(() => this.writeAssets(assets));
  }
  private writeAssets(assets: Asset[]) {
    for (const a of assets)
      this.db.run('INSERT OR IGNORE INTO assets(id,json) VALUES (?,?)', [a.id, JSON.stringify(a)]);
  }
  saveTasks(tasks: Task[]) {
    this.transaction(() => {
      for (const t of tasks)
        this.db.run('INSERT INTO tasks(id,json) VALUES (?,?)', [t.id, JSON.stringify(t)]);
    });
  }
  setTasksCleared(ids: string[], cleared: boolean) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 10000 ||
      ids.some((id) => typeof id !== 'string' || !id) ||
      new Set(ids).size !== ids.length
    )
      throw new Error('请选择有效的执行记录');
    const byId = new Map(this.all<Task>('tasks').map((t) => [t.id, t]));
    const tasks = ids.map((id) => {
      const t = byId.get(id);
      if (!t) throw new Error('执行记录已变化，请刷新后重试');
      return t;
    });
    if (tasks.some((t) => t.status === 'running' || t.agentDiagnosis?.status === 'running'))
      throw new Error('正在执行或诊断的记录不能清理，请先等待结束');
    const stamp = new Date().toISOString();
    const changed = tasks
      .filter((t) => Boolean(t.clearedAt) !== cleared)
      .map((t) => ({ ...t, clearedAt: cleared ? stamp : null, revision: (t.revision || 0) + 1 }));
    if (!changed.length) return;
    this.transaction(() => {
      for (const t of changed)
        this.db.run('UPDATE tasks SET json=? WHERE id=?', [JSON.stringify(t), t.id]);
    });
    for (const t of changed) this.emitTask(t);
  }
  onTaskChanged(listener: (task: TaskUpdate) => void) {
    this.taskListeners.add(listener);
    return () => this.taskListeners.delete(listener);
  }
  updateTask(task: Task) {
    const previous = task.revision;
    task.revision = (task.revision || 0) + 1;
    try {
      this.transaction(() =>
        this.db.run('UPDATE tasks SET json=? WHERE id=?', [JSON.stringify(task), task.id]),
      );
    } catch (error) {
      task.revision = previous;
      throw error;
    }
    this.emitTask(task);
  }
  private emitTask(task: Task) {
    const { productSnapshot, ...update } = task;
    for (const listener of this.taskListeners) {
      try {
        listener(structuredClone(update));
      } catch {
        /* Persisted task remains authoritative. */
      }
    }
  }
  private flush() {
    // sql.js 导出后需要替换整个文件；Windows 上索引/备份软件偶尔会短暂占用目标。
    // 每次写入使用独立临时文件，避免两个意外实例争用固定的 `.tmp` 名称。
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      this.io.writeFileSync(tmp, this.db.export(), { mode: 0o600, flag: 'wx' });
      let lastError: unknown;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          this.io.renameSync(tmp, this.file);
          return;
        } catch (error) {
          lastError = error;
          // 只有临时占用类错误重试；其他错误立即失败，别把真实故障拖成 4 次。
          if (!RETRYABLE_WRITE_CODES.has(String(errorCode(error)))) throw error;
          // 同步 Store 事务没有可 await 的写入队列；最多阻塞 150ms，避免把短暂句柄占用变成丢数据。
          if (attempt < 3) sleepSync(25 * (attempt + 1));
        }
      }
      throw lastError;
    } finally {
      // rename 成功后 tmp 已不存在；失败时只清理本次创建的临时文件，不触碰其他实例的文件。
      Store.removeTemporaryFile(tmp, this.io);
    }
  }
  /** 清理本次 flush 的临时文件；原始写入错误更重要，残留文件不冒充保存成功。 */
  private static removeTemporaryFile(tmp: string, io: StoreFileSystem) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        io.unlinkSync(tmp);
        return;
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') return;
        if (attempt === 2 || !RETRYABLE_WRITE_CODES.has(String(code))) return;
        sleepSync(20);
      }
    }
  }
  /** 抢占数据目录里的单写入者锁；锁里记 pid，进程已经退出的残留锁会被接管。 */
  private static acquireLock(directory: string, io: StoreFileSystem): string {
    const lockPath = path.join(directory, WORKSPACE_LOCK_FILE);
    // 另一个实例可能刚创建锁文件、还没写入 pid：给它一小段让路时间，别抢。
    const waitUntil = Date.now() + 200;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const fd = io.openSync(lockPath, 'wx', 0o600);
        try {
          io.writeSync(fd, String(process.pid));
        } finally {
          io.closeSync(fd);
        }
        return lockPath;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
        const owner = Store.lockOwner(lockPath, io);
        if (owner !== undefined) {
          if (owner === process.pid || Store.processAlive(owner))
            throw new Error(LOCK_BUSY_MESSAGE);
        } else if (Date.now() < waitUntil) {
          sleepSync(20);
          continue;
        } else if (!Store.lockLooksAbandoned(lockPath, io)) {
          throw new Error(LOCK_BUSY_MESSAGE);
        }
        // 持锁进程已经退出，或锁文件是崩溃残留：清掉后重试抢占。
        try {
          io.unlinkSync(lockPath);
        } catch (unlinkError) {
          if (errorCode(unlinkError) !== 'ENOENT') throw unlinkError;
        }
      }
    }
    throw new Error(LOCK_BUSY_MESSAGE);
  }
  private static lockOwner(lockPath: string, io: StoreFileSystem): number | undefined {
    try {
      const pid = Number(String(io.readFileSync(lockPath, 'utf8')).trim());
      return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
    } catch {
      return undefined;
    }
  }
  /** 锁内容不可读（多半是创建后没来得及写 pid 就崩了）：只有够老才当残留。 */
  private static lockLooksAbandoned(lockPath: string, io: StoreFileSystem): boolean {
    try {
      return Date.now() - io.statSync(lockPath).mtimeMs > UNREADABLE_LOCK_STALE_MS;
    } catch {
      // 文件已经消失（别的实例收尾），当作可以重试。
      return true;
    }
  }
  private static processAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM 说明进程还在，只是当前用户没权限给它发信号。
      return errorCode(error) === 'EPERM';
    }
  }
  private static releaseLock(lockPath: string, io: StoreFileSystem) {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        io.unlinkSync(lockPath);
        return;
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return;
        lastError = error;
        if (!RETRYABLE_WRITE_CODES.has(String(errorCode(error)))) throw error;
        if (attempt < 3) sleepSync(25 * (attempt + 1));
      }
    }
    // 交还失败必须让调用方知道，否则下次启动会以为还有实例在跑。
    throw lastError;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } finally {
      const lockPath = this.lockPath;
      this.lockPath = undefined;
      if (lockPath) Store.releaseLock(lockPath, this.io);
    }
  }
}
