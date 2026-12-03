import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Laptop, LoaderCircle, RefreshCw } from 'lucide-react';
import { Modal } from './components';
import type { EnvCheckItem, EnvCheckReport } from './types';

const STATUS_TEXT: Record<EnvCheckItem['status'], string> = {
  ok: '正常',
  warn: '注意',
  fail: '不满足',
};

function reportText(report: EnvCheckReport): string {
  const lines = report.items.map(
    (one) => `[${STATUS_TEXT[one.status]}] ${one.label}：${one.detail}${one.hint ? `（${one.hint}）` : ''}`,
  );
  return [`运行环境自检 · ${new Date(report.createdAt).toLocaleString()}`, ...lines].join('\n');
}

/**
 * 设置页里的「运行环境」卡片。
 *
 * 为什么要它：这套工具依赖本机 Windows 版本、屏幕缩放、磁盘、浏览器和
 * 127.0.0.1:10086 连接服务，任何一项不满足都表现为「任务跑到一半失败」，
 * 用户看不出来是环境问题。自检把判断前置，并给出可照做的处理建议。
 */
export function EnvCheckCard() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<EnvCheckReport | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const run = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setReport(await window.desktop.checkEnvironment());
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '自检失败，请重试');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (open && !report && !busy && !error) void run();
  }, [open, report, busy, error, run]);

  const verdict = report?.verdict;
  const summary = !report
    ? '还没自检'
    : verdict === 'ok'
      ? '这台电脑可以直接用'
      : verdict === 'warn'
        ? '能用，但有需要注意的地方'
        : '有项目不满足，任务会失败';

  return (
    <article className="settings-card">
      <div className="settings-row">
        <span className="settings-icon" aria-hidden="true">
          <Laptop size={16} />
        </span>
        <div className="settings-copy">
          <h3>运行环境</h3>
          <p className="quiet-note">系统版本、屏幕缩放、磁盘、浏览器与连接服务，一次看完。</p>
          {report ? (
            <p className={verdict === 'fail' ? '' : 'quiet-note'}>{summary}</p>
          ) : (
            <p className="quiet-note">{summary}</p>
          )}
        </div>
        <div className="settings-actions">
          <button className="button" onClick={() => setOpen(true)} type="button">
            <RefreshCw size={14} aria-hidden="true" />
            环境自检
          </button>
        </div>
      </div>

      {open ? (
        <Modal
          title="运行环境自检"
          subtitle="换电脑、换系统、换缩放后跑一遍，比任务失败后再排查快。"
          onClose={() => setOpen(false)}
          busy={busy}
          footer={
            <>
              <button
                className="button"
                onClick={() => void run()}
                disabled={busy}
                type="button"
              >
                <RefreshCw size={14} aria-hidden="true" />
                {busy ? '检测中…' : '重新检测'}
              </button>
              <button
                className="button"
                disabled={!report}
                onClick={async () => {
                  if (!report) return;
                  await navigator.clipboard.writeText(reportText(report));
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                }}
                type="button"
              >
                {copied ? '已复制' : '复制报告'}
              </button>
            </>
          }
        >
          {error ? <p className="env-check-error">{error}</p> : null}
          {busy && !report ? (
            <p className="quiet-note">
              <LoaderCircle size={14} aria-hidden="true" className="spin" /> 正在读取本机环境…
            </p>
          ) : null}
          {report ? (
            <ul className="env-check-list">
              {report.items.map((one) => (
                <li key={one.key} className={`env-check-item ${one.status}`}>
                  <span className="env-check-mark" aria-hidden="true">
                    {one.status === 'ok' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                  </span>
                  <div>
                    <p className="env-check-line">
                      <strong>{one.label}</strong>
                      <span className={`env-tag ${one.status}`}>{STATUS_TEXT[one.status]}</span>
                    </p>
                    <p className="quiet-note">{one.detail}</p>
                    {one.hint ? <p className="env-check-hint">{one.hint}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </Modal>
      ) : null}
    </article>
  );
}

/** 启动自检弹出用：主进程推来的报告直接展示，可重新检测或去修浏览器连接。 */
export function EnvCheckDialog({
  report,
  onClose,
  onBrowserSetup,
}: {
  report: EnvCheckReport;
  onClose: () => void;
  onBrowserSetup: () => void;
}) {
  const [current, setCurrent] = useState(report);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      setCurrent(await window.desktop.checkEnvironment());
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '自检失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const broken = current.items.some((one) => one.status !== 'ok');
  const browserProblem = current.items.some(
    (one) => one.key === 'bridge' && one.status !== 'ok',
  );

  return (
    <Modal
      title="这台电脑的运行环境要看一下"
      subtitle="首次安装和版本更新后会自动检查一次。下面标红的项目会直接导致采集和上架失败。"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button className="button" onClick={() => void run()} disabled={busy} type="button">
            <RefreshCw size={14} aria-hidden="true" />
            {busy ? '检测中…' : '重新检测'}
          </button>
          {browserProblem || broken ? (
            <button className="button" onClick={onBrowserSetup} type="button">
              修复浏览器连接
            </button>
          ) : null}
          <button
            className="button"
            onClick={async () => {
              await navigator.clipboard.writeText(reportText(current));
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
            type="button"
          >
            {copied ? '已复制' : '复制报告'}
          </button>
        </>
      }
    >
      {error ? <p className="env-check-error">{error}</p> : null}
      <ul className="env-check-list">
        {current.items.map((one) => (
          <li key={one.key} className={`env-check-item ${one.status}`}>
            <span className="env-check-mark" aria-hidden="true">
              {one.status === 'ok' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            </span>
            <div>
              <p className="env-check-line">
                <strong>{one.label}</strong>
                <span className={`env-tag ${one.status}`}>{STATUS_TEXT[one.status]}</span>
              </p>
              <p className="quiet-note">{one.detail}</p>
              {one.hint ? <p className="env-check-hint">{one.hint}</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
