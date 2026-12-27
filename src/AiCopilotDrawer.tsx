import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  Play,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { CopilotMarkdown } from './CopilotMarkdown';
import type {
  Asset,
  CopilotActionCard,
  CopilotAttachedAsset,
  CopilotChatMessage,
  CopilotMediaPreview,
  CopilotToolLog,
  PlatformId,
} from './types';

type UiMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolLogs?: CopilotToolLog[];
  actions?: CopilotActionCard[];
  mediaPreview?: CopilotMediaPreview;
  error?: boolean;
};

const QUICK_PROMPTS = [
  '帮我按店铺类目整理素材并一键存草稿（先看看我有哪些店铺）',
  '查看最近失败任务并排查原因（含是否掉进页面模式和各步耗时）',
  '查看已适配的类目档案，准备导出专属 Excel',
  '刚才的报错修不了，帮我准备脱敏诊断包',
];

export function AiCopilotDrawer({
  open,
  onClose,
  onOpenAgentSettings,
  onOpenDiagnostic,
  onRetryTask,
  onCreateAndStartDraft,
  onNotice,
}: {
  open: boolean;
  onClose: () => void;
  onOpenAgentSettings: () => void;
  onOpenDiagnostic: (ctx: {
    taskId?: string;
    platform?: PlatformId;
    categoryPath?: string;
  }) => void;
  onRetryTask: (taskId: string) => Promise<void>;
  onCreateAndStartDraft: (input: { productId: string; shopId: string }) => Promise<void>;
  onNotice: (text: string) => void;
}) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [attached, setAttached] = useState<(Asset & { role: 'main' | 'detail' })[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runningActionKey, setRunningActionKey] = useState('');
  const requestSeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  if (!open) return null;

  const handleDropFiles = async (files: FileList | null) => {
    if (!files?.length || busy) return;
    try {
      const resolved = await window.desktop.copilotResolveDroppedPaths(files);
      if (resolved.folders.length) {
        const folder = resolved.folders[0];
        setDraft((prev) => {
          const clean = prev.trim();
          return clean
            ? `${clean}\n素材文件夹路径：${folder}`
            : `帮我智能看图整理这个文件夹里的杂乱图片，自动分出主图/详情/SKU色图并按对应店铺类目建品：${folder}`;
        });
        onNotice(`已识别拖入文件夹：${folder}`);
      }
      if (resolved.imageAssets.length) {
        setAttached((prev) => {
          const next = [...prev];
          for (const a of resolved.imageAssets) {
            if (!next.some((x) => x.id === a.id)) {
              next.push({ ...a, role: a.height / Math.max(1, a.width) >= 1.5 ? 'detail' : 'main' });
            }
          }
          return next.slice(0, 15);
        });
        onNotice(`已附带 ${resolved.imageAssets.length} 张拖入图片`);
      }
      inputRef.current?.focus();
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    }
  };

  const handlePickFolder = async () => {
    if (busy) return;
    try {
      const folder = await window.desktop.copilotPickFolder();
      if (!folder) return;
      setDraft((prev) => {
        const clean = prev.trim();
        return clean
          ? `${clean}\n素材文件夹路径：${folder}`
          : `帮我智能看图整理这个文件夹里的杂乱图片，自动分出主图/详情/SKU色图并按对应店铺类目建品：${folder}`;
      });
      inputRef.current?.focus();
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    }
  };

  const handlePickImages = async (role: 'main' | 'detail') => {
    if (busy) return;
    try {
      const picked = await window.desktop.aiImagePickRefImages();
      if (!picked?.length) return;
      setAttached((prev) => {
        const next = [...prev];
        for (const a of picked) {
          if (!next.some((x) => x.id === a.id && x.role === role)) {
            next.push({ ...a, role });
          }
        }
        return next.slice(0, 15);
      });
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    }
  };

  const sendText = async (text: string) => {
    const clean = text.trim();
    if (!clean || busy) return;
    const currentAttached = [...attached];
    const attachTag = currentAttached.length
      ? `\n（已附带：主图 ${currentAttached.filter((a) => a.role === 'main').length} 张 / 详情图 ${currentAttached.filter((a) => a.role === 'detail').length} 张）`
      : '';
    const userMsg: UiMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: `${clean}${attachTag}`,
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setDraft('');
    setAttached([]);
    setBusy(true);
    const reqId = ++requestSeqRef.current;

    try {
      const apiMessages: CopilotChatMessage[] = nextHistory
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.content }));
      const attachedAssets: CopilotAttachedAsset[] = currentAttached.map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role,
      }));
      const res = await window.desktop.copilotChat({
        messages: apiMessages,
        ...(attachedAssets.length ? { attachedAssets } : {}),
      });
      if (requestSeqRef.current !== reqId) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          toolLogs: res.toolLogs,
          actions: res.actions,
          mediaPreview: res.mediaPreview,
        },
      ]);
    } catch (e) {
      if (requestSeqRef.current !== reqId) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          content: e instanceof Error ? e.message : String(e),
          error: true,
        },
      ]);
    } finally {
      if (requestSeqRef.current === reqId) setBusy(false);
    }
  };

  const cancelPending = () => {
    requestSeqRef.current += 1;
    setBusy(false);
    onNotice('已取消当前等待，可重新输入指令');
  };

  const runAction = async (card: CopilotActionCard, key: string) => {
    if (runningActionKey) return;
    setRunningActionKey(key);
    try {
      if (card.kind === 'open_agent_settings') {
        onOpenAgentSettings();
      } else if (card.kind === 'open_diagnostic') {
        onOpenDiagnostic({
          taskId: card.taskId,
          platform: card.platform,
          categoryPath: card.categoryPath,
        });
      } else if (card.kind === 'export_category_excel') {
        const res = await window.desktop.categoryExportTemplate(card.profileId);
        if (!res.canceled) {
          onNotice(`已导出「${card.categoryPath}」专属标准 Excel：${res.filePath || '下载目录'}`);
        }
      } else if (card.kind === 'retry_task') {
        await onRetryTask(card.taskId);
        onNotice(`已重新启动任务「${card.productCode}」存草稿`);
      } else if (card.kind === 'create_and_start_draft') {
        await onCreateAndStartDraft({ productId: card.productId, shopId: card.shopId });
        onNotice(`已开始将「${card.productCode}」推送至「${card.shopName}」保存草稿`);
      }
    } catch (e) {
      onNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningActionKey('');
    }
  };

  return (
    <aside
      className={`copilot-drawer copilot-docked ${dragOver ? 'dragover' : ''}`}
      role="complementary"
      aria-label="AI 运营助手"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void handleDropFiles(e.dataTransfer.files);
      }}
    >
      {dragOver ? (
        <div className="copilot-drop-overlay">
          <FolderOpen size={24} strokeWidth={1.75} />
          <strong>松手即可导入素材文件夹或商品图片</strong>
          <span>支持直接拖入杂乱图片文件夹，AI 自动看图分类排序</span>
        </div>
      ) : null}
      <header className="copilot-head">
        <div className="copilot-head-title">
          <span className="copilot-badge-icon">
            <Sparkles size={15} strokeWidth={1.75} />
          </span>
          <div>
            <strong>AI 运营助手</strong>
            <span>分屏副驾驶 · Ctrl+K 切换 · 可拖入文件夹</span>
          </div>
        </div>
        <div className="button-group">
          {messages.length > 0 ? (
            <button
              type="button"
              className="icon-button"
              title="清空对话"
              aria-label="清空对话"
              onClick={() => setMessages([])}
              disabled={busy}
            >
              <Trash2 size={15} strokeWidth={1.75} />
            </button>
          ) : null}
          <button
            type="button"
            className="icon-button"
            title="配置 Agent 模型"
            aria-label="配置 Agent 模型"
            onClick={onOpenAgentSettings}
          >
            <Settings2 size={15} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="关闭"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>
      </header>

      <div className="copilot-body" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="copilot-empty">
            <p className="copilot-empty-title">可以直接指挥我帮你排查或适配</p>
            <p className="copilot-empty-desc">
              我只能调用软件内置的安全工具：查失败原因、探测拼多多类目必填项、补齐本地商品属性、导出店铺专属
              Excel 或打包脱敏诊断日志。
            </p>
            <div className="copilot-quick-list">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="copilot-quick-chip"
                  onClick={() => void sendText(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`copilot-msg ${m.role} ${m.error ? 'error' : ''}`}>
              {m.toolLogs && m.toolLogs.length > 0 ? (
                <div className="copilot-tools">
                  {m.toolLogs.map((log, i) => (
                    <div
                      key={`${m.id}_t_${i}`}
                      className={`copilot-tool-pill ${log.ok ? 'ok' : 'fail'}`}
                    >
                      {log.ok ? (
                        <CheckCircle2 size={12} strokeWidth={2} />
                      ) : (
                        <ShieldAlert size={12} strokeWidth={2} />
                      )}
                      <strong>{log.label}</strong>
                      <span>{log.summary}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="copilot-bubble">
                {m.role === 'assistant' && !m.error ? (
                  <CopilotMarkdown content={m.content} />
                ) : (
                  m.content
                )}
              </div>

              {m.mediaPreview ? (
                <div className="copilot-media-card">
                  <div className="copilot-media-head">
                    <strong>{m.mediaPreview.title}</strong>
                    <span>{m.mediaPreview.usedVision ? '视觉看图排序' : '像素规则归类'}</span>
                  </div>
                  {m.mediaPreview.main.length > 0 ? (
                    <div className="copilot-media-group">
                      <span className="copilot-media-label">
                        主图（{m.mediaPreview.main.length} 张 · 第 1 张为首图）
                      </span>
                      <div className="copilot-media-strip">
                        {m.mediaPreview.main.map((img, idx) => (
                          <div key={`m_${idx}`} className="copilot-media-thumb">
                            <img src={img.url} alt={img.name} />
                            <em>{idx === 0 ? '首图' : `主${idx + 1}`}</em>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {m.mediaPreview.detail.length > 0 ? (
                    <div className="copilot-media-group">
                      <span className="copilot-media-label">
                        详情图（{m.mediaPreview.detail.length} 张）
                      </span>
                      <div className="copilot-media-strip">
                        {m.mediaPreview.detail.map((img, idx) => (
                          <div key={`d_${idx}`} className="copilot-media-thumb">
                            <img src={img.url} alt={img.name} />
                            <em>详{idx + 1}</em>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {m.mediaPreview.skuColors.length > 0 ? (
                    <div className="copilot-media-group">
                      <span className="copilot-media-label">
                        颜色 SKU 图（{m.mediaPreview.skuColors.length} 色）
                      </span>
                      <div className="copilot-media-strip">
                        {m.mediaPreview.skuColors.map((sc, idx) => (
                          <div key={`s_${idx}`} className="copilot-media-thumb">
                            <img src={sc.url} alt={sc.color} />
                            <em>{sc.color}</em>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {m.actions && m.actions.length > 0 ? (
                <div className="copilot-actions">
                  {m.actions.map((card, i) => {
                    const key = `${m.id}_a_${i}`;
                    const loadingThis = runningActionKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`button ${card.kind === 'retry_task' || card.kind === 'create_and_start_draft' || card.kind === 'export_category_excel' ? 'primary' : ''}`}
                        disabled={!!runningActionKey}
                        onClick={() => void runAction(card, key)}
                      >
                        {loadingThis ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : card.kind === 'export_category_excel' ? (
                          <Download size={13} strokeWidth={1.75} />
                        ) : card.kind === 'retry_task' || card.kind === 'create_and_start_draft' ? (
                          <Play size={13} strokeWidth={1.75} />
                        ) : card.kind === 'open_agent_settings' ? (
                          <Settings2 size={13} strokeWidth={1.75} />
                        ) : (
                          <Wrench size={13} strokeWidth={1.75} />
                        )}
                        {card.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ))
        )}

        {busy ? (
          <div className="copilot-msg assistant">
            <div className="copilot-bubble copilot-thinking">
              <LoaderCircle size={14} className="spin" />
              <span>正在调用内置工具分析…</span>
            </div>
          </div>
        ) : null}
      </div>

      <form
        className="copilot-composer-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          void sendText(draft);
        }}
      >
        <div className="copilot-attach-bar">
          <button
            type="button"
            className="copilot-attach-btn"
            disabled={busy}
            onClick={() => void handlePickFolder()}
            title="选择本地杂乱素材文件夹，由 AI 自动去重、看图分主图/详情/SKU图并建品"
          >
            <FolderOpen size={13} strokeWidth={1.75} />
            选素材文件夹
          </button>
          <button
            type="button"
            className="copilot-attach-btn"
            disabled={busy}
            onClick={() => void handlePickImages('main')}
            title="选择本地主图附带给 AI 助手建品"
          >
            <ImagePlus size={13} strokeWidth={1.75} />
            附带主图
          </button>
          <button
            type="button"
            className="copilot-attach-btn"
            disabled={busy}
            onClick={() => void handlePickImages('detail')}
            title="选择本地详情图附带给 AI 助手建品"
          >
            <ImagePlus size={13} strokeWidth={1.75} />
            附带详情图
          </button>
          {attached.length > 0 ? (
            <span className="copilot-attach-count">已选 {attached.length} 张</span>
          ) : null}
        </div>

        {attached.length > 0 ? (
          <div className="copilot-attach-list">
            {attached.map((a, idx) => (
              <span key={`${a.id}_${a.role}_${idx}`} className="copilot-attach-chip">
                <img src={a.url} alt={a.name} />
                <span>{a.role === 'main' ? '主' : '详'}</span>
                <button
                  type="button"
                  aria-label="移除图片"
                  onClick={() => setAttached((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div className="copilot-composer">
          <textarea
            ref={inputRef}
            rows={2}
            placeholder="粘贴产品素材/价格规格，或直接说：帮我按男装1号店羽绒服类目建品存草稿（Enter 发送）"
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendText(draft);
              }
            }}
          />
          {busy ? (
            <button
              type="button"
              className="button copilot-send-btn"
              onClick={cancelPending}
              aria-label="停止等待"
            >
              <X size={14} strokeWidth={1.75} />
              停止
            </button>
          ) : (
            <button
              type="submit"
              className="button primary copilot-send-btn"
              disabled={!draft.trim()}
              aria-label="发送"
            >
              <Send size={14} strokeWidth={1.75} />
              发送
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
