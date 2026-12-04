import { useState } from 'react';
import { AlertCircle, CheckCircle2, Clipboard, FlaskConical, MinusCircle } from 'lucide-react';
import type { SandboxCheck, SandboxReport } from './types';

const STATUS_TEXT = { pass: '通过', fail: '失败', skip: '跳过' } as const;
const LEVEL_TEXT = { S: '安全/正确性', A: '功能', B: '体验' } as const;

function CheckRow({ check }: { check: SandboxCheck }) {
  const Icon = check.status === 'pass' ? CheckCircle2 : check.status === 'fail' ? AlertCircle : MinusCircle;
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

export function SandboxTest() {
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
              <button className="button primary" type="button" onClick={() => void run()} disabled={running}>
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
