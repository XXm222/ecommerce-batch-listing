import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clipboard,
  FilePlus2,
  FlaskConical,
  MinusCircle,
  Radio,
  ShieldAlert,
} from 'lucide-react';
import type { SandboxCheck, SandboxReport, Shop } from './types';

const STATUS_TEXT = { pass: '通过', fail: '失败', skip: '跳过' } as const;
const LEVEL_TEXT = { S: '安全/正确性', A: '功能', B: '体验' } as const;

function CheckRow({ check }: { check: SandboxCheck }) {
  const Icon =
    check.status === 'pass' ? CheckCircle2 : check.status === 'fail' ? AlertCircle : MinusCircle;
  return (
    <li className={`sandbox-item ${check.status}`}>
      <Icon size={16} aria-hidden="true" />
      <div className="sandbox-copy">
        <div className="sandbox-title">
          <strong>{check.id}</strong>
          <span>{check.title}</span>
          <span className={`sandbox-level ${check.level.toLowerCase()}`}>{LEVEL_TEXT[check.level]}</span>
          <span className={`sandbox-state ${check.status}`}>{STATUS_TEXT[check.status]}</span>
        </div>
        {check.detail ? <p>{check.detail}</p> : null}
        {check.evidence ? (
          <details>
            <summary>看证据</summary>
            <p className="quiet-note">{check.evidence}</p>
          </details>
        ) : null}
      </div>
    </li>
  );
}

