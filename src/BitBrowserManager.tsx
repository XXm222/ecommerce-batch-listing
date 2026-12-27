import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Globe,
  Link2,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Store,
  Unlink,
  X,
} from 'lucide-react';
import { Modal } from './components';
import {
  PLATFORM_ORDER,
  normalizePlatform,
  platformMeta,
  type PlatformId,
} from './platforms';
import type {
  BitBrowserListResult,
  BitBrowserProfileInfo,
  Shop,
  ShopBrowserProfile,
} from './types';

function maskAccountDisplay(account: string): string {
  const value = String(account || '').trim();
  if (!value) return '未填写登录账号';
  return value.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2');
}

function formatCheckTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function platformShortGlyph(platform: PlatformId): string {
  if (platform === 'pdd') return '拼';
  if (platform === 'taobao') return '淘';
  return '抖';
}

export type BitBrowserPickerModalProps = {
  title?: string;
  shopName: string;
  shopAccount?: string;
  platform: PlatformId;
  currentProfileId?: string;
  shops: Shop[];
  excludeShopId?: string;
  profiles: BitBrowserProfileInfo[];
  available: boolean;
  loading: boolean;
  errorMessage?: string;
  confirmLabel?: string;
  onRefresh: () => Promise<void> | void;
  onConfirm: (profile: BitBrowserProfileInfo) => Promise<void> | void;
  onClose: () => void;
};

