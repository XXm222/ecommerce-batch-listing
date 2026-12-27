import { useEffect, useState } from 'react';
import { Check, ChevronDown, Copy, Download, LoaderCircle, Send, ShieldCheck } from 'lucide-react';
import { Modal } from './components';
import type { DiagnosticBundle, PlatformId } from './types';

export function DiagnosticReportModal({
  taskId,
  platform,
  categoryPath,
  onClose,
}: {
  taskId?: string;
  platform?: PlatformId;
  categoryPath?: string;
  onClose: () => void;
}) {
  const [bundle, setBundle] = useState<DiagnosticBundle | null>(null);
  const [endpointUrl, setEndpointUrl] = useState('');
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [userNote, setUserNote] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'upload' | 'export' | ''>('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all([
      window.desktop.diagnosticBuild({ taskId, platform, categoryPath }),
      window.desktop.diagnosticConfigGet(),
    ])
      .then(([b, cfg]) => {
        if (!alive) return;
        setBundle(b);
        setEndpointUrl(cfg.endpointUrl || '');
      })
      .catch((e) => {
        if (alive) setError((e as Error).message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [taskId, platform, categoryPath]);

  const rebuildWithNote = async (): Promise<DiagnosticBundle> => {
    const next = await window.desktop.diagnosticBuild({
      taskId,
      platform,
      categoryPath,
      userNote: userNote.trim() || undefined,
    });
    setBundle(next);
    return next;
  };

  const handleExport = async () => {
    if (busy || loading) return;
    setBusy('export');
    setError('');
    setMessage('');
    try {
      const fresh = await rebuildWithNote();
      const res = await window.desktop.diagnosticExport(fresh);
      if (!res.canceled) {
        setMessage(`脱敏诊断包已导出至：${res.filePath || '下载目录'}`);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const handleUpload = async () => {
    if (busy || loading) return;
    if (!endpointUrl.trim()) {
      setShowUrlInput(true);
      setError(
        '尚未配置诊断日志接收地址，请在下方填写 HTTPS 上报地址，或直接点击「本地导出 JSON」',
      );
      return;
    }
    setBusy('upload');
    setError('');
    setMessage('');
    try {
      await window.desktop.diagnosticConfigSave({ endpointUrl: endpointUrl.trim() });
      const fresh = await rebuildWithNote();
      const res = await window.desktop.diagnosticUpload({
        bundle: fresh,
        endpointUrl: endpointUrl.trim(),
      });
      setMessage(res.message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const handleCopyJson = async () => {
    if (!bundle) return;
    try {
      const fresh = await rebuildWithNote();
      await navigator.clipboard.writeText(JSON.stringify(fresh, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('复制失败，请使用「本地导出 JSON」');
    }
  };

  const previewText = bundle ? JSON.stringify(bundle, null, 2) : '';

  return (
    <Modal
      title="脱敏诊断包（类目适配反馈）"
      subtitle="仅用于协助开发者统一适配新类目或新接口，绝不静默后台上传。"
      onClose={onClose}
      busy={!!busy}
      wide
      footer={
        <>
          <button
            type="button"
            className="button"
            disabled={!!busy || loading}
            onClick={() => void handleExport()}
          >
            {busy === 'export' ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <Download size={14} strokeWidth={1.75} />
            )}
            本地导出 JSON
          </button>
          <div className="button-group">
            <button
              type="button"
              className="button"
              disabled={!!busy || loading || !bundle}
              onClick={() => void handleCopyJson()}
            >
              {copied ? <Check size={14} /> : <Copy size={14} strokeWidth={1.75} />}
              {copied ? '已复制' : '复制内容'}
            </button>
            <button
              type="button"
              className="button primary"
              disabled={!!busy || loading}
              onClick={() => void handleUpload()}
            >
              {busy === 'upload' ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <Send size={14} strokeWidth={1.75} />
              )}
              {busy === 'upload' ? '正在上报…' : '一键上报给作者'}
            </button>
          </div>
        </>
      }
    >
      <div className="modal-body agent-settings">
        <div className="diag-privacy-banner">
          <ShieldCheck size={16} strokeWidth={1.75} />
          <div>
            <strong>白名单脱敏保护</strong>
            <p>
              仅包含软件版本、平台、类目路径、后台属性结构与脱敏错误码；
              <strong>绝不包含</strong>店铺账号、密码、Cookie、API Key、手机号或商品图片。
            </p>
          </div>
        </div>

        {loading ? <p role="status">正在生成脱敏诊断包…</p> : null}

        <label>
          补充说明（选填）
          <input
            type="text"
            placeholder="例如：拼多多男装短袖，后台出现新的尺码表必填弹窗"
            value={userNote}
            onChange={(e) => setUserNote(e.target.value)}
            maxLength={300}
          />
        </label>

        {showUrlInput || endpointUrl ? (
          <label>
            诊断日志接收地址（HTTPS）
            <input
              type="text"
              placeholder="https://你的接收接口/diagnostic"
              value={endpointUrl}
              onChange={(e) => {
                setEndpointUrl(e.target.value);
                setError('');
              }}
            />
            <small>保存后可一键 POST 脱敏 JSON 至该地址；不填也可直接「本地导出 JSON」。</small>
          </label>
        ) : (
          <div className="diag-url-hint">
            <span>未配置云端接收地址时可直接「本地导出 JSON」，或点右侧填写接收接口。</span>
            <button type="button" className="button" onClick={() => setShowUrlInput(true)}>
              配置上报地址
            </button>
          </div>
        )}

        {bundle ? (
          <div className="diag-preview-box">
            <button
              type="button"
              className="diag-preview-toggle"
              onClick={() => setPreviewOpen((v) => !v)}
              aria-expanded={previewOpen}
            >
              <span>
                明文预览即将上报的内容（约 {Math.max(1, Math.ceil(previewText.length / 1024))} KB ·{' '}
                {bundle.propertySpecs.length} 项类目属性）
              </span>
              <ChevronDown
                size={14}
                className={`settings-support-chevron ${previewOpen ? 'is-open' : ''}`}
              />
            </button>
            {previewOpen ? <pre className="diag-preview-pre">{previewText}</pre> : null}
          </div>
        ) : null}

        {error ? (
          <div className="error-message" role="alert">
            {error}
          </div>
        ) : null}
        {message ? (
          <p className="agent-feedback" role="status">
            {message}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