export function SandboxTest({ shops }: { shops: Shop[] }) {
  const douyinShops = shops.filter((shop) => shop.platform === 'douyin');
  const [shopId, setShopId] = useState(douyinShops[0]?.id ?? '');
  const [live, setLive] = useState<SandboxCheck[]>([]);
  const [liveRunning, setLiveRunning] = useState(false);
  const [liveError, setLiveError] = useState('');
  const [guard, setGuard] = useState<SandboxCheck[]>([]);
  const [guardRunning, setGuardRunning] = useState(false);
  const [guardError, setGuardError] = useState('');
  const [draft, setDraft] = useState<SandboxCheck[]>([]);
  const [draftRunning, setDraftRunning] = useState(false);
  const [draftError, setDraftError] = useState('');
  const [report, setReport] = useState<SandboxReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const run = async () => {
    setRunning(true);
    setError('');
    setCopied(false);
    try {
      setReport(await window.desktop.runSandboxTests());
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setRunning(false);
    }
  };

  const runLive = async () => {
    if (!shopId) {
      setLiveError('先选一家抖店店铺');
      return;
    }
    setLiveRunning(true);
    setLiveError('');
    try {
      setLive(await window.desktop.runLiveReadCheck(shopId));
    } catch (e) {
      setLiveError((e as Error).message || String(e));
    } finally {
      setLiveRunning(false);
    }
  };

  const runGuard = async () => {
    if (!shopId) {
      setGuardError('先选一家抖店店铺');
      return;
    }
    setGuardRunning(true);
    setGuardError('');
    try {
      setGuard(await window.desktop.runIdentityGuardCheck(shopId));
    } catch (e) {
      setGuardError((e as Error).message || String(e));
    } finally {
      setGuardRunning(false);
    }
  };

  const runDraft = async () => {
    if (!shopId) {
      setDraftError('先选一家抖店店铺');
      return;
    }
    if (!window.confirm('这一步会真的在后台建一条「测试勿动」草稿，然后读回并删掉。\n\n继续？'))
      return;
    setDraftRunning(true);
    setDraftError('');
    try {
      setDraft(await window.desktop.runDraftLifecycleCheck(shopId));
    } catch (e) {
      setDraftError((e as Error).message || String(e));
    } finally {
      setDraftRunning(false);
    }
  };

  const copy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(await window.desktop.sandboxReportText(report));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      setError((e as Error).message || String(e));
    }
  };

  const failed = report?.checks.filter((check) => check.status === 'fail') ?? [];
  const passed = report?.checks.filter((check) => check.status === 'pass') ?? [];
  const skipped = report?.checks.filter((check) => check.status === 'skip') ?? [];

  return (
    <section className="settings sandbox" aria-label="隔离测试">
      <div className="section-head">
        <div>
          <h2>隔离测试</h2>
          <p>
            在临时目录里把离线部分跑一遍：模板能不能读、资料导出再导入会不会丢字段、属性表生成、资料库读写与单写入者锁、停止闸门、图片规则。
            <strong>不联网、不碰真实资料库、不读店铺密码</strong>，跑完临时目录自动删除。
          </p>
        </div>
      </div>

      <div className="settings-list">
        <article className="settings-card">
          <div className="settings-row">
            <div className="settings-copy">
              <h3>跑一次隔离测试</h3>
              <p className="quiet-note">
                需要登录态才能验的用例（真店只读、建草稿读回删除、串店防护）会明确标成「跳过」，不会假装通过。
              </p>
            </div>
            <div className="settings-actions">
              <button
                className="button primary"
                type="button"
                onClick={() => void run()}
                disabled={running}
              >
                <FlaskConical size={14} aria-hidden="true" />
                {running ? '正在检查…' : report ? '再跑一次' : '开始隔离测试'}
              </button>
              <button className="button" type="button" onClick={() => void copy()} disabled={!report}>
                <Clipboard size={14} aria-hidden="true" />
                {copied ? '已复制' : '复制报告'}
              </button>
            </div>
          </div>
        </article>

        <article className="settings-card">
          <div className="settings-row">
            <div className="settings-copy">
              <h3>真店只读校验（需要登录态）</h3>
              <p className="quiet-note">
                只打开抖店商品列表页，GET 两个只读接口（在售商品首页、店铺资质），核对当前登录的店铺编号是否就是记录里绑定的那家。
                <strong>不点任何按钮、不写后台数据</strong>；编号不一致会直接判失败，因为那就是串店。
              </p>
            </div>
            <div className="settings-actions">
              <select
                aria-label="选择要核对的抖店店铺"
                value={shopId}
                onChange={(e) => setShopId(e.target.value)}
                disabled={liveRunning || !douyinShops.length}
              >
                {douyinShops.length ? (
                  douyinShops.map((shop) => (
                    <option key={shop.id} value={shop.id}>
                      {shop.name}
                      {shop.douyinShopId ? `（${shop.douyinShopId}）` : '（未绑定编号）'}
                    </option>
                  ))
                ) : (
                  <option value="">还没有抖店店铺</option>
                )}
              </select>
              <button
                className="button"
                type="button"
                onClick={() => void runLive()}
                disabled={liveRunning || !shopId}
              >
                <Radio size={14} aria-hidden="true" />
                {liveRunning ? '正在读…' : '跑真店只读校验'}
              </button>
              <button
                className="button"
                type="button"
                onClick={() => void runDraft()}
                disabled={draftRunning || !shopId}
              >
                <FilePlus2 size={14} aria-hidden="true" />
                {draftRunning ? '正在建草稿…' : '跑真店建草稿→读回→删除'}
              </button>
              <button
                className="button"
                type="button"
                onClick={() => void runGuard()}
                disabled={guardRunning || !shopId}
              >
                <ShieldAlert size={14} aria-hidden="true" />
                {guardRunning ? '正在验证…' : '跑串店防护反向验证'}
              </button>
            </div>
          </div>
          {liveError ? <p className="sandbox-error">{liveError}</p> : null}
          {live.length ? (
            <ul className="sandbox-list">
              {live.map((check) => (
                <CheckRow key={check.id} check={check} />
              ))}
            </ul>
          ) : null}
          {guardError ? <p className="sandbox-error">{guardError}</p> : null}
          {guard.length ? (
            <ul className="sandbox-list">
              {guard.map((check) => (
                <CheckRow key={check.id} check={check} />
              ))}
            </ul>
          ) : null}
          {draftError ? <p className="sandbox-error">{draftError}</p> : null}
          {draft.length ? (
            <ul className="sandbox-list">
              {draft.map((check) => (
                <CheckRow key={check.id} check={check} />
              ))}
            </ul>
          ) : null}
        </article>
      </div>

      {error ? (
        <p className="sandbox-error" role="alert">
          {error}
        </p>
      ) : null}

      {report ? (
        <div className="sandbox-result">
          <p className={`sandbox-verdict ${report.verdict}`} role="status">
            {report.verdict === 'pass'
              ? `离线部分全部通过：${passed.length} 项通过，${skipped.length} 项待真店验证`
              : `有 ${failed.length} 项失败，建议先修完再谈上架`}
          </p>
          {failed.length ? (
            <>
              <h3 className="sandbox-group-title">失败（优先处理）</h3>
              <ul className="sandbox-list">
                {failed.map((check) => (
                  <CheckRow key={check.id} check={check} />
                ))}
              </ul>
            </>
          ) : null}
          {passed.length ? (
            <>
              <h3 className="sandbox-group-title">通过</h3>
              <ul className="sandbox-list">
                {passed.map((check) => (
                  <CheckRow key={check.id} check={check} />
                ))}
              </ul>
            </>
          ) : null}
          {skipped.length ? (
            <>
              <h3 className="sandbox-group-title">跳过（需要登录态）</h3>
              <ul className="sandbox-list">
                {skipped.map((check) => (
                  <CheckRow key={check.id} check={check} />
                ))}
              </ul>
            </>
          ) : null}
          <p className="quiet-note">
            开始 {new Date(report.startedAt).toLocaleString()} · 结束{' '}
            {new Date(report.finishedAt).toLocaleString()}
          </p>
        </div>
      ) : null}
    </section>
  );
}