export function BitBrowserPickerModal({
  title,
  shopName,
  shopAccount,
  platform,
  currentProfileId,
  shops,
  excludeShopId,
  profiles,
  available,
  loading,
  errorMessage,
  confirmLabel = '确认绑定',
  onRefresh,
  onConfirm,
  onClose,
}: BitBrowserPickerModalProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'unbound' | 'running'>('all');
  const [selectedId, setSelectedId] = useState(currentProfileId || '');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    setSelectedId(currentProfileId || '');
  }, [currentProfileId]);

  const boundByProfile = useMemo(() => {
    const map = new Map<string, Shop[]>();
    for (const shop of shops) {
      if (shop.browserProfile?.provider !== 'bitbrowser' || !shop.browserProfile.profileId) {
        continue;
      }
      const list = map.get(shop.browserProfile.profileId) || [];
      list.push(shop);
      map.set(shop.browserProfile.profileId, list);
    }
    return map;
  }, [shops]);

  const visibleProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles.filter((profile) => {
      const owners = boundByProfile.get(profile.id) || [];
      const samePlatformOther = owners.find(
        (s) => s.id !== excludeShopId && normalizePlatform(s.platform) === platform,
      );
      if (filter === 'unbound' && (owners.length > 0 || !profile.cdpSupported)) return false;
      if (filter === 'running' && !profile.running) return false;
      if (!q) return true;
      const haystack = [
        `#${profile.seq}`,
        `bit #${profile.seq}`,
        String(profile.seq),
        profile.name,
        profile.remark,
        profile.coreProduct,
        profile.debugPort || '',
        ...owners.map((s) => `${s.name} ${platformMeta(s.platform).label}`),
        samePlatformOther ? '已绑定' : '未绑定',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [profiles, boundByProfile, excludeShopId, platform, filter, search]);

  const pickedProfile = profiles.find((p) => p.id === selectedId);
  const pickedOwners = pickedProfile ? boundByProfile.get(pickedProfile.id) || [] : [];
  const pickedBlockedByOther = pickedOwners.find(
    (s) => s.id !== excludeShopId && normalizePlatform(s.platform) === platform,
  );
  const canConfirm = Boolean(
    pickedProfile && pickedProfile.cdpSupported && !pickedBlockedByOther && !submitting,
  );

  const handleConfirm = async () => {
    if (!pickedProfile || !canConfirm) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      await onConfirm(pickedProfile);
    } catch (err) {
      setSubmitError((err as Error).message || '绑定失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const meta = platformMeta(platform);

  return (
    <Modal
      title={title || `为「${shopName || '当前店铺'}」选择浏览器窗口`}
      className="bit-picker-modal"
      onClose={onClose}
      busy={submitting}
      footer={
        <>
          <span className="footer-note">
            {pickedProfile
              ? `已选 Bit #${pickedProfile.seq} · ${pickedProfile.name || '未命名窗口'}`
              : '仅支持 Chrome 内核窗口，同平台下每家店铺需独立窗口'}
          </span>
          <div className="button-group">
            <button type="button" className="button" onClick={onClose} disabled={submitting}>
              取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={!canConfirm}
              onClick={() => void handleConfirm()}
            >
              {submitting ? (
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
              ) : (
                <Link2 size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              {submitting ? '绑定中…' : confirmLabel}
            </button>
          </div>
        </>
      }
    >
      <div className="modal-body bit-picker-body">
        <div className="bit-picker-target">
          <span className={`platform-icon platform-${platform}`} aria-hidden="true">
            {platformShortGlyph(platform)}
          </span>
          <div className="bit-picker-target-copy">
            <div className="bit-picker-target-title">
              <strong>{shopName || '新建店铺'}</strong>
              <span className="bit-pill neutral">{meta.label}</span>
              {currentProfileId ? <span className="bit-pill ok">更换窗口</span> : null}
            </div>
            <p>{maskAccountDisplay(shopAccount || '')}</p>
          </div>
          <button
            type="button"
            className="button"
            disabled={loading || submitting}
            onClick={() => void onRefresh()}
          >
            <RefreshCw
              size={14}
              strokeWidth={1.75}
              className={loading ? 'spin' : undefined}
              aria-hidden="true"
            />
            {loading ? '刷新中…' : '刷新窗口'}
          </button>
        </div>

        <div className="bit-picker-toolbar">
          <label className="search bit-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              aria-label="搜索 BitBrowser 窗口"
              placeholder="搜索 Bit 编号、窗口名称、备注或已绑定店铺"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <button
                type="button"
                className="icon-button small"
                aria-label="清空搜索"
                onClick={() => setSearch('')}
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            ) : null}
          </label>
          <div className="bit-filter-pills" role="tablist" aria-label="窗口筛选">
            {(
              [
                ['all', `全部 ${profiles.length}`],
                [
                  'unbound',
                  `未绑定 ${profiles.filter((p) => p.cdpSupported && !(boundByProfile.get(p.id)?.length)).length}`,
                ],
                ['running', `运行中 ${profiles.filter((p) => p.running).length}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`bit-filter-pill ${filter === key ? 'active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {submitError ? (
          <div className="error-message" role="alert">
            {submitError}
          </div>
        ) : null}

        {!available && !loading ? (
          <div className="bit-picker-empty">
            <AlertCircle size={22} strokeWidth={1.65} />
            <strong>未能连接本机 BitBrowser 接口</strong>
            <p>{errorMessage || '请先启动比特浏览器客户端，再点右上角「刷新窗口」。'}</p>
          </div>
        ) : loading && !profiles.length ? (
          <div className="bit-picker-empty">
            <LoaderCircle size={22} className="spin" />
            <strong>正在读取本机 BitBrowser 窗口…</strong>
          </div>
        ) : visibleProfiles.length === 0 ? (
          <div className="bit-picker-empty">
            <Globe size={22} strokeWidth={1.6} />
            <strong>{profiles.length ? '没有匹配的窗口' : '本机暂无可用窗口'}</strong>
            <p>
              {profiles.length
                ? '试试清空搜索词或切换「全部」筛选'
                : '请先在比特浏览器客户端中新建 Chrome 内核窗口，然后刷新'}
            </p>
          </div>
        ) : (
          <div className="bit-picker-list" role="radiogroup" aria-label="本机 BitBrowser 窗口列表">
            {visibleProfiles.map((profile) => {
              const owners = boundByProfile.get(profile.id) || [];
              const isCurrent = profile.id === currentProfileId;
              const samePlatformOther = owners.find(
                (s) => s.id !== excludeShopId && normalizePlatform(s.platform) === platform,
              );
              const crossPlatformOwners = owners.filter(
                (s) => s.id !== excludeShopId && normalizePlatform(s.platform) !== platform,
              );
              const disabled = !profile.cdpSupported || Boolean(samePlatformOther);
              const checked = selectedId === profile.id;

              return (
                <button
                  key={profile.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={disabled}
                  className={`bit-picker-option ${checked ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                  onClick={() => {
                    if (!disabled) {
                      setSelectedId(profile.id);
                      setSubmitError('');
                    }
                  }}
                >
                  <span className={`bit-radio ${checked ? 'checked' : ''}`} aria-hidden="true">
                    {checked ? <Check size={11} strokeWidth={2.5} /> : null}
                  </span>
                  <span className="bit-seq-badge">Bit #{profile.seq}</span>
                  <div className="bit-option-copy">
                    <div className="bit-option-title">
                      <strong>{profile.name || '未命名窗口'}</strong>
                      {!profile.cdpSupported ? (
                        <span className="bit-pill warn">
                          {profile.coreProduct || '非 Chrome'} · 不支持 CDP
                        </span>
                      ) : null}
                    </div>
                    <p className="bit-option-remark">
                      {profile.remark || `Chrome ${profile.coreVersion || ''} 内核 · 无备注`}
                    </p>
                  </div>
                  <div className="bit-option-meta">
                    <span className={`bit-run-state ${profile.running ? 'on' : 'off'}`}>
                      <i aria-hidden="true" />
                      {profile.running
                        ? `运行中${profile.debugPort ? ` · :${profile.debugPort}` : ''}`
                        : '未启动'}
                    </span>
                    <span
                      className={`bit-bind-tag ${
                        isCurrent
                          ? 'current'
                          : samePlatformOther
                            ? 'occupied'
                            : crossPlatformOwners.length
                              ? 'cross'
                              : 'free'
                      }`}
                    >
                      {isCurrent
                        ? '当前已绑'
                        : samePlatformOther
                          ? `已绑：${samePlatformOther.name}`
                          : crossPlatformOwners.length
                            ? `他平台已绑：${crossPlatformOwners[0].name}`
                            : '未绑定'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

function BitBrowserApiModal({
  initialUrl,
  onSaved,
  onClose,
}: {
  initialUrl: string;
  onSaved: (res: BitBrowserListResult) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(initialUrl || 'http://127.0.0.1:54345');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (targetUrl: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await window.desktop.bitbrowserSaveConfig(targetUrl.trim());
      onSaved(res);
      onClose();
    } catch (err) {
      setError((err as Error).message || '保存失败，请检查地址格式');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="BitBrowser 本地接口设置"
      subtitle="仅允许本机回环 HTTP 地址（127.0.0.1 或 localhost），用于只读查询窗口与发起 CDP 连接"
      className="bit-api-modal"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => setUrl('http://127.0.0.1:54345')}
          >
            恢复默认端口 54345
          </button>
          <div className="button-group">
            <button type="button" className="button" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy || !url.trim()}
              onClick={() => void save(url)}
            >
              {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : null}
              {busy ? '检测并保存…' : '保存并检测'}
            </button>
          </div>
        </>
      }
    >
      <div className="modal-body bit-api-modal-body">
        {error ? (
          <div className="error-message" role="alert">
            {error}
          </div>
        ) : null}
        <label className="bit-api-field">
          <span>本地接口地址（Local API）</span>
          <input
            data-autofocus
            value={url}
            disabled={busy}
            placeholder="http://127.0.0.1:54345"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && url.trim() && !busy) {
                e.preventDefault();
                void save(url);
              }
            }}
          />
          <small>可在比特浏览器客户端「API」页面查看本机监听端口，默认 54345。</small>
        </label>
      </div>
    </Modal>
  );
}

export type BitBrowserManagerProps = {
  shops: Shop[];
  bitStatus: BitBrowserListResult | null;
  checking: boolean;
  disabled: boolean;
  onRefresh: () => Promise<void> | void;
  onBitStatusChanged: (next: BitBrowserListResult) => void;
  onBindShopBrowser: (shop: Shop, profile: ShopBrowserProfile | null) => Promise<void>;
  onAddShop: (platform: PlatformId) => void;
  onNotice: (message: string) => void;
};

export function BitBrowserManager({
  shops,
  bitStatus,
  checking,
  disabled,
  onRefresh,
  onBitStatusChanged,
  onBindShopBrowser,
  onAddShop,
  onNotice,
}: BitBrowserManagerProps) {
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformId>('all');
  const [windowSearch, setWindowSearch] = useState('');
  const [pickerShop, setPickerShop] = useState<Shop | null>(null);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [openingId, setOpeningId] = useState('');
  const [unbindingId, setUnbindingId] = useState('');

  useEffect(() => {
    void onRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const profiles = bitStatus?.profiles || [];
  const profileById = useMemo(
    () => new Map(profiles.map((p) => [p.id, p])),
    [profiles],
  );
  const shopsByProfileId = useMemo(() => {
    const map = new Map<string, Shop[]>();
    for (const shop of shops) {
      if (shop.browserProfile?.provider === 'bitbrowser' && shop.browserProfile.profileId) {
        const list = map.get(shop.browserProfile.profileId) || [];
        list.push(shop);
        map.set(shop.browserProfile.profileId, list);
      }
    }
    return map;
  }, [shops]);

  const runningCount = profiles.filter((p) => p.running).length;
  const boundShops = shops.filter(
    (s) => s.browserProfile?.provider === 'bitbrowser' && s.browserProfile.profileId,
  );
  const boundProfileCount = new Set(
    boundShops
      .map((s) => s.browserProfile?.profileId)
      .filter((id): id is string => Boolean(id && profileById.has(id))),
  ).size;

  const visibleShops = useMemo(() => {
    if (platformFilter === 'all') return shops;
    return shops.filter((s) => normalizePlatform(s.platform) === platformFilter);
  }, [shops, platformFilter]);

  const visibleProfiles = useMemo(() => {
    const q = windowSearch.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((profile) => {
      const owners = shopsByProfileId.get(profile.id) || [];
      const haystack = [
        `#${profile.seq}`,
        `bit #${profile.seq}`,
        String(profile.seq),
        profile.name,
        profile.remark,
        profile.debugPort || '',
        profile.coreProduct,
        ...owners.map((s) => `${s.name} ${platformMeta(s.platform).label}`),
        owners.length ? '已绑定' : '未绑定',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [profiles, shopsByProfileId, windowSearch]);

  const openProfile = async (profileId: string, label: string, apiUrl?: string) => {
    if (openingId) return;
    setOpeningId(profileId);
    try {
      await window.desktop.bitbrowserOpen(profileId, apiUrl);
      onNotice(`已打开比特窗口「${label}」`);
      await onRefresh();
    } catch (err) {
      onNotice((err as Error).message || '打开比特浏览器窗口失败');
    } finally {
      setOpeningId('');
    }
  };

  const unbindShop = async (shop: Shop) => {
    if (unbindingId || disabled) return;
    setUnbindingId(shop.id);
    try {
      await onBindShopBrowser(shop, null);
      onNotice(`已解绑「${shop.name}」的比特浏览器窗口，现回退为系统浏览器模式`);
    } catch (err) {
      onNotice((err as Error).message || '解绑失败，请重试');
    } finally {
      setUnbindingId('');
    }
  };

  const available = Boolean(bitStatus?.available);
  const apiUrl = bitStatus?.apiUrl || 'http://127.0.0.1:54345';
  const checkTime = formatCheckTime(bitStatus?.checkedAt);

  return (
    <section className="bit-manager-page" aria-label="比特浏览器管理">
      <div className="page-heading">
        <div>
          <h1>比特浏览器管理</h1>
          <p>
            把店铺绑定到本机 BitBrowser
            的独立窗口；窗口列表、运行状态与调试端口实时读取自本机本地接口。
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="button"
            disabled={checking}
            onClick={() => void onRefresh()}
          >
            <RefreshCw
              size={15}
              strokeWidth={1.75}
              className={checking ? 'spin' : undefined}
              aria-hidden="true"
            />
            {checking ? '刷新中…' : '刷新状态'}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={disabled}
            onClick={() => onAddShop(platformFilter === 'all' ? 'pdd' : platformFilter)}
          >
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            添加店铺
          </button>
        </div>
      </div>

      {/* 顶部接口状态与统计概览条 */}
      <article className="bit-status-banner">
        <div className="bit-status-left">
          <span
            className={`bit-status-icon ${checking ? 'wait' : available ? 'ok' : 'warn'}`}
            aria-hidden="true"
          >
            <Globe size={20} strokeWidth={1.75} />
          </span>
          <div className="bit-status-copy">
            <div className="bit-status-title">
              <strong>BitBrowser 本地接口</strong>
              <span
                className={`bit-status-pill ${checking ? 'info' : available ? 'ok' : 'warn'}`}
              >
                <i aria-hidden="true" />
                {checking ? '检测中' : available ? '已连接' : '未连接'}
              </span>
            </div>
            <p className="bit-status-meta">
              <code>{apiUrl}</code>
              {bitStatus?.latencyMs !== undefined ? ` · 响应 ${bitStatus.latencyMs} ms` : ''}
              {checkTime ? ` · ${checkTime} 检查` : ''}
              {!available && bitStatus?.message ? ` · ${bitStatus.message}` : ''}
            </p>
          </div>
        </div>

        <div className="bit-status-metrics" aria-label="窗口与绑定统计">
          <div className="bit-metric">
            <span>本机窗口</span>
            <strong>{profiles.length}</strong>
          </div>
          <div className="bit-metric">
            <span>运行中</span>
            <strong>{runningCount}</strong>
          </div>
          <div className="bit-metric">
            <span>已绑定店铺</span>
            <strong>
              {boundShops.length}
              <small> / {shops.length}</small>
            </strong>
          </div>
          <div className="bit-metric">
            <span>已绑定窗口</span>
            <strong>
              {boundProfileCount}
              <small> / {profiles.length}</small>
            </strong>
          </div>
        </div>

        <button
          type="button"
          className="button"
          onClick={() => setApiModalOpen(true)}
        >
          <Settings2 size={15} strokeWidth={1.75} aria-hidden="true" />
          接口设置
        </button>
      </article>

      {/* 主体左右双栏 */}
      <div className="bit-manager-grid">
        {/* 左栏：店铺与浏览器绑定 */}
        <section className="bit-panel" aria-label="店铺与浏览器绑定">
          <header className="bit-panel-head">
            <div>
              <h2>店铺与浏览器绑定</h2>
              <p>同平台下每家店铺绑定一个独立 Chrome 窗口，支持多店后台静默并发上新。</p>
            </div>
            <div className="bit-panel-head-right">
              <span className="bit-panel-count">
                已绑定 <strong>{boundShops.length}</strong> / {shops.length}
              </span>
              <button
                type="button"
                className="button"
                disabled={disabled}
                onClick={() => onAddShop(platformFilter === 'all' ? 'pdd' : platformFilter)}
              >
                <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
                添加店铺
              </button>
            </div>
          </header>

          {shops.length > 0 ? (
            <div className="bit-platform-tabs" role="tablist" aria-label="按平台筛选店铺">
              <button
                type="button"
                role="tab"
                aria-selected={platformFilter === 'all'}
                className={`bit-filter-pill ${platformFilter === 'all' ? 'active' : ''}`}
                onClick={() => setPlatformFilter('all')}
              >
                全部 {shops.length}
              </button>
              {PLATFORM_ORDER.map((id) => {
                const count = shops.filter((s) => normalizePlatform(s.platform) === id).length;
                if (!count) return null;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={platformFilter === id}
                    className={`bit-filter-pill ${platformFilter === id ? 'active' : ''}`}
                    onClick={() => setPlatformFilter(id)}
                  >
                    {platformMeta(id).label} {count}
                  </button>
                );
              })}
            </div>
          ) : null}

          {visibleShops.length > 0 ? (
            <div className="bit-shop-list">
              {visibleShops.map((shop) => {
                const pId = normalizePlatform(shop.platform);
                const meta = platformMeta(pId);
                const bound =
                  shop.browserProfile?.provider === 'bitbrowser' ? shop.browserProfile : undefined;
                const live = bound ? profileById.get(bound.profileId) : undefined;
                const seq = live?.seq ?? bound?.profileSeq;
                const winName = live?.name || bound?.profileName || '未命名窗口';
                const isOpening = bound ? openingId === bound.profileId : false;
                const isUnbinding = unbindingId === shop.id;

                return (
                  <article
                    key={shop.id}
                    className={`bit-shop-card ${bound ? 'is-bound' : 'is-unbound'}`}
                  >
                    <div className="bit-shop-card-top">
                      <span className={`platform-icon platform-${pId}`} aria-hidden="true">
                        {platformShortGlyph(pId)}
                      </span>
                      <div className="bit-shop-card-info">
                        <div className="bit-shop-card-title">
                          <strong>{shop.name}</strong>
                          <span className="bit-pill neutral">{meta.label}</span>
                          {bound ? (
                            <span className="bit-pill ok">
                              <Link2 size={11} strokeWidth={2} aria-hidden="true" />
                              已绑定
                            </span>
                          ) : (
                            <span className="bit-pill muted">未绑定比特窗口</span>
                          )}
                        </div>
                        <p className="bit-shop-account">{maskAccountDisplay(shop.account)}</p>
                      </div>
                    </div>

                    <div className="bit-shop-card-divider" />

                    {bound ? (
                      <div className="bit-shop-card-bottom">
                        <div className="bit-bound-window">
                          <span className="bit-seq-badge">
                            {seq !== undefined ? `Bit #${seq}` : 'Bit'}
                          </span>
                          <div className="bit-bound-window-copy">
                            <strong>{winName}</strong>
                            <span
                              className={`bit-run-state ${
                                live?.running ? 'on' : !available || live ? 'off' : 'warn'
                              }`}
                            >
                              <i aria-hidden="true" />
                              {live?.running
                                ? `窗口运行中${live.debugPort ? ` · 调试端口 ${live.debugPort}` : ''}`
                                : live
                                  ? '窗口未启动'
                                  : available
                                    ? '本机窗口列表中未找到该编号'
                                    : '等待连接 BitBrowser 检测状态'}
                            </span>
                          </div>
                        </div>
                        <div className="bit-shop-actions">
                          <button
                            type="button"
                            className="button bit-action-primary"
                            disabled={!available || isOpening || isUnbinding}
                            onClick={() =>
                              void openProfile(
                                bound.profileId,
                                seq !== undefined ? `Bit #${seq} ${winName}` : winName,
                                bound.apiUrl,
                              )
                            }
                          >
                            {isOpening ? (
                              <LoaderCircle size={13} className="spin" aria-hidden="true" />
                            ) : (
                              <Play size={13} strokeWidth={2} aria-hidden="true" />
                            )}
                            {isOpening ? '打开中…' : '打开浏览器'}
                          </button>
                          <button
                            type="button"
                            className="button"
                            disabled={disabled || isUnbinding}
                            onClick={() => setPickerShop(shop)}
                          >
                            <ArrowLeftRight size={13} strokeWidth={1.75} aria-hidden="true" />
                            更换绑定
                          </button>
                          <button
                            type="button"
                            className="button bit-action-unbind"
                            disabled={disabled || isUnbinding}
                            onClick={() => void unbindShop(shop)}
                          >
                            {isUnbinding ? (
                              <LoaderCircle size={13} className="spin" aria-hidden="true" />
                            ) : (
                              <Unlink size={13} strokeWidth={1.75} aria-hidden="true" />
                            )}
                            解绑
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bit-shop-card-bottom">
                        <span className="bit-unbound-hint">
                          尚未关联 BitBrowser 窗口，当前走系统浏览器扩展兼容模式
                        </span>
                        <div className="bit-shop-actions">
                          <button
                            type="button"
                            className="button primary"
                            disabled={disabled}
                            onClick={() => setPickerShop(shop)}
                          >
                            <Link2 size={13} strokeWidth={1.75} aria-hidden="true" />
                            选择窗口绑定
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="bit-empty-panel">
              <Store size={26} strokeWidth={1.5} />
              <h3>还没有店铺记录</h3>
              <p>先添加店铺，再为其绑定本机 BitBrowser 窗口，即可实现多店隔离与并发上新。</p>
              <button
                type="button"
                className="button primary"
                disabled={disabled}
                onClick={() => onAddShop('pdd')}
              >
                <Plus size={15} strokeWidth={1.75} />
                添加店铺
              </button>
            </div>
          )}

          <footer className="bit-panel-foot">
            已绑定比特窗口的店铺执行任务时免装浏览器扩展并支持多店并发；未绑定的店铺会自动走系统浏览器扩展兼容通道。
          </footer>
        </section>

        {/* 右栏：本机 BitBrowser 窗口池 */}
        <section className="bit-panel bit-window-pool" aria-label="本机 BitBrowser 窗口">
          <header className="bit-panel-head">
            <div>
              <h2>本机 BitBrowser 窗口</h2>
              <p>
                {available
                  ? `实时读取 · 共 ${profiles.length} 个，${runningCount} 个运行中`
                  : '未连接到本机比特浏览器客户端'}
              </p>
            </div>
          </header>

          <label className="search bit-search bit-pool-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              aria-label="搜索本机 BitBrowser 窗口"
              placeholder="搜索 Bit 编号、窗口名称、备注或已绑定店铺"
              value={windowSearch}
              onChange={(e) => setWindowSearch(e.target.value)}
            />
            {windowSearch ? (
              <button
                type="button"
                className="icon-button small"
                aria-label="清空搜索"
                onClick={() => setWindowSearch('')}
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            ) : null}
          </label>

          {!available && !checking ? (
            <div className="bit-empty-panel">
              <AlertCircle size={24} strokeWidth={1.6} />
              <h3>比特浏览器未启动或端口不一致</h3>
              <p>{bitStatus?.message || '请先启动比特浏览器客户端，或在右上角检查接口设置。'}</p>
              <div className="button-group">
                <button type="button" className="button" onClick={() => setApiModalOpen(true)}>
                  接口设置
                </button>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => void onRefresh()}
                >
                  重新检测
                </button>
              </div>
            </div>
          ) : visibleProfiles.length > 0 ? (
            <div className="bit-pool-list">
              {visibleProfiles.map((profile) => {
                const owners = shopsByProfileId.get(profile.id) || [];
                const isOpening = openingId === profile.id;
                return (
                  <div
                    key={profile.id}
                    className={`bit-pool-row ${owners.length ? 'is-bound' : ''} ${
                      !profile.cdpSupported ? 'is-unsupported' : ''
                    }`}
                  >
                    <span className="bit-seq-square">#{profile.seq}</span>
                    <div className="bit-pool-copy">
                      <div className="bit-pool-name">
                        <strong>{profile.name || '未命名窗口'}</strong>
                        {!profile.cdpSupported ? (
                          <span className="bit-pill warn">非 Chrome 核</span>
                        ) : null}
                      </div>
                      <p className="bit-pool-remark">
                        {profile.remark || `Chrome ${profile.coreVersion || ''} · 无备注`}
                      </p>
                    </div>
                    <div className="bit-pool-status">
                      <span className={`bit-run-state ${profile.running ? 'on' : 'off'}`}>
                        <i aria-hidden="true" />
                        {profile.running
                          ? `运行中${profile.debugPort ? ` · :${profile.debugPort}` : ''}`
                          : '未启动'}
                      </span>
                      <span className={`bit-bind-tag ${owners.length ? 'current' : 'free'}`}>
                        {owners.length
                          ? `已绑：${owners.map((s) => s.name).join('、')}`
                          : '未绑定'}
                      </span>
                    </div>
                    {profile.cdpSupported ? (
                      <button
                        type="button"
                        className="icon-button bit-pool-open"
                        title={`打开 Bit #${profile.seq}（${profile.name || '未命名窗口'}）`}
                        aria-label={`打开窗口 ${profile.name || profile.seq}`}
                        disabled={isOpening}
                        onClick={() =>
                          void openProfile(
                            profile.id,
                            `Bit #${profile.seq} ${profile.name || '未命名窗口'}`,
                          )
                        }
                      >
                        {isOpening ? (
                          <LoaderCircle size={14} className="spin" aria-hidden="true" />
                        ) : (
                          <Play size={13} strokeWidth={2} aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bit-empty-panel">
              <Globe size={24} strokeWidth={1.6} />
              <h3>{profiles.length ? '没有匹配的窗口' : '本机暂无比特窗口'}</h3>
              <p>
                {profiles.length
                  ? '试试换个关键词，例如编号、店铺名或备注片段'
                  : '在比特浏览器中新建 Chrome 内核窗口后，点击右上角「刷新状态」即可读取。'}
              </p>
            </div>
          )}

          <footer className="bit-panel-foot">
            窗口名称、备注（手机号已脱敏）、运行状态与调试端口来自 BitBrowser
            本地只读查询；页面不会自动打开、关闭或操作任何窗口，只有点击「打开浏览器」时才会调用一次打开接口。
          </footer>
        </section>
      </div>

      {pickerShop ? (
        <BitBrowserPickerModal
          title={`为「${pickerShop.name}」选择浏览器编号`}
          shopName={pickerShop.name}
          shopAccount={pickerShop.account}
          platform={normalizePlatform(pickerShop.platform)}
          currentProfileId={
            pickerShop.browserProfile?.provider === 'bitbrowser'
              ? pickerShop.browserProfile.profileId
              : undefined
          }
          shops={shops}
          excludeShopId={pickerShop.id}
          profiles={profiles}
          available={available}
          loading={checking}
          errorMessage={bitStatus?.message}
          onRefresh={onRefresh}
          onConfirm={async (profile) => {
            await onBindShopBrowser(pickerShop, {
              provider: 'bitbrowser',
              profileId: profile.id,
              profileSeq: profile.seq,
              profileName: profile.name,
            });
            onNotice(
              `已将「${pickerShop.name}」绑定到 Bit #${profile.seq}（${profile.name || '未命名窗口'}）`,
            );
            setPickerShop(null);
          }}
          onClose={() => setPickerShop(null)}
        />
      ) : null}

      {apiModalOpen ? (
        <BitBrowserApiModal
          initialUrl={apiUrl}
          onSaved={(next) => {
            onBitStatusChanged(next);
            onNotice(
              next.available
                ? `已连接 ${next.apiUrl}（读取到 ${next.profiles.length} 个窗口）`
                : `已保存接口地址 ${next.apiUrl}，但当前未连上：${next.message}`,
            );
          }}
          onClose={() => setApiModalOpen(false)}
        />
      ) : null}
    </section>
  );
}
