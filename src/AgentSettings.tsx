import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  LoaderCircle,
  PauseCircle,
  Radar,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Modal } from './components';
import { platformMeta } from './platforms';
import type {
  AgentConfig,
  AgentConfigInput,
  CategoryRecipeDetail,
  CategoryRecipeStatus,
  CategoryRecipeSummary,
  ProbedModelInfo,
} from './types';
const editable = (c: AgentConfig): AgentConfigInput => ({
  baseUrl: c.baseUrl,
  model: c.model,
  apiKey: '',
  autoAdaptNewCategory: c.autoAdaptNewCategory ?? true,
  autoActivateVerified: c.autoActivateVerified ?? false,
  autoDiagnose: false,
  autoReadPage: false,
  autoRecover: false,
});

const STATUS_META: Record<CategoryRecipeStatus, { label: string; cls: string }> = {
  candidate: { label: '候选规则', cls: 'candidate' },
  verified: { label: '验证通过', cls: 'verified' },
  active: { label: '正式启用', cls: 'ok' },
};

export function AgentSettings({ onClose }: { onClose: () => void }) {
  const [config, setConfig] = useState<AgentConfig>({ baseUrl: '', model: '', keySaved: false });
  const [input, setInput] = useState<AgentConfigInput>({
    baseUrl: '',
    model: '',
    apiKey: '',
    autoAdaptNewCategory: true,
    autoActivateVerified: false,
    autoDiagnose: false,
    autoReadPage: false,
    autoRecover: false,
  });
  const [recipes, setRecipes] = useState<CategoryRecipeSummary[]>([]);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, CategoryRecipeDetail>>({});
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [visible, setVisible] = useState(false);
  const [probedModels, setProbedModels] = useState<ProbedModelInfo[]>([]);
  const [probeFilter, setProbeFilter] = useState('');
  const [fieldError, setFieldError] = useState<'baseUrl' | 'model' | 'apiKey' | null>(null);
  const addressRef = useRef<HTMLInputElement>(null),
    modelRef = useRef<HTMLInputElement>(null),
    keyRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (error && !busy && fieldError)
      ({ baseUrl: addressRef, model: modelRef, apiKey: keyRef })[fieldError].current?.focus();
  }, [error, busy, fieldError]);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      window.desktop.agentConfig(),
      window.desktop.categoryRecipesList().catch(() => [] as CategoryRecipeSummary[]),
    ])
      .then(([c, list]) => {
        if (alive) {
          setConfig(c);
          setInput(editable(c));
          setRecipes(list);
        }
      })
      .catch((e) => {
        if (alive) setError(e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const change = (value: Partial<AgentConfigInput>) => {
    setInput((v) => ({ ...v, ...value }));
    setMessage('');
    setError('');
    setFieldError(null);
  };
  const filteredProbedModels = useMemo(() => {
    const q = probeFilter.trim().toLowerCase();
    if (!q) return probedModels;
    return probedModels.filter((m) => m.id.toLowerCase().includes(q));
  }, [probedModels, probeFilter]);

  const perform = async (kind: 'save' | 'test' | 'probe') => {
    if (loading || busy) return;
    setBusy(kind);
    setError('');
    setMessage('');
    try {
      if (kind === 'save') {
        const c = await window.desktop.saveAgentConfig({
          ...input,
          autoDiagnose: false,
          autoReadPage: false,
          autoRecover: false,
        });
        setConfig(c);
        setInput(editable(c));
        setMessage(
          c.keySaved
            ? '设置已保存，API Key 已加密存入本机。遇到新类目时将先生成候选规则，草稿验证通过后再启用。'
            : '设置已保存；使用云端模型自动适配新类目还需要填写 API Key。',
        );
        setVisible(false);
      } else if (kind === 'probe') {
        const res = await window.desktop.probeAgentModels(input);
        setProbedModels(res.models);
        setProbeFilter('');
        setMessage(res.message);
      } else {
        const result = await window.desktop.testAgentConfig(input);
        setMessage(
          `模型已响应 · ${result.model} · ${(result.durationMs / 1000).toFixed(2)} 秒。请点击「保存设置」生效。`,
        );
      }
    } catch (e) {
      const m = (e as Error).message;
      setError(m);
      setFieldError(
        /地址|HTTPS/.test(m)
          ? 'baseUrl'
          : /API Key|认证/.test(m)
            ? 'apiKey'
            : /模型名称|模型名/.test(m)
              ? 'model'
              : null,
      );
    } finally {
      setBusy('');
    }
  };

  const handleToggleDetail = async (item: CategoryRecipeSummary) => {
    const key = `${item.platform}:${item.categoryKey}`;
    if (expandedKey === key) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(key);
    if (!details[key]) {
      try {
        const detail = await window.desktop.categoryRecipeDetail({
          platform: item.platform,
          categoryKey: item.categoryKey,
        });
        if (detail) setDetails((prev) => ({ ...prev, [key]: detail }));
      } catch (e) {
        setError((e as Error).message);
      }
    }
  };

  const handleSetStatus = async (item: CategoryRecipeSummary, status: 'verified' | 'active') => {
    if (busy) return;
    setBusy(`status:${item.platform}:${item.categoryKey}`);
    setError('');
    setMessage('');
    try {
      const list = await window.desktop.categoryRecipeSetStatus({
        platform: item.platform,
        categoryKey: item.categoryKey,
        status,
      });
      setRecipes(list);
      setDetails((prev) => {
        const next = { ...prev };
        delete next[`${item.platform}:${item.categoryKey}`];
        return next;
      });
      setMessage(
        status === 'active'
          ? `已正式启用「${item.categoryPath}」类目规则，后续同类目将零 AI 消耗直接执行。`
          : `已停用「${item.categoryPath}」类目规则（退回验证通过状态）。`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const handleImportRecipe = async () => {
    if (busy) return;
    setBusy('import');
    setError('');
    setMessage('');
    try {
      const res = await window.desktop.categoryRecipeImport();
      if (res) {
        setRecipes(res.list);
        setDetails({});
        setMessage(
          `已导入类目规则：${res.imported.categoryPath}（当前为「验证通过」，核对明细后点击「正式启用」即可生效）`,
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const handleExportRecipe = async (item: CategoryRecipeSummary) => {
    if (busy) return;
    setBusy(`export:${item.platform}:${item.categoryKey}`);
    setError('');
    setMessage('');
    try {
      const res = await window.desktop.categoryRecipeExport({
        platform: item.platform,
        categoryKey: item.categoryKey,
      });
      if (res) setMessage(`规则已导出到：${res.path}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const handleDeleteRecipe = async (item: CategoryRecipeSummary) => {
    if (busy) return;
    setBusy(`delete:${item.platform}:${item.categoryKey}`);
    setError('');
    setMessage('');
    try {
      const list = await window.desktop.categoryRecipeDelete({
        platform: item.platform,
        categoryKey: item.categoryKey,
      });
      setRecipes(list);
      const key = `${item.platform}:${item.categoryKey}`;
      if (expandedKey === key) setExpandedKey(null);
      setDetails((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setMessage(`已清除「${item.categoryPath}」的缓存规则，下次上架该类目时将重新学习。`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <Modal
      title="新类目自适配 Agent 设置"
      subtitle="三态流转：候选规则（不复用）→ 验证通过（草稿成功）→ 正式启用（后续同类目 0 Token 直接执行）。"
      onClose={onClose}
      busy={!!busy}
      footer={
        <>
          <span className="footer-note">密钥只用于你填写的模型接口（同时支持 AI 生图规划）</span>
          <div className="button-group">
            <button
              className="button"
              disabled={!!busy || loading}
              onClick={() => void perform('test')}
            >
              {busy === 'test' ? <LoaderCircle size={15} className="spin" /> : null}
              {busy === 'test' ? '正在验证…' : '验证连接'}
            </button>
            <button
              className="button primary"
              disabled={!!busy || loading}
              onClick={() => void perform('save')}
            >
              {busy === 'save' ? '正在保存…' : '保存设置'}
            </button>
          </div>
        </>
      }
    >
      <div className="modal-body agent-settings">
        {loading ? <p role="status">正在读取设置…</p> : null}
        <fieldset disabled={!!busy || loading}>
          <label>
            接口地址
            <input
              ref={addressRef}
              aria-invalid={fieldError === 'baseUrl'}
              aria-describedby={fieldError === 'baseUrl' ? 'agent-settings-error' : undefined}
              data-autofocus
              autoComplete="off"
              placeholder="https://你的模型接口/v1"
              value={input.baseUrl}
              onChange={(e) => change({ baseUrl: e.target.value })}
            />
            <small>
              支持 OpenAI 兼容接口（如 DeepSeek、通义千问、Kimi、本机 Ollama 等），会请求
              /chat/completions。
            </small>
          </label>
          <label>
            模型名称
            <div className="model-probe-input-row">
              <input
                ref={modelRef}
                aria-invalid={fieldError === 'model'}
                aria-describedby={fieldError === 'model' ? 'agent-settings-error' : undefined}
                autoComplete="off"
                placeholder="例如 deepseek-chat / qwen-plus"
                value={input.model}
                onChange={(e) => change({ model: e.target.value })}
              />
              <button
                type="button"
                className="button model-probe-btn"
                disabled={!!busy || loading}
                onClick={() => void perform('probe')}
                title="免费拉取当前接口可用模型列表（仅查 /models，不扣额度）"
              >
                {busy === 'probe' ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <Radar size={14} strokeWidth={1.75} />
                )}
                {busy === 'probe' ? '探测中…' : '探测模型'}
              </button>
            </div>
            <small>
              支持标准 JSON 输出的通用模型即可；带「识图」标签的可同时用于风格蒸馏与目录看图整理。
            </small>
          </label>
          {probedModels.length > 0 ? (
            <div className="model-probe-panel">
              <div className="model-probe-head">
                <div className="model-probe-search">
                  <Search size={13} strokeWidth={1.75} />
                  <input
                    type="text"
                    placeholder={`筛选模型（共 ${probedModels.length} 个，点击填入）`}
                    value={probeFilter}
                    onChange={(e) => setProbeFilter(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setProbedModels([])}
                  aria-label="收起模型列表"
                  title="收起"
                >
                  <X size={14} strokeWidth={1.75} />
                </button>
              </div>
              <div className="model-probe-list">
                {filteredProbedModels.slice(0, 60).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`model-probe-item ${input.model === m.id ? 'active' : ''}`}
                    onClick={() => {
                      change({ model: m.id });
                      setMessage(`已填入模型「${m.id}」，记得点「保存设置」`);
                    }}
                  >
                    <span className="model-probe-id">{m.id}</span>
                    <span className="model-probe-tags">
                      {m.vision ? <span className="model-probe-tag vision">识图</span> : null}
                      {m.recommended ? <span className="model-probe-tag">推荐</span> : null}
                    </span>
                  </button>
                ))}
                {filteredProbedModels.length === 0 ? (
                  <div className="model-probe-empty">没有匹配「{probeFilter}」的模型</div>
                ) : null}
              </div>
            </div>
          ) : null}
          <label>
            API Key
            <div className="agent-key">
              <input
                ref={keyRef}
                aria-invalid={fieldError === 'apiKey'}
                aria-describedby={fieldError === 'apiKey' ? 'agent-settings-error' : undefined}
                type={visible ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder={
                  config.keySaved
                    ? '留空保留已保存的密钥'
                    : '填写云端 API Key（本机 Ollama 可留空）'
                }
                value={input.apiKey}
                onChange={(e) => change({ apiKey: e.target.value, clearKey: false })}
              />
              <button
                className="icon-button"
                type="button"
                aria-label={visible ? '隐藏密钥' : '显示密钥'}
                aria-pressed={visible}
                onClick={() => setVisible((v) => !v)}
              >
                {visible ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            <small>
              {config.keySaved
                ? '已保存的密钥不会回显；更换接口地址时需要重新填写。'
                : '保存时使用 Mac / Windows 系统加密服务。'}
            </small>
          </label>
          {config.keySaved ? (
            <label className="agent-checkbox">
              <input
                type="checkbox"
                checked={!!input.clearKey}
                onChange={(e) => change({ clearKey: e.target.checked, apiKey: '' })}
              />
              删除已保存的 API Key
            </label>
          ) : null}

          <div className="agent-auto-settings">
            <h3>按需介入与启用策略</h3>
            <label className="agent-checkbox">
              <input
                type="checkbox"
                checked={input.autoAdaptNewCategory ?? true}
                onChange={(e) => change({ autoAdaptNewCategory: e.target.checked })}
              />
              遇到未适配新类目或平台属性改版时，自动调用 Agent 生成候选类目规则
            </label>
            <label className="agent-checkbox">
              <input
                type="checkbox"
                checked={input.autoActivateVerified ?? false}
                onChange={(e) => change({ autoActivateVerified: e.target.checked })}
              />
              首条草稿验证通过后自动「正式启用」（关闭时需人工核对规则明细后手动点击启用）
            </label>
            <small>
              候选规则在草稿未验证成功前绝不复用；合规敏感字段（3C/品牌/许可证等）和单品普通属性（颜色/材质/规格等）已硬拦截，不会写入类目通用默认值。
            </small>
          </div>
        </fieldset>

        <div className="agent-recipes">
          <div className="agent-recipes-head">
            <div>
              <h3>本地类目规则（{recipes.length}）</h3>
              <p>
                只有状态为「正式启用」的规则才会零 AI 复用；可展开核对明细后再启用，或导出/导入 JSON
                共享。
              </p>
            </div>
            <button
              className="button"
              type="button"
              disabled={!!busy || loading}
              onClick={() => void handleImportRecipe()}
            >
              <Upload size={14} strokeWidth={1.75} aria-hidden="true" />
              导入规则
            </button>
          </div>

          {recipes.length ? (
            <div className="agent-recipe-list">
              {recipes.map((item) => {
                const key = `${item.platform}:${item.categoryKey}`;
                const st = STATUS_META[item.status || (item.verified ? 'verified' : 'candidate')];
                const isExpanded = expandedKey === key;
                const detail = details[key];
                return (
                  <div className="agent-recipe-card" key={key}>
                    <div className="agent-recipe-row">
                      <div className="agent-recipe-info">
                        <div className="agent-recipe-title">
                          <span className="agent-recipe-platform">
                            {platformMeta(item.platform).label}
                          </span>
                          <strong>{item.categoryPath || item.categoryKey}</strong>
                          <span className={`agent-recipe-badge ${st.cls}`}>{st.label}</span>
                        </div>
                        <p className="agent-recipe-meta">
                          映射 {item.fieldAliasCount} · 同义词 {item.optionAliasCount} · 提取器{' '}
                          {item.extractorCount} · 保守默认值 {item.safeDefaultCount}
                          {item.manualRequired.length
                            ? ` · 需人工合规项：${item.manualRequired.slice(0, 4).join('、')}`
                            : ''}
                        </p>
                      </div>
                      <div className="agent-recipe-actions">
                        {item.status === 'verified' ? (
                          <button
                            className="button primary agent-recipe-status-btn"
                            type="button"
                            disabled={!!busy}
                            onClick={() => void handleSetStatus(item, 'active')}
                          >
                            <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                            正式启用
                          </button>
                        ) : item.status === 'active' ? (
                          <button
                            className="button agent-recipe-status-btn"
                            type="button"
                            disabled={!!busy}
                            onClick={() => void handleSetStatus(item, 'verified')}
                          >
                            <PauseCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                            停用
                          </button>
                        ) : (
                          <span
                            className="agent-recipe-pending-tip"
                            title="需先跑通一次真实草稿保存后才可启用"
                          >
                            待草稿验证
                          </span>
                        )}
                        <button
                          className="icon-button"
                          type="button"
                          title={isExpanded ? '收起明细' : '查看规则明细'}
                          aria-label={isExpanded ? '收起明细' : '查看规则明细'}
                          disabled={!!busy}
                          onClick={() => void handleToggleDetail(item)}
                        >
                          {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          title="导出 JSON 规则"
                          aria-label={`导出 ${item.categoryPath} 规则`}
                          disabled={!!busy}
                          onClick={() => void handleExportRecipe(item)}
                        >
                          <Download size={15} strokeWidth={1.75} />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          title="删除缓存（下次重新适配）"
                          aria-label={`删除 ${item.categoryPath} 规则`}
                          disabled={!!busy}
                          onClick={() => void handleDeleteRecipe(item)}
                        >
                          <Trash2 size={15} strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>

                    {isExpanded && detail ? (
                      <div className="agent-recipe-detail">
                        <div>
                          <strong>字段映射：</strong>
                          {Object.keys(detail.fieldAliases).length
                            ? Object.entries(detail.fieldAliases)
                                .map(([s, d]) => `${s} → ${d}`)
                                .join('；')
                            : '无'}
                        </div>
                        <div>
                          <strong>选项同义词：</strong>
                          {Object.keys(detail.optionAliases).length
                            ? Object.entries(detail.optionAliases)
                                .map(
                                  ([prop, map]) =>
                                    `${prop}(${Object.entries(map)
                                      .map(([k, v]) => `${k}→${v}`)
                                      .join(', ')})`,
                                )
                                .join('；')
                            : '无'}
                        </div>
                        <div>
                          <strong>正则提取：</strong>
                          {detail.extractors.length
                            ? detail.extractors
                                .map((e) => `${e.targetProp} ← /${e.regex}/`)
                                .join('；')
                            : '无'}
                        </div>
                        <div>
                          <strong>保守默认值：</strong>
                          {Object.keys(detail.safeDefaults).length
                            ? Object.entries(detail.safeDefaults)
                                .map(([k, v]) => `${k}=${v}`)
                                .join('；')
                            : '无'}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="agent-recipes-empty">
              暂无本地类目规则。保存新类目草稿时将先生成「候选规则」，验证通过后可在此核对并正式启用。
            </p>
          )}
        </div>

        <div className="agent-data-note">
          <strong>适配新类目时会发送哪些资料</strong>
          <p>
            仅发送目标类目的后台属性定义（名称、必填、下拉可选项）以及当前样本商品的标题、规格与已有属性。店铺账号密码、Cookie、图片文件及整个后台页面均不会发送。
          </p>
        </div>
        {error ? (
          <div className="error-message" role="alert" id="agent-settings-error">
            {error}
            {fieldError === 'baseUrl' ? (
              <p>请使用服务商提供的完整地址，例如 https://你的服务商/v1。</p>
            ) : null}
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
