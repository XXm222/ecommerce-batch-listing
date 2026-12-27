import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  X,
  CheckCircle2,
  AlertCircle,
  ImagePlus,
  Plus,
  Trash2,
  ChevronDown,
  Store,
  Search,
  ShieldCheck,
  LogIn,
  MoreHorizontal,
  Pencil,
  Globe,
  Link2,
  Play,
  Sparkles,
} from 'lucide-react';
import type {
  Asset,
  BitBrowserListResult,
  BitBrowserProfileInfo,
  ImageTarget,
  Product,
  Shop,
  ShopBrowserProfile,
  ShopInput,
  ShopListingPriceEnding,
  ShopListingPriceMode,
  ShopListingRule,
  ShopMainImageOrder,
  Workspace,
} from './types';
import {
  adjustPriceByRule,
  describeShopListingRule,
  normalizeShopListingRule,
} from './shop-listing-rule';
import {
  applyImages,
  extraFields,
  fields,
  freightOptions,
  problems,
  productChanges,
  resolveShopName,
  isStructuredProduct,
  isTaobaoProduct,
  isDouyinProduct,
  missingSkuImages,
  shopCanLoginWithoutPassword,
  shopNeedsPassword,
} from './domain';
import { accountKey, accountKind, normalizePddAccount } from './shop-account';
import { rimDiameterLabel } from './pdd-rim';
import { PictureEditor, SkuEditor } from './ProductEditors';
import { BitBrowserPickerModal } from './BitBrowserManager';
import {
  DEFAULT_PLATFORM,
  PLATFORMS,
  PLATFORM_ORDER,
  normalizePlatform,
  platformMeta,
  type PlatformId,
} from './platforms';

export function Modal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  wide = false,
  busy = false,
  role = 'dialog',
  className = '',
  open = true,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
  busy?: boolean;
  role?: 'dialog' | 'alertdialog';
  className?: string;
  /**
   * 是否让这个 dialog 处于打开状态。
   * 同一屏同时 showModal() 两个 dialog 时，后开的那个会独占输入焦点，
   * 底下那个看起来还在，但里面所有输入框都点不进去 —— 这里统一用 open 控制。
   */
  open?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  useEffect(() => {
    const d = ref.current!;
    if (!open) {
      if (d.open) d.close();
      return;
    }
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, [open]);
  // 卸载时兜底关掉，避免 body 的 scroll lock 和 inert 状态残留。
  useEffect(
    () => () => {
      const d = ref.current;
      if (d?.open) d.close();
    },
    [],
  );
  return (
    <dialog
      ref={ref}
      role={role}
      className={`${wide ? 'modal wide' : 'modal'} ${className}`.trim()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
    >
      <header className="modal-head">
        <div>
          <h2 id={titleId}>{title}</h2>
          {subtitle ? <p id={subtitleId}>{subtitle}</p> : null}
        </div>
        <button
          className="icon-button"
          aria-label={`关闭${title}`}
          onClick={onClose}
          disabled={busy}
        >
          <X size={20} />
        </button>
      </header>
      {children}
      {footer ? <footer className="modal-foot">{footer}</footer> : null}
    </dialog>
  );
}
export function Status({
  complete,
  count,
  note,
}: {
  complete: boolean;
  count?: number;
  note?: string;
}) {
  return (
    <span className={`status ${complete ? 'ready' : 'warning'}`}>
      {complete ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}{' '}
      {note || (complete ? '本机检查通过' : count ? `${count} 项待补充` : '待补充')}
    </span>
  );
}
type EditorSection = 'basic' | 'skus' | 'images' | 'settings';
const editorSections: { id: EditorSection; label: string }[] = [
  { id: 'basic', label: '基本资料' },
  { id: 'skus', label: '规格与价格' },
  { id: 'images', label: '商品图片' },
  { id: 'settings', label: '发货与服务' },
];
export function Recognition({
  initial,
  existing,
  shops,
  onClose,
  onSaved,
}: {
  initial: Product[];
  existing: Product[];
  shops: Shop[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [products, setProducts] = useState(initial);
  const [section, setSection] = useState<EditorSection>('basic');
  const editorId = useId();
  const editorRef = useRef<HTMLFieldSetElement>(null);
  const chooseSection = (next: EditorSection) => {
    setSection(next);
    editorRef.current?.scrollTo({ top: 0 });
  };
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [exported, setExported] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportError, setExportError] = useState('');
  const [imageError, setImageError] = useState('');
  const [imageIssues, setImageIssues] = useState<string[]>([]);
  const [showImageIssues, setShowImageIssues] = useState(false);
  const p = products[index];
  /** 这条资料要去哪家店：优先按绑定的店铺记录，其次按资料里写的店铺名。 */
  const platformFor = (product: Product): PlatformId => {
    const shop =
      shops.find((s) => s.id === product.shopId) ||
      shops.find((s) => s.name.trim() === product.expectedShop.trim());
    if (shop) return normalizePlatform(shop.platform);
    if (isDouyinProduct(product)) return 'douyin';
    return isTaobaoProduct(product) ? 'taobao' : 'pdd';
  };
  const [reviewIssues, setReviewIssues] = useState(false);
  const [closing, setClosing] = useState(false);
  const [reviewUpdates, setReviewUpdates] = useState(false);
  const [choices, setChoices] = useState<
    Record<string, { existingId: string; action: 'update' | 'skip' }>
  >({});
  const [preview, setPreview] = useState<Asset | null>(null);
  const [originalSize, setOriginalSize] = useState(false);
  const conflicts = products.flatMap((product, index) => {
    const found = existing.find(
      (item) => item.code.trim() === product.code.trim() && item.id !== product.id,
    );
    return found ? [{ product, existing: found, index }] : [];
  });
  const choiceFor = (product: Product) => {
    const conflict = conflicts.find((c) => c.product.id === product.id);
    const choice = choices[product.id];
    return conflict && choice?.existingId === conflict.existing.id ? choice.action : undefined;
  };
  const kept = products.filter((product) => choiceFor(product) !== 'skip');
  const missingImageCount = kept.reduce(
    (count, product) => count + missingSkuImages(product, platformFor(product)).length,
    0,
  );
  const reports = products
    .map((product, index) => ({ product, index, issues: problems(product, platformFor(product)) }))
    .filter((report) => choiceFor(report.product) !== 'skip' && report.issues.length);
  const issues = reports.find((report) => report.index === index)?.issues || [];
  const incomplete = reports.length;
  const issueCount = reports.reduce((count, report) => count + report.issues.length, 0);
  const update = (fn: (p: Product) => Product) => {
    setExported(false);
    setExportError('');
    setImageError('');
    setImageIssues([]);
    setProducts((all) => all.map((item, i) => (i === index ? fn(item) : item)));
  };
  const field = (key: keyof Product, value: string) => update((p) => ({ ...p, [key]: value }));
  /**
   * 参考价必须高于所有单买价，后台才收。运营不想每次自己算最贵那档，
   * 这里按「最高单买价 + 10」兜底：只在当前值空着或不高于最高单买价时补，
   * 手填的有效值一律不动。
   */
  /**
   * 价格与参考价只给建议，绝不自动改数：导入的合法报价（39.9 / 49.99）保持原样，
   * 运营点按钮才应用，避免「只是打开编辑器」就把商品报价改了。
   */
  const priceHint = (() => {
    const highest = p.skus.reduce((max, sku) => {
      const value = Number(sku.single);
      return Number.isFinite(value) && value > max ? value : max;
    }, 0);
    const needsRound = p.skus.some(
      (sku) => /\.\d{3,}/.test(sku.group || '') || /\.\d{3,}/.test(sku.single || ''),
    );
    const reference = Number(p.reference);
    const referenceLow = highest > 0 && !(Number.isFinite(reference) && reference > highest);
    return {
      needsRound,
      referenceLow,
      wantReference: String(Math.ceil(highest) + 10),
    };
  })();
  const roundPrices = () =>
    update((product) => ({
      ...product,
      skus: product.skus.map((sku) => {
        const group = /\.\d{3,}/.test(sku.group || '')
          ? String(Math.round(Number(sku.group)))
          : sku.group;
        const rounded = /\.\d{3,}/.test(sku.single || '')
          ? String(Math.ceil(Number(sku.single)))
          : sku.single;
        // 单买价不能低于拼单价，取整撞上了就抬到同一个数。
        const single = Number(rounded) < Number(group) ? group : rounded;
        return { ...sku, group, single };
      }),
    }));
  const applyReference = () =>
    update((product) => ({ ...product, reference: priceHint.wantReference }));
  const dirty = JSON.stringify(products) !== JSON.stringify(initial);
  const requestClose = () => {
    if (!busy) dirty ? setClosing(true) : onClose();
  };
  const supplement = async (target: ImageTarget) => {
    setBusy(true);
    setError('');
    setImageError('');
    setImageIssues([]);
    try {
      const assets = await window.desktop.supplement();
      if (!assets) return;
      const next = applyImages(p, assets, target);
      update(() => next);
    } catch (e) {
      setImageError((e as Error).message);
      const all = (e as Error & { imageIssues?: unknown }).imageIssues;
      setImageIssues(
        Array.isArray(all) && all.every((s) => typeof s === 'string')
          ? all
          : [(e as Error).message],
      );
    } finally {
      setBusy(false);
    }
  };
  const exportExcel = async () => {
    if (busy) return;
    setBusy(true);
    setExportingExcel(true);
    setExportError('');
    setImageError('');
    setError('');
    setExported(false);
    try {
      const match = conflicts.find((c) => c.product.id === p.id);
      if (match && !choiceFor(p)) throw Error('请先核对重复商品，选择更新或跳过');
      const product = match ? { ...p, id: match.existing.id, savedAt: match.existing.savedAt } : p;
      if (await window.desktop.exportProduct(product)) setExported(true);
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExportingExcel(false);
      setBusy(false);
    }
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setExported(false);
    setExportError('');
    setImageError('');
    setError('');
    try {
      const codes = kept.map((product) => product.code.trim());
      if (new Set(codes).size !== codes.length)
        throw Error('本次资料中有重复商品编码，请先修改编码');
      if (conflicts.some((c) => !choiceFor(c.product)))
        throw Error('请先核对重复商品，选择更新或跳过');
      const records = kept.map((product) => {
        const match = conflicts.find((c) => c.product.id === product.id);
        return match
          ? { ...product, id: match.existing.id, savedAt: match.existing.savedAt }
          : product;
      });
      if (!records.length) {
        onClose();
        return;
      }
      await window.desktop.saveProducts(records);
      await onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const continueSave = () => {
    setClosing(false);
    setReviewUpdates(false);
    if (incomplete) setReviewIssues(true);
    else void save();
  };
  const extraField = ([key, label]: (typeof extraFields)[number]) => (
    <label key={key}>
      {key === 'skuCode' ? '规格编码（选填）' : label}
      <>
        {key === 'freight' ? (
          <select
            aria-label="运费模板"
            value={p.freight}
            onChange={(e) => field('freight', e.target.value)}
          >
            <option value="">选店后确认</option>
            {freightOptions(p.freight, existing).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-label={label}
            value={p[key]}
            placeholder={key === 'discount' ? '留空，选店后确认' : undefined}
            onChange={(e) => field(key, e.target.value)}
          />
        )}
      </>
      {key === 'freight' ? (
        <p className="quiet-note">
          可选择常用模板；导入或已保存的其他模板会保留，执行时按目标店铺核对。
        </p>
      ) : key === 'discount' ? (
        <p className="quiet-note">留空时待选店后确认，不自动确定值。</p>
      ) : null}
    </label>
  );
  const requestSave = () => {
    if (busy) return;
    setError('');
    setClosing(false);
    if (conflicts.length) setReviewUpdates(true);
    else continueSave();
  };
  const returnToEdit = (productIndex = reports[0]?.index ?? index) => {
    setIndex(productIndex);
    setReviewIssues(false);
    setError('');
  };
  return (
    <>
      <Modal
        title="编辑商品资料"
        className="product-editor-modal"
        open={!closing}
        subtitle={`${products.length} 件商品 · ${products.reduce((n, p) => n + p.skus.length, 0)} 个组合${incomplete ? ` · ${incomplete} 件待补充` : missingImageCount ? ` · ${missingImageCount} 个组合未添加规格图` : ' · 本机检查通过'}`}
        wide
        onClose={requestClose}
        busy={busy}
        footer={
          <>
            <div className="footer-note">
              {exportingExcel ? (
                <span role="status">正在导出含图 Excel…</span>
              ) : exportError || imageError ? (
                <span className="footer-export-error" role="alert">
                  {exportError || imageError}
                  {imageError && imageIssues.length ? (
                    <button className="text-button" onClick={() => setShowImageIssues(true)}>
                      查看全部问题（{imageIssues.length}）
                    </button>
                  ) : null}
                </span>
              ) : exported ? (
                <span role="status">含图 Excel 已导出，图片已嵌入，可直接分享。</span>
              ) : incomplete ? (
                <span className="pending-summary">
                  <AlertCircle size={15} />
                  {incomplete} 件商品 · {issueCount} 项待补充
                  <button
                    className="text-button"
                    onClick={() => {
                      setError('');
                      setReviewIssues(true);
                    }}
                    disabled={busy}
                  >
                    查看问题
                  </button>
                </span>
              ) : missingImageCount ? (
                <span className="pending-summary" role="status">
                  <AlertCircle size={15} />
                  {missingImageCount} 个组合未添加规格图
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => {
                      const next = products.findIndex(
                        (product) =>
                          choiceFor(product) !== 'skip' &&
                          missingSkuImages(product, platformFor(product)).length,
                      );
                      if (next >= 0) setIndex(next);
                      chooseSection('skus');
                    }}
                  >
                    去补充
                  </button>
                </span>
              ) : (
                '保存到本机资料库，再选择执行店铺。'
              )}
            </div>
            <div className="button-group">
              <button
                className="button"
                onClick={() => void exportExcel()}
                disabled={busy || choiceFor(p) === 'skip'}
              >
                {exportingExcel ? '正在导出…' : '导出当前商品 Excel'}
              </button>
              <button className="button" onClick={requestClose} disabled={busy}>
                取消
              </button>
              <button className="button primary" onClick={requestSave} disabled={busy}>
                {busy && !exportingExcel ? '正在处理…' : '保存商品资料'}
              </button>
            </div>
          </>
        }
      >
        <div className="recognition-layout">
          <aside className="recognition-list" aria-label="识别商品列表">
            {(() => {
              const readyCount = products.filter(
                (item) =>
                  !problems(item, platformFor(item)).length &&
                  !missingSkuImages(item, platformFor(item)).length,
              ).length;
              const pendingCount = products.length - readyCount;
              return (
                <div className="recognition-list-head">
                  <strong>共 {products.length} 件</strong>
                  <span>
                    {readyCount} 通过{pendingCount ? ` · ${pendingCount} 待补` : ''}
                  </span>
                </div>
              );
            })()}
            <div className="recognition-list-items">
              {products.map((item, i) => {
                const thumbUrl = item.images[item.main[0]]?.url;
                const itemPlatform = platformFor(item);
                const itemProblems = problems(item, itemPlatform);
                const itemMissingSku = missingSkuImages(item, itemPlatform);
                const itemComplete = !itemProblems.length && !itemMissingSku.length;
                return (
                  <button
                    key={item.id}
                    className={`recognition-item ${i === index ? 'active' : ''}`}
                    onClick={() => {
                      setIndex(i);
                      editorRef.current?.scrollTo({ top: 0 });
                      setExported(false);
                      setExportError('');
                      setImageError('');
                    }}
                    disabled={busy}
                    aria-pressed={i === index}
                  >
                    <span className="recognition-thumb" aria-hidden="true">
                      {thumbUrl ? <img src={thumbUrl} alt="" /> : <ImagePlus size={15} />}
                    </span>
                    <span className="recognition-item-body">
                      <strong>{item.title || '商品标题待填写'}</strong>
                      <span className="recognition-item-code">{item.code || '商品编码待填写'}</span>
                      <Status
                        complete={itemComplete}
                        note={
                          !itemProblems.length && itemMissingSku.length ? '规格图待确认' : undefined
                        }
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>
          <div className="editor-workspace">
            <nav className="editor-tabs" role="tablist" aria-label="商品资料分区">
              {editorSections.map(({ id, label }, tabIndex) => (
                <button
                  key={id}
                  id={`${editorId}-${id}-tab`}
                  role="tab"
                  type="button"
                  aria-selected={section === id}
                  aria-controls={`${editorId}-${id}-panel`}
                  tabIndex={section === id ? 0 : -1}
                  disabled={busy}
                  onClick={() => chooseSection(id)}
                  onKeyDown={(event) => {
                    let next = tabIndex;
                    if (event.key === 'ArrowRight') next = (tabIndex + 1) % editorSections.length;
                    else if (event.key === 'ArrowLeft')
                      next = (tabIndex + editorSections.length - 1) % editorSections.length;
                    else if (event.key === 'Home') next = 0;
                    else if (event.key === 'End') next = editorSections.length - 1;
                    else return;
                    event.preventDefault();
                    chooseSection(editorSections[next].id);
                    event.currentTarget.parentElement
                      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      [next]?.focus();
                  }}
                >
                  {label}
                  {id === 'skus' ? (
                    <span
                      className={
                        missingSkuImages(p, platformFor(p)).length
                          ? 'editor-tab-count warning'
                          : 'editor-tab-count'
                      }
                    >
                      {missingSkuImages(p, platformFor(p)).length
                        ? `${missingSkuImages(p, platformFor(p)).length} 缺图`
                        : p.skus.length}
                    </span>
                  ) : null}
                  {id === 'images' ? (
                    <span className="editor-tab-count">{p.main.length + p.detail.length}</span>
                  ) : null}
                </button>
              ))}
            </nav>
            <fieldset className="editor editor-panels" ref={editorRef} disabled={busy}>
              {exported ? (
                <p className="success-message" role="status">
                  含图 Excel 已导出。图片已嵌入，发给同事即可直接导入。
                </p>
              ) : null}
              {error ? (
                <div className="error-message" role="alert">
                  {error}
                </div>
              ) : null}
              {conflicts.length ? (
                <div className="duplicate-banner">
                  <div>
                    <strong>发现 {conflicts.length} 件同编码商品</strong>
                    <p>可核对变化后更新已有资料，或跳过本次导入。</p>
                  </div>
                  <button className="button" disabled={busy} onClick={() => setReviewUpdates(true)}>
                    核对重复商品
                  </button>
                </div>
              ) : null}
              <section
                role="tabpanel"
                id={`${editorId}-basic-panel`}
                aria-labelledby={`${editorId}-basic-tab`}
                hidden={section !== 'basic'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>基本资料</h3>
                  <span>{p.source}</span>
                </div>
                <div className="field-grid">
                  {fields.map(([key, label]) => (
                    <label
                      key={key}
                      className={key === 'title' || key === 'category' ? 'full' : ''}
                    >
                      {key === 'brand' ? '商品品牌' : label}
                      <input
                        aria-label={key === 'brand' ? '商品品牌' : label}
                        value={p[key]}
                        onChange={(e) => field(key, e.target.value)}
                        aria-invalid={['code', 'title', 'category'].includes(key) && !p[key].trim()}
                        maxLength={key === 'title' ? 80 : 200}
                        placeholder={key === 'category' ? '例如：足浴盆/足浴桶' : undefined}
                      />
                      {key === 'brand' ? (
                        <p className="quiet-note">可留空，选店后确认品牌及资质。</p>
                      ) : null}
                      {key === 'code' ? (
                        <p className="quiet-note">
                          必填，同一份资料里不能重复。拼多多的商品货号（out_goods_sn）用它；抖店后台的「商家编码」在每条
                          SKU 各自的「商品编码」里（选填），不共用这个号码。
                        </p>
                      ) : null}
                      {key === 'category' ? (
                        <p className="quiet-note">
                          只需填写最后一级类目；填写完整路径时，也按最后一级匹配。
                        </p>
                      ) : null}
                    </label>
                  ))}
                </div>
                <div className="field-grid editor-basic-extra">
                  {extraFields.filter(([key]) => key === 'foldable').map(extraField)}
                </div>
                {isStructuredProduct(p) ? (
                  <details className="editor-attributes" open={!!p.attributes?.length}>
                    <summary>
                      更多类目属性
                      {p.attributes?.length ? `（${p.attributes.length} 项）` : '（选填）'}
                    </summary>
                    <div className="section-title">
                      <h3>其他类目属性</h3>
                      <button
                        className="text-button"
                        disabled={busy || (p.attributes?.length || 0) >= 50}
                        onClick={() =>
                          update((p) => ({
                            ...p,
                            attributes: [
                              ...(p.attributes || []),
                              { name: '', value: '', required: false },
                            ],
                          }))
                        }
                      >
                        <Plus size={15} />
                        添加属性
                      </button>
                    </div>
                    {(p.attributes || []).map((a, n) => (
                      <div className="attribute-row" key={n}>
                        <input
                          aria-label={`属性 ${n + 1} 名称`}
                          placeholder="后台属性名称"
                          value={a.name}
                          onChange={(e) =>
                            update((p) => ({
                              ...p,
                              attributes: p.attributes?.map((x, i) =>
                                i === n ? { ...x, name: e.target.value } : x,
                              ),
                            }))
                          }
                        />
                        <input
                          aria-label={`属性 ${n + 1} 值`}
                          placeholder="对应可选值"
                          value={a.value}
                          onChange={(e) =>
                            update((p) => ({
                              ...p,
                              attributes: p.attributes?.map((x, i) =>
                                i === n ? { ...x, value: e.target.value } : x,
                              ),
                            }))
                          }
                        />
                        <label>
                          <input
                            type="checkbox"
                            checked={a.required}
                            onChange={(e) =>
                              update((p) => ({
                                ...p,
                                attributes: p.attributes?.map((x, i) =>
                                  i === n ? { ...x, required: e.target.checked } : x,
                                ),
                              }))
                            }
                          />
                          后台必填
                        </label>
                        <button
                          className="icon-button small"
                          aria-label={`删除属性 ${n + 1}`}
                          onClick={() =>
                            update((p) => ({
                              ...p,
                              attributes: p.attributes?.filter((_, i) => i !== n),
                            }))
                          }
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                    <p className="quiet-note">
                      属性名称与值按当前类目填写；“后台必填”以该类目实际要求为准，不由运营自行决定。后台要求在执行前核验。
                    </p>
                  </details>
                ) : null}
              </section>
              <section
                role="tabpanel"
                id={`${editorId}-skus-panel`}
                aria-labelledby={`${editorId}-skus-tab`}
                hidden={section !== 'skus'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>规格、价格与库存</h3>
                  <button
                    className="text-button"
                    disabled={busy || p.skus.length >= 100}
                    onClick={() =>
                      update((p) => ({
                        ...p,
                        skus: [
                          ...p.skus,
                          {
                            spec: isStructuredProduct(p) ? '默认规格' : '',
                            group: '',
                            single: '',
                            stock: '',
                            code: '',
                            image: '',
                            options: (p.skus[0]?.options || []).map((option) => ({
                              name: option.name,
                              value: '',
                            })),
                          },
                        ],
                      }))
                    }
                  >
                    <Plus size={15} />
                    添加规格组合
                  </button>
                </div>
                {priceHint.needsRound || priceHint.referenceLow ? (
                  <div className="price-advice">
                    <p className="quiet-note">
                      {priceHint.referenceLow
                        ? `参考价不高于最高单买价，后台会拒绝提交。建议填 ${priceHint.wantReference}。`
                        : ''}
                      {priceHint.needsRound ? ' 有报价超过两位小数，后台只收两位。' : ''}
                      {' 都不会自动改，点按钮才应用。'}
                    </p>
                    <span className="price-advice-actions">
                      {priceHint.referenceLow ? (
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={applyReference}
                        >
                          参考价填 {priceHint.wantReference}
                        </button>
                      ) : null}
                      {priceHint.needsRound ? (
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={roundPrices}
                        >
                          金额取整
                        </button>
                      ) : null}
                    </span>
                  </div>
                ) : null}
                {isStructuredProduct(p) ? (
                  <SkuEditor
                    product={p}
                    platform={platformFor(p)}
                    disabled={busy}
                    pricingFields={extraFields
                      .filter(([key]) => key === 'reference' || key === 'discount')
                      .map(extraField)}
                    onChange={(skus) => update((p) => ({ ...p, skus }))}
                    onImage={(target) => void supplement(target)}
                    onPreview={(asset) => {
                      setOriginalSize(false);
                      setPreview(asset);
                    }}
                  />
                ) : (
                  <div className="table-scroll">
                    <table className="sku-table">
                      <thead>
                        <tr>
                          <th>规格</th>
                          <th>拼单价（元）</th>
                          <th>单买价（元）</th>
                          <th>库存</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {p.skus.map((sku, n) => (
                          <tr key={n}>
                            {(['spec', 'group', 'single', 'stock'] as const).map((key, col) => (
                              <td key={key}>
                                <input
                                  disabled={busy}
                                  aria-label={`第 ${n + 1} 个规格${['名称', '拼单价', '单买价', '库存'][col]}`}
                                  value={sku[key]}
                                  inputMode={
                                    key === 'spec'
                                      ? 'text'
                                      : key === 'stock'
                                        ? 'numeric'
                                        : 'decimal'
                                  }
                                  onChange={(e) =>
                                    update((p) => ({
                                      ...p,
                                      skus: p.skus.map((s, i) =>
                                        i === n ? { ...s, [key]: e.target.value } : s,
                                      ),
                                    }))
                                  }
                                />
                              </td>
                            ))}
                            <td>
                              <button
                                className="icon-button small"
                                aria-label={`删除第 ${n + 1} 个规格`}
                                disabled={busy || p.skus.length === 1}
                                onClick={() =>
                                  update((p) => ({ ...p, skus: p.skus.filter((_, i) => i !== n) }))
                                }
                              >
                                <Trash2 size={15} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {!isStructuredProduct(p) ? (
                  <div className="editor-price-settings field-grid">
                    {extraFields
                      .filter(
                        ([key]) =>
                          key === 'reference' ||
                          key === 'discount' ||
                          (!isStructuredProduct(p) && key === 'skuCode'),
                      )
                      .map(extraField)}
                  </div>
                ) : null}
              </section>
              <section
                role="tabpanel"
                id={`${editorId}-images-panel`}
                aria-labelledby={`${editorId}-images-tab`}
                hidden={section !== 'images'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>商品图片</h3>
                </div>
                <p className="quiet-note">
                  可批量添加轮播图和详情图，无需先插进 Excel。核对顺序后，点击“导出当前商品
                  Excel”，系统会自动嵌入图片。
                </p>
                <PictureEditor
                  product={p}
                  disabled={busy}
                  onChange={(key, names) => update((p) => ({ ...p, [key]: names }))}
                  onImage={(target) => void supplement(target)}
                  onPreview={(asset) => {
                    setOriginalSize(false);
                    setPreview(asset);
                  }}
                />
              </section>
              <section
                role="tabpanel"
                id={`${editorId}-settings-panel`}
                aria-labelledby={`${editorId}-settings-tab`}
                hidden={section !== 'settings'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>发货设置</h3>
                </div>
                <div className="field-grid">
                  {extraFields
                    .filter(
                      ([key]) => !['reference', 'discount', 'skuCode', 'foldable'].includes(key),
                    )
                    .map(extraField)}
                </div>
                {isStructuredProduct(p) ? (
                  <>
                    <div className="section-title">
                      <h3>服务与承诺</h3>
                    </div>
                    <div className="field-grid">
                      {(
                        [
                          ['sevenDay', '7天无理由退货'],
                          ['invoice', '正品发票'],
                          ['authenticity', '假一赔十'],
                        ] as const
                      ).map(([key, label]) => (
                        <label key={key}>
                          {label}
                          <select
                            value={p.services?.[key] ?? (key === 'sevenDay' ? '按平台规则' : '否')}
                            onChange={(e) =>
                              update((p) => ({
                                ...p,
                                services: {
                                  sevenDay: '按平台规则',
                                  invoice: '否',
                                  authenticity: '否',
                                  ...p.services,
                                  [key]: e.target.value,
                                },
                              }))
                            }
                          >
                            {p.services?.[key] === '' ? (
                              <option value="">未读取，请确认</option>
                            ) : null}
                            {['是', '否', '按平台规则'].map((v) => (
                              <option key={v}>{v}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                    <InstallEditor product={p} update={update} />
                  </>
                ) : null}
              </section>
              {!issues.length && !missingSkuImages(p, platformFor(p)).length ? (
                <div className="complete-note">
                  <CheckCircle2 size={16} />
                  本机检查通过，保存后可选择店铺；后台规则仍需核验。
                </div>
              ) : null}
            </fieldset>
          </div>
        </div>
      </Modal>
      {showImageIssues ? (
        <Modal
          title="图片校验问题"
          subtitle={`${imageIssues.length} 项，请核对后重新选择图片`}
          onClose={() => setShowImageIssues(false)}
          footer={
            <button className="button primary" onClick={() => setShowImageIssues(false)}>
              返回选图
            </button>
          }
        >
          <div className="modal-body image-issues-list">
            <p>本次选择的图片未加入商品，原有图片保持不变。</p>
            <ul>
              {imageIssues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          </div>
        </Modal>
      ) : null}
      {reviewIssues ? (
        <Modal
          title="商品资料还需补充"
          subtitle={`${incomplete} 件商品，共 ${issueCount} 项。请核对以下问题后继续。`}
          role="alertdialog"
          onClose={() => returnToEdit()}
          busy={busy}
          footer={
            <div className="issue-actions">
              <button
                className="button"
                data-autofocus
                onClick={() => returnToEdit()}
                disabled={busy}
              >
                返回修改
              </button>
              <button
                className="button primary"
                onClick={() => {
                  if (conflicts.some((c) => !choiceFor(c.product))) {
                    setReviewIssues(false);
                    setReviewUpdates(true);
                  } else void save();
                }}
                disabled={busy}
              >
                {busy ? '正在保存…' : '仍保存为待补充'}
              </button>
            </div>
          }
        >
          <div className="modal-body issue-review">
            {error ? (
              <div className="error-message" role="alert">
                {error}
              </div>
            ) : null}
            <p className="issue-guidance">
              可先保存到本机资料库。待补充商品完善后，才能选择店铺执行。
            </p>
            {reports.map((report) => (
              <section className="issue-product" key={report.product.id}>
                <div className="issue-product-heading">
                  <div>
                    <h3>{report.product.title || '商品标题待填写'}</h3>
                    <p>{report.product.code || '商品编码待填写'}</p>
                  </div>
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => returnToEdit(report.index)}
                  >
                    修改此商品
                  </button>
                </div>
                <ul>
                  {report.issues.map((issue) => (
                    <li key={issue}>
                      <AlertCircle size={15} />
                      <span>{issue}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Modal>
      ) : null}
      {closing ? (
        <Modal
          title="有修改尚未保存"
          role="alertdialog"
          onClose={() => setClosing(false)}
          footer={
            <div className="close-actions">
              <button className="button" data-autofocus onClick={() => setClosing(false)}>
                继续编辑
              </button>
              <button className="button danger-text" onClick={onClose}>
                放弃修改
              </button>
              <button className="button primary" onClick={requestSave}>
                保存资料
              </button>
            </div>
          }
        >
          <div className="modal-body">
            <p>关闭后，本次修改将丢失。可以先保存资料，也可以返回继续编辑。</p>
          </div>
        </Modal>
      ) : null}
      {reviewUpdates ? (
        <Modal
          title="核对重复商品"
          subtitle="按商品编码匹配。确认更新后，本次整份资料将替换已有商品资料，包括留空字段。"
          wide
          onClose={() => setReviewUpdates(false)}
          busy={busy}
          footer={
            <>
              <span className="footer-note">已有待执行任务保留创建时的商品资料版本。</span>
              <div className="button-group">
                <button className="button" data-autofocus onClick={() => setReviewUpdates(false)}>
                  返回编辑
                </button>
                <button
                  className="button primary"
                  disabled={busy || conflicts.some((c) => !choiceFor(c.product))}
                  onClick={continueSave}
                >
                  {kept.length ? '确认并继续保存' : '全部跳过并关闭'}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body update-review">
            {conflicts.map((conflict) => (
              <section className="update-product" key={conflict.product.id}>
                <h3>{conflict.product.title || '商品标题待填写'}</h3>
                <p>
                  {conflict.product.code} · 已有资料保存于{' '}
                  {conflict.existing.savedAt
                    ? new Date(conflict.existing.savedAt).toLocaleString('zh-CN')
                    : '之前'}
                </p>
                <div className="update-choices">
                  {(['update', 'skip'] as const).map((action) => (
                    <label key={action}>
                      <input
                        type="radio"
                        name={`duplicate-${conflict.product.id}`}
                        checked={choiceFor(conflict.product) === action}
                        onChange={() =>
                          setChoices((old) => ({
                            ...old,
                            [conflict.product.id]: { existingId: conflict.existing.id, action },
                          }))
                        }
                      />
                      {action === 'update' ? '更新已有商品资料' : '跳过这件商品'}
                    </label>
                  ))}
                </div>
                {productChanges(conflict.existing, conflict.product).length ? (
                  <table className="changes-table">
                    <thead>
                      <tr>
                        <th>变化项目</th>
                        <th>已有资料</th>
                        <th>本次资料</th>
                      </tr>
                    </thead>
                    <tbody>
                      {productChanges(conflict.existing, conflict.product).map((change) => (
                        <tr key={change.label}>
                          <th>{change.label}</th>
                          <td>{change.before}</td>
                          <td>{change.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="quiet-note">内容相同，建议选择跳过。</p>
                )}
              </section>
            ))}
          </div>
        </Modal>
      ) : null}
      {preview ? (
        <Modal
          title="查看商品图片"
          subtitle={`${preview.width} × ${preview.height} 像素 · ${(preview.bytes / 1024 / 1024).toFixed(2)} MB`}
          wide
          onClose={() => setPreview(null)}
          footer={
            <>
              <span className="footer-note">
                {originalSize ? '原始尺寸，可滚动查看完整图片。' : '已按窗口缩放，原图不会改变。'}
              </span>
              <div className="button-group">
                <button className="button" onClick={() => setOriginalSize((value) => !value)}>
                  {originalSize ? '适应窗口' : '查看原始尺寸'}
                </button>
                <button className="button primary" data-autofocus onClick={() => setPreview(null)}>
                  返回编辑
                </button>
              </div>
            </>
          }
        >
          <div className={`modal-body image-viewer ${originalSize ? 'original' : ''}`}>
            <img
              src={preview.url}
              alt="商品图片"
              style={originalSize ? { width: preview.width, height: preview.height } : undefined}
            />
          </div>
        </Modal>
      ) : null}
    </>
  );
}
export function ShopManagement({
  shops,
  selectedId,
  bitStatus,
  onSelect,
  onAdd,
  onEdit,
  onLogin,
  onRemove,
  onBindBrowser,
  onOpenBrowser,
  onManageBrowsers,
  onWorkspaceUpdated,
  onNotice,
  disabled,
}: {
  shops: Shop[];
  selectedId: string;
  bitStatus?: BitBrowserListResult | null;
  onSelect: (id: string) => void;
  onAdd: (platform: PlatformId) => void;
  onEdit: (shop: Shop) => void;
  onLogin: (shop: Shop) => void;
  onRemove: (shop: Shop) => void;
  onBindBrowser?: (shop: Shop) => void;
  onOpenBrowser?: (shop: Shop) => void;
  onManageBrowsers?: () => void;
  onWorkspaceUpdated?: (next: Workspace) => void;
  onNotice?: (text: string) => void;
  disabled: boolean;
}) {
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState<{ shop: Shop; top: number; right: number } | null>(null);
  const [removingShop, setRemovingShop] = useState<Shop | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [bitImportOpen, setBitImportOpen] = useState(false);
  const [bitSelectedIds, setBitSelectedIds] = useState<string[]>([]);
  const [bitImporting, setBitImporting] = useState(false);
  const [bitImportError, setBitImportError] = useState('');
  const [platform, setPlatform] = useState<PlatformId>(() =>
    normalizePlatform(shops.find((shop) => shop.id === selectedId)?.platform),
  );
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  // 选中店铺变化时（含刚在另一平台新增店铺）跟随切换到对应平台。
  useEffect(() => {
    const shop = shops.find((s) => s.id === selectedId);
    if (shop) setPlatform(normalizePlatform(shop.platform));
  }, [selectedId, shops]);
  const meta = platformMeta(platform);
  const all = shops.filter((shop) => normalizePlatform(shop.platform) === platform);
  const visible = all.filter((shop) =>
    `${shop.name} ${shop.account}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const current = visible.find((shop) => shop.id === selectedId) || visible[0];
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>店铺管理</h1>
          <p>按平台维护店铺登录信息，支持一键核对后台身份与编号绑定</p>
        </div>
        {onManageBrowsers ? (
          <div className="page-actions">
            <button type="button" className="button" onClick={onManageBrowsers}>
              <Globe size={15} strokeWidth={1.75} aria-hidden="true" />
              浏览器管理
            </button>
          </div>
        ) : null}
      </div>
      <div className="platform-workspace">
        <aside className="platform-panel" aria-label="店铺平台">
          <h2>平台</h2>
          {PLATFORM_ORDER.map((id) => {
            const item = PLATFORMS[id];
            const count = shops.filter((shop) => normalizePlatform(shop.platform) === id).length;
            return (
              <button
                key={id}
                className={`platform-entry ${platform === id ? 'active' : ''}`}
                aria-current={platform === id ? 'true' : undefined}
                disabled={disabled}
                onClick={() => {
                  setPlatform(id);
                  setSearch('');
                }}
              >
                <span className={`platform-icon platform-${id}`} aria-hidden="true">
                  {id === 'pdd' ? '拼' : id === 'taobao' ? '淘' : '抖'}
                </span>
                <span className="platform-entry-copy">
                  <strong>{item.label}</strong>
                  <small>
                    {!item.enabled ? '暂未开放' : item.draftPublishing ? '已接入' : '仅登录核对'}
                  </small>
                </span>
                <span className="platform-entry-count">{count}</span>
              </button>
            );
          })}
        </aside>
        <section className="account-panel" aria-label={`${meta.label}店铺`}>
          <header className="account-panel-head">
            <div className="account-panel-title">
              <h2>
                {meta.label}店铺 <span className="count-pill">{all.length}</span>
              </h2>
            </div>
            <div className="account-panel-controls">
              <label className="search account-search">
                <Search size={15} strokeWidth={1.75} />
                <input
                  aria-label="搜索店铺"
                  value={search}
                  placeholder="搜索店铺名称或账号"
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search ? (
                  <button
                    className="icon-button small"
                    aria-label="清空店铺搜索"
                    onClick={() => setSearch('')}
                  >
                    <X size={14} strokeWidth={1.75} />
                  </button>
                ) : null}
              </label>
              {bitStatus?.available && bitStatus.profiles.length > 0 && meta.enabled ? (
                <button
                  className="button"
                  disabled={disabled}
                  onClick={() => {
                    const boundIds = new Set(
                      all.map((s) => s.browserProfile?.profileId).filter(Boolean),
                    );
                    const unbound = bitStatus.profiles
                      .filter((p) => p.cdpSupported && !boundIds.has(p.id))
                      .map((p) => p.id);
                    setBitSelectedIds(unbound);
                    setBitImportError('');
                    setBitImportOpen(true);
                  }}
                >
                  <Sparkles size={15} strokeWidth={1.75} />
                  从比特一键导入（{bitStatus.profiles.length}）
                </button>
              ) : null}
              <button
                className="button primary"
                disabled={disabled || !meta.enabled}
                onClick={() => {
                  setSearch('');
                  onAdd(platform);
                }}
              >
                <Plus size={16} strokeWidth={1.75} />
                添加店铺
              </button>
            </div>
          </header>
          {!meta.enabled || !meta.draftPublishing ? (
            <div className="connection-note account-inline-note" role="status">
              <AlertCircle size={15} strokeWidth={1.75} />
              <p>
                {!meta.enabled ? `${meta.label}暂未开放，已有资料保留` : meta.draftPendingMessage}
              </p>
            </div>
          ) : null}
          {visible.length ? (
            <div className="account-table-scroll">
              <table className="account-table">
                <thead>
                  <tr>
                    <th>店铺名称</th>
                    <th>登录账号</th>
                    <th>登录与凭据</th>
                    <th className="align-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((shop) => {
                    const boundId = shop.douyinShopId || (shop.mallId ? String(shop.mallId) : '');
                    const bitBrowserSession =
                      !shop.credentialsSaved &&
                      Boolean(shop.browserProfile?.profileId) &&
                      shop.loginMode === 'sms';
                    const canLogin =
                      meta.enabled &&
                      (shop.credentialsSaved ||
                        bitBrowserSession ||
                        shopCanLoginWithoutPassword(
                          String(shop.platform || ''),
                          shop.account,
                          shop.loginMode,
                        ));
                    const smsMode =
                      bitBrowserSession ||
                      (!shop.credentialsSaved &&
                        shopCanLoginWithoutPassword(
                          String(shop.platform || ''),
                          shop.account,
                          shop.loginMode,
                        ));
                    return (
                      <tr
                        key={shop.id}
                        className={current?.id === shop.id ? 'selected' : ''}
                        onClick={() => onSelect(shop.id)}
                      >
                        <td>
                          <div className="shop-name-cell">
                            <button
                              type="button"
                              className="shop-name-button"
                              onClick={() => onSelect(shop.id)}
                            >
                              {shop.name}
                            </button>
                            <div className="shop-id-meta">
                              {(() => {
                                const bind = shopBindMeta(
                                  shop,
                                  normalizePlatform(shop.platform),
                                  boundId,
                                );
                                return (
                                  <>
                                    <span
                                      className={bind.bound ? 'shop-bound-id' : 'shop-unbound-tag'}
                                      title={bind.title}
                                    >
                                      {bind.label}
                                    </span>
                                    {shop.browserProfile?.provider === 'bitbrowser' ? (
                                      <button
                                        type="button"
                                        className="shop-bound-id shop-bound-btn"
                                        style={{ marginLeft: 6 }}
                                        disabled={disabled}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSelect(shop.id);
                                          onBindBrowser?.(shop);
                                        }}
                                        title={`点击更换比特窗口（当前：${shop.browserProfile.profileName || shop.browserProfile.profileId}）`}
                                      >
                                        比特
                                        {shop.browserProfile.profileSeq
                                          ? ` #${shop.browserProfile.profileSeq}`
                                          : ''}
                                      </button>
                                    ) : onBindBrowser ? (
                                      <button
                                        type="button"
                                        className="shop-unbound-tag shop-bound-btn"
                                        style={{ marginLeft: 6 }}
                                        disabled={disabled}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSelect(shop.id);
                                          onBindBrowser(shop);
                                        }}
                                        title="点击绑定本机比特浏览器窗口"
                                      >
                                        + 绑定比特窗口
                                      </button>
                                    ) : null}
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="shop-account" title={maskAccount(shop.account)}>
                            {maskAccount(shop.account)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`saved-credential${
                              shop.credentialsSaved || smsMode ? ' is-ready' : ' is-missing'
                            }`}
                          >
                            <ShieldCheck size={13} strokeWidth={1.75} />
                            {shop.credentialsSaved
                              ? '密码已保存'
                              : bitBrowserSession
                                ? '比特窗口 · 免密浏览器态'
                                : smsMode
                                  ? '短信登录 · 浏览器态'
                                  : '待补充密码'}
                          </span>
                        </td>
                        <td className="align-right" onClick={(e) => e.stopPropagation()}>
                          <div className="shop-row-actions">
                            <button
                              type="button"
                              className="button row-action-btn"
                              disabled={disabled || !canLogin}
                              onClick={() => {
                                onSelect(shop.id);
                                onLogin(shop);
                              }}
                            >
                              <LogIn size={13} strokeWidth={1.75} />
                              登录核对
                            </button>
                            <button
                              type="button"
                              className="button icon-row-btn"
                              aria-label={`更多操作 ${shop.name}`}
                              aria-haspopup="menu"
                              aria-expanded={menu?.shop.id === shop.id}
                              title="更多操作"
                              disabled={disabled || !meta.enabled}
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setMenu((prev) =>
                                  prev?.shop.id === shop.id
                                    ? null
                                    : {
                                        shop,
                                        top: rect.bottom + 6,
                                        right: Math.max(12, window.innerWidth - rect.right),
                                      },
                                );
                              }}
                            >
                              <MoreHorizontal size={15} strokeWidth={1.75} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty account-empty">
              <span className="empty-symbol">
                <Store size={28} strokeWidth={1.5} />
              </span>
              <h3>
                {!meta.enabled
                  ? `${meta.label}暂未开放`
                  : all.length
                    ? '没有匹配的店铺'
                    : `添加你的第一家${meta.label}店铺`}
              </h3>
              <p>
                {!meta.enabled
                  ? '已有店铺资料仍保存在本机'
                  : all.length
                    ? '试试其他店铺名称或登录账号'
                    : `填写${meta.label}店铺名称与登录信息后，即可直接核对后台身份`}
              </p>
              {!all.length && meta.enabled ? (
                <button
                  className="button primary"
                  disabled={disabled}
                  onClick={() => onAdd(platform)}
                >
                  <Plus size={16} strokeWidth={1.75} />
                  添加店铺
                </button>
              ) : null}
            </div>
          )}
          <footer className="account-panel-foot">
            <p>
              <ShieldCheck size={14} strokeWidth={1.75} />
              账号密码加密保存在本机，默认通过已绑定的比特浏览器窗口免扩展核对登录身份
            </p>
          </footer>
        </section>
      </div>
      {menu ? (
        <div
          className="platform-popover shop-more-menu"
          role="menu"
          aria-label="店铺更多操作"
          style={{ top: menu.top, right: menu.right }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="platform-popover-item"
            onClick={() => {
              const targetShop = menu.shop;
              setMenu(null);
              onSelect(targetShop.id);
              onEdit(targetShop);
            }}
          >
            <Pencil size={14} strokeWidth={1.75} />
            <span>编辑登录信息</span>
          </button>
          {onBindBrowser ? (
            <button
              type="button"
              role="menuitem"
              className="platform-popover-item"
              onClick={() => {
                const targetShop = menu.shop;
                setMenu(null);
                onSelect(targetShop.id);
                onBindBrowser(targetShop);
              }}
            >
              <Link2 size={14} strokeWidth={1.75} />
              <span>
                {menu.shop.browserProfile?.provider === 'bitbrowser'
                  ? '更换比特浏览器窗口'
                  : '绑定比特浏览器窗口'}
              </span>
            </button>
          ) : null}
          {onOpenBrowser && menu.shop.browserProfile?.provider === 'bitbrowser' ? (
            <button
              type="button"
              role="menuitem"
              className="platform-popover-item"
              onClick={() => {
                const targetShop = menu.shop;
                setMenu(null);
                onSelect(targetShop.id);
                onOpenBrowser(targetShop);
              }}
            >
              <Play size={14} strokeWidth={1.75} />
              <span>打开比特浏览器</span>
            </button>
          ) : null}
          <div className="popover-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="platform-popover-item danger"
            onClick={() => {
              const targetShop = menu.shop;
              setMenu(null);
              onSelect(targetShop.id);
              setRemoveError('');
              setRemovingShop(targetShop);
            }}
          >
            <Trash2 size={14} strokeWidth={1.75} />
            <span>删除店铺</span>
          </button>
        </div>
      ) : null}
      {bitImportOpen && bitStatus?.available ? (
        <Modal
          title={`从比特浏览器一键导入${meta.label}店铺`}
          subtitle="勾选要绑定的比特窗口，免填密码，直接复用各窗口独立登录态。"
          onClose={() => setBitImportOpen(false)}
          busy={bitImporting}
          footer={
            <>
              <span className="footer-note">已选 {bitSelectedIds.length} 个窗口</span>
              <div className="button-group">
                <button
                  type="button"
                  className="button"
                  disabled={bitImporting}
                  onClick={() => setBitImportOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={bitImporting || bitSelectedIds.length === 0}
                  onClick={async () => {
                    setBitImporting(true);
                    setBitImportError('');
                    let latestWs: Workspace | null = null;
                    let importedCount = 0;
                    const errors: string[] = [];
                    try {
                      for (const pid of bitSelectedIds) {
                        const prof = bitStatus.profiles.find((p) => p.id === pid);
                        if (!prof) continue;
                        const cleanName = (prof.name || `比特窗口#${prof.seq}`).trim().slice(0, 40);
                        const acc = `bit_${prof.seq}_${prof.id.slice(0, 6)}`;
                        try {
                          latestWs = await window.desktop.saveShop({
                            platform,
                            name: cleanName,
                            account: acc,
                            password: '',
                            loginMode: 'sms',
                            browserProfile: {
                              provider: 'bitbrowser',
                              profileId: prof.id,
                              profileSeq: prof.seq,
                              profileName: prof.name,
                              apiUrl: bitStatus.apiUrl,
                            },
                          });
                          importedCount += 1;
                        } catch (e) {
                          errors.push(`${cleanName}：${(e as Error).message}`);
                        }
                      }
                      if (latestWs) onWorkspaceUpdated?.(latestWs);
                      if (importedCount > 0) {
                        onNotice?.(
                          `已从比特一键导入 ${importedCount} 家${meta.label}店铺（免密码浏览器态）`,
                        );
                      }
                      if (errors.length) {
                        setBitImportError(errors.slice(0, 3).join('；'));
                      } else {
                        setBitImportOpen(false);
                      }
                    } finally {
                      setBitImporting(false);
                    }
                  }}
                >
                  {bitImporting ? '正在导入…' : `一键免密导入（${bitSelectedIds.length}）`}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body">
            <div className="bit-import-list">
              {bitStatus.profiles.map((prof) => {
                const alreadyBound = all.some((s) => s.browserProfile?.profileId === prof.id);
                const checked = bitSelectedIds.includes(prof.id);
                return (
                  <label
                    key={prof.id}
                    className={`bit-import-row ${alreadyBound ? 'bound' : ''} ${checked ? 'checked' : ''}`}
                  >
                    <input
                      type="checkbox"
                      disabled={alreadyBound || !prof.cdpSupported || bitImporting}
                      checked={alreadyBound || checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setBitSelectedIds((prev) =>
                            prev.includes(prof.id) ? prev : [...prev, prof.id],
                          );
                        } else {
                          setBitSelectedIds((prev) => prev.filter((id) => id !== prof.id));
                        }
                      }}
                    />
                    <span className="bit-import-seq">#{prof.seq}</span>
                    <span className="bit-import-info">
                      <strong>{prof.name || `窗口 #${prof.seq}`}</strong>
                      <small>{prof.remark || `Chrome ${prof.coreVersion || ''}`}</small>
                    </span>
                    <span className={`bit-import-tag ${alreadyBound ? 'ok' : ''}`}>
                      {alreadyBound ? '已绑定' : !prof.cdpSupported ? '非 Chrome' : '可导入'}
                    </span>
                  </label>
                );
              })}
            </div>
            {bitImportError ? (
              <div className="error-message" role="alert">
                {bitImportError}
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
      {removingShop ? (
        <Modal
          title="删除店铺"
          subtitle="此操作仅移除本机店铺记录，不会影响商家后台数据"
          onClose={() => {
            if (!removingBusy) {
              setRemovingShop(null);
              setRemoveError('');
            }
          }}
          busy={removingBusy}
          footer={
            <>
              <span className="footer-note">商品资料与历史执行记录都会保留</span>
              <div className="button-group">
                <button
                  type="button"
                  className="button"
                  disabled={removingBusy}
                  onClick={() => {
                    setRemovingShop(null);
                    setRemoveError('');
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button danger-primary"
                  disabled={removingBusy}
                  onClick={async () => {
                    setRemovingBusy(true);
                    setRemoveError('');
                    try {
                      await onRemove(removingShop);
                      setRemovingShop(null);
                    } catch (err) {
                      setRemoveError((err as Error).message || '删除失败，请重试');
                    } finally {
                      setRemovingBusy(false);
                    }
                  }}
                >
                  <Trash2 size={14} strokeWidth={1.75} />
                  {removingBusy ? '正在删除…' : '确认删除'}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body confirm-delete-body">
            <div className="confirm-delete-banner">
              <span className="confirm-delete-icon" aria-hidden="true">
                <Trash2 size={18} strokeWidth={1.75} />
              </span>
              <div>
                <strong>确认删除「{removingShop.name}」？</strong>
                <p>
                  登录账号 <code>{maskAccount(removingShop.account)}</code>{' '}
                  及本机加密凭据将被移除；已保存的商品资料与历史执行记录不受影响。
                </p>
              </div>
            </div>
            {removeError ? <p className="env-check-error">{removeError}</p> : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
export function ShopEditor({
  initial,
  shops = [],
  platform = DEFAULT_PLATFORM,
  onClose,
  onSaved,
  encryptionAvailable,
}: {
  initial?: Shop;
  /** 全部店铺列表，用于选窗弹窗显示哪些窗口已被其他店铺占用。 */
  shops?: Shop[];
  /** 新增店铺时的默认平台；已有店铺固定沿用自身平台。 */
  platform?: PlatformId;
  onClose: () => void;
  onSaved: (shopId: string) => Promise<void>;
  encryptionAvailable: boolean;
}) {
  const [chosenPlatform, setChosenPlatform] = useState<PlatformId>(() =>
    normalizePlatform(initial?.platform ?? platform),
  );
  const meta = platformMeta(chosenPlatform);
  const [form, setForm] = useState<ShopInput>({
    id: initial?.id,
    name: initial?.name || '',
    account: initial?.account || '',
    password: '',
  });
  const [browserMode, setBrowserMode] = useState<'extension' | 'bitbrowser'>(
    !initial || initial.browserProfile?.provider === 'bitbrowser' ? 'bitbrowser' : 'extension',
  );
  const [bitProfileId, setBitProfileId] = useState<string>(
    initial?.browserProfile?.profileId || '',
  );
  const [bitProfileSnap, setBitProfileSnap] = useState<{
    seq?: number;
    name?: string;
  }>({
    seq: initial?.browserProfile?.profileSeq,
    name: initial?.browserProfile?.profileName,
  });
  const [bitProfiles, setBitProfiles] = useState<BitBrowserProfileInfo[]>([]);
  const [bitAvailable, setBitAvailable] = useState(false);
  const [bitLoading, setBitLoading] = useState(false);
  const [bitNotice, setBitNotice] = useState('');
  const [bitPickerOpen, setBitPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const loadBitProfiles = async () => {
    setBitLoading(true);
    setBitNotice('');
    try {
      const res = await window.desktop.bitbrowserList();
      setBitAvailable(Boolean(res.available));
      if (!res.available) {
        setBitProfiles([]);
        setBitNotice(res.message || '未检测到本机比特浏览器，请先启动比特浏览器客户端');
        return;
      }
      setBitProfiles(res.profiles || []);
      if (!res.profiles?.length) {
        setBitNotice(
          '比特浏览器已连接，但当前没有可用窗口，请先在比特浏览器中新建 Chrome 内核窗口',
        );
      }
    } catch (e) {
      setBitAvailable(false);
      setBitProfiles([]);
      setBitNotice((e as Error).message || '读取比特浏览器窗口列表失败');
    } finally {
      setBitLoading(false);
    }
  };

  useEffect(() => {
    if (browserMode === 'bitbrowser') {
      void loadBitProfiles();
    }
  }, [browserMode]);

  const initialMode =
    initial?.browserProfile?.provider === 'bitbrowser' ? 'bitbrowser' : 'extension';
  const dirty =
    form.name !== (initial?.name || '') ||
    form.account !== (initial?.account || '') ||
    !!form.password ||
    browserMode !== initialMode ||
    (browserMode === 'bitbrowser' && bitProfileId !== (initial?.browserProfile?.profileId || ''));
  const requestClose = () => {
    if (!busy) dirty ? setClosing(true) : onClose();
  };
  const account = normalizePddAccount(form.account);
  const kind = accountKind(account);
  const normalizeNotice =
    form.account.trim() && account !== form.account.trim() ? `将保存为「${account}」` : '';
  const kindNotice = {
    'main:sub': '子账号登录（主账号:子账号）',
    mobile: '主账号登录 · 手机号',
    'numeric-id': '主账号登录 · 数字 ID',
    email: '主账号登录 · 邮箱',
    plain: '',
  }[kind];
  const accountHint = [normalizeNotice, kindNotice].filter(Boolean).join(' · ');
  // 抖店用手机号时只能短信验证码登录，后台也是按 sms 存的，这里就别再要密码了。
  const douyinSms = !shopNeedsPassword(chosenPlatform, account);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      let browserProfile: ShopBrowserProfile | null = null;
      if (browserMode === 'bitbrowser') {
        const picked = bitProfiles.find((p) => p.id === bitProfileId);
        if (!bitProfileId) {
          throw Error('请选择要绑定的比特浏览器 Chrome 窗口');
        }
        if (picked && !picked.cdpSupported) {
          throw Error('所选比特窗口不是 Chrome 内核，暂不支持免扩展直连，请改选 Chrome 内核窗口');
        }
        browserProfile = {
          provider: 'bitbrowser',
          profileId: bitProfileId,
          profileSeq: picked?.seq ?? bitProfileSnap.seq ?? initial?.browserProfile?.profileSeq,
          profileName: picked?.name ?? bitProfileSnap.name ?? initial?.browserProfile?.profileName,
        };
      }
      const name = resolveShopName(form.name);
      const workspace = await window.desktop.saveShop({
        ...form,
        name,
        account,
        password: douyinSms ? '' : form.password,
        platform: chosenPlatform,
        browserProfile,
        ...(chosenPlatform === 'douyin' ? { loginMode: douyinSms ? 'sms' : 'password' } : {}),
      });
      setForm((f) => ({ ...f, password: '' }));
      // 服务端会把账号归一化，回查必须按归一化键，不能拿原文比。
      const saved = workspace.shops.find(
        (shop) => accountKey(shop.account) === accountKey(account),
      );
      if (!saved) throw Error('店铺已保存，请重新打开店铺管理核对');
      await onSaved(saved.id);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Modal
        title={initial ? '编辑店铺' : '添加店铺'}
        onClose={requestClose}
        busy={busy}
        open={!closing && !bitPickerOpen}
      >
        <form ref={formRef} onSubmit={submit}>
          <div className="modal-body shop-form compact-shop-form">
            <div className="shop-form-platform">
              <span className="platform-icon">
                <Store size={18} />
              </span>
              <h3>{meta.label}店铺</h3>
            </div>
            {!initial ? (
              <div className="platform-choice" role="radiogroup" aria-label="店铺平台">
                {PLATFORM_ORDER.map((id) => (
                  <button
                    type="button"
                    key={id}
                    role="radio"
                    aria-checked={chosenPlatform === id}
                    className={`platform-option ${chosenPlatform === id ? 'active' : ''}`}
                    disabled={busy || !PLATFORMS[id].enabled}
                    onClick={() => setChosenPlatform(id)}
                  >
                    <strong>{PLATFORMS[id].label}</strong>
                    <small>
                      {!PLATFORMS[id].enabled
                        ? '暂未开放'
                        : PLATFORMS[id].draftPublishing
                          ? '可保存商品草稿'
                          : '适配中：仅登录与核对'}
                    </small>
                  </button>
                ))}
              </div>
            ) : null}
            {!meta.enabled || !meta.draftPublishing ? (
              <p className="quiet-note">
                {!meta.enabled ? `${meta.label}暂未开放` : meta.draftPendingMessage}
              </p>
            ) : null}
            {error ? (
              <div className="error-message" role="alert">
                {error}
              </div>
            ) : null}
            <fieldset disabled={busy || !meta.enabled}>
              <label>
                店铺名称
                <input
                  data-autofocus
                  value={form.name}
                  required
                  maxLength={50}
                  placeholder={meta.namePlaceholder}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
              </label>
              <label>
                登录账号
                <input
                  value={form.account}
                  required
                  maxLength={100}
                  autoComplete="username"
                  aria-describedby={!initial ? 'account-format' : undefined}
                  placeholder={meta.accountExample}
                  onChange={(e) => setForm((f) => ({ ...f, account: e.target.value }))}
                />
              </label>
              {douyinSms ? (
                <p className="quiet-note" id="douyin-sms-note">
                  手机号登录用短信验证码，不用密码：执行时会打开浏览器，点「发送验证码」后由你输入验证码。
                </p>
              ) : (
                <label>
                  登录密码
                  <input
                    value={form.password}
                    type="password"
                    required={!initial || initial.account !== form.account}
                    maxLength={256}
                    autoComplete="new-password"
                    placeholder={initial ? '留空保留已保存密码' : '填写该账号的登录密码'}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                  />
                </label>
              )}
              <label>
                连接方式
                <select
                  value={browserMode}
                  onChange={(e) =>
                    setBrowserMode(e.target.value === 'bitbrowser' ? 'bitbrowser' : 'extension')
                  }
                >
                  <option value="bitbrowser">比特浏览器（默认 · 免扩展 CDP 直连）</option>
                  <option value="extension">系统浏览器（扩展兼容模式）</option>
                </select>
              </label>
              {browserMode === 'bitbrowser' ? (
                <div className="shop-form-row">
                  <span className="shop-form-label">比特窗口</span>
                  <div className="shop-bit-field">
                    {(() => {
                      const picked = bitProfiles.find((p) => p.id === bitProfileId);
                      const seq =
                        picked?.seq ?? bitProfileSnap.seq ?? initial?.browserProfile?.profileSeq;
                      const winName =
                        picked?.name || bitProfileSnap.name || initial?.browserProfile?.profileName;
                      return (
                        <div
                          className={`shop-bit-selector-card ${bitProfileId ? 'is-picked' : ''}`}
                        >
                          {bitProfileId ? (
                            <div className="shop-bit-selected-info">
                              <span className="bit-seq-badge">
                                {seq !== undefined ? `Bit #${seq}` : 'Bit'}
                              </span>
                              <div className="shop-bit-selected-copy">
                                <strong>{winName || bitProfileId}</strong>
                                <span>
                                  {picked?.running
                                    ? `运行中${picked.debugPort ? ` · :${picked.debugPort}` : ''}`
                                    : picked?.remark ||
                                      (bitLoading ? '正在同步窗口状态…' : '已选择免扩展直连窗口')}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="shop-bit-empty-copy">
                              <strong>
                                {bitLoading
                                  ? '正在读取本机比特浏览器窗口…'
                                  : '尚未选择比特浏览器窗口'}
                              </strong>
                              <span>
                                {bitAvailable
                                  ? `本机共检测到 ${bitProfiles.length} 个窗口，点右侧按钮搜索并选择`
                                  : bitNotice || '启动比特浏览器客户端后可搜索并绑定窗口'}
                              </span>
                            </div>
                          )}
                          <button
                            type="button"
                            className={`button ${bitProfileId ? '' : 'primary'}`}
                            disabled={busy}
                            onClick={() => {
                              setBitPickerOpen(true);
                              void loadBitProfiles();
                            }}
                          >
                            <Link2 size={14} strokeWidth={1.75} aria-hidden="true" />
                            {bitProfileId ? '更换窗口' : '选择窗口'}
                          </button>
                        </div>
                      );
                    })()}
                    <span className="shop-field-hint">
                      {bitNotice || '支持按编号、名称、备注搜索；仅 Chrome 内核窗口支持免扩展直连'}
                    </span>
                  </div>
                </div>
              ) : null}
            </fieldset>
            <div className="shop-form-footnotes">
              {accountHint || !initial ? (
                <p className="quiet-note" id="account-format">
                  {accountHint || meta.accountHint}
                </p>
              ) : null}
              {initial?.mallId && initial?.userId ? (
                <p className="quiet-note">
                  已绑定后台店铺 {initial.mallId} · 账号 {initial.userId}
                  ；核对时比较这两个编号，不再看页面文字。更换登录账号后需重新登录核对一次。
                </p>
              ) : null}
              {douyinSms ? (
                <p className="quiet-note">
                  同一手机号可以存多家抖店：每家单独一条记录，靠「核对登录」按浏览器当前店铺记住编号；
                  两家都还没核对过时会先挡住第二条，避免之后互相抢。
                </p>
              ) : null}
              <p className="quiet-note">
                {douyinSms
                  ? '本机不保存这个账号的密码；登录状态靠浏览器里的抖店后台。'
                  : encryptionAvailable
                    ? initial
                      ? '密码由系统加密保存；留空保留原密码，更换账号需重填。'
                      : '密码由系统加密保存在本机，列表中不会显示。'
                    : '系统加密服务不可用，暂时无法保存新密码。'}
              </p>
            </div>
          </div>
          <footer className="modal-foot">
            <span />
            <div className="button-group">
              <button type="button" className="button" onClick={requestClose} disabled={busy}>
                取消
              </button>
              <button
                className="button primary"
                type="submit"
                disabled={busy || !meta.enabled || (!encryptionAvailable && !!form.password)}
              >
                {busy ? '保存中…' : '保存店铺'}
              </button>
            </div>
          </footer>
        </form>
      </Modal>
      {bitPickerOpen ? (
        <BitBrowserPickerModal
          title={
            form.name.trim() ? `为「${form.name.trim()}」选择浏览器编号` : '选择比特浏览器窗口'
          }
          shopName={form.name.trim() || initial?.name || '新建店铺'}
          shopAccount={form.account.trim() || initial?.account || ''}
          platform={chosenPlatform}
          currentProfileId={bitProfileId || undefined}
          shops={shops}
          excludeShopId={initial?.id}
          profiles={bitProfiles}
          available={bitAvailable}
          loading={bitLoading}
          errorMessage={bitNotice}
          confirmLabel="确认选择"
          onRefresh={loadBitProfiles}
          onConfirm={(profile) => {
            setBitProfileId(profile.id);
            setBitProfileSnap({ seq: profile.seq, name: profile.name });
            setBitPickerOpen(false);
          }}
          onClose={() => setBitPickerOpen(false)}
        />
      ) : null}
      {closing ? (
        <Modal
          title="店铺信息尚未保存"
          role="alertdialog"
          onClose={() => setClosing(false)}
          footer={
            <div className="close-actions">
              <button className="button" data-autofocus onClick={() => setClosing(false)}>
                继续填写
              </button>
              <button className="button danger-text" onClick={onClose}>
                放弃修改
              </button>
              <button
                className="button primary"
                onClick={() => {
                  setClosing(false);
                  formRef.current?.requestSubmit();
                }}
              >
                保存店铺
              </button>
            </div>
          }
        >
          <div className="modal-body">
            <p>关闭将丢失本次填写的账号和密码。可以保存店铺，或返回继续填写。</p>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
type ShopRuleDraft = {
  priceMode: ShopListingPriceMode;
  priceValue: string;
  priceEnding: ShopListingPriceEnding;
  mainImageOrder: ShopMainImageOrder;
  skuCodePrefix: string;
  titlePrefix: string;
  titleSuffix: string;
};

const EMPTY_SHOP_RULE_DRAFT: ShopRuleDraft = {
  priceMode: 'none',
  priceValue: '',
  priceEnding: 'none',
  mainImageOrder: 'keep',
  skuCodePrefix: '',
  titlePrefix: '',
  titleSuffix: '',
};

function draftToRule(draft?: ShopRuleDraft): ShopListingRule | undefined {
  if (!draft) return undefined;
  return normalizeShopListingRule({
    priceMode: draft.priceMode,
    ...(draft.priceMode !== 'none' && draft.priceValue.trim() !== ''
      ? { priceValue: Number(draft.priceValue) }
      : {}),
    priceEnding: draft.priceEnding,
    mainImageOrder: draft.mainImageOrder,
    skuCodePrefix: draft.skuCodePrefix,
    titlePrefix: draft.titlePrefix,
    titleSuffix: draft.titleSuffix,
  });
}

export type ShopPickerSelection = {
  shopId: string;
  listingRule?: ShopListingRule | null;
};

export function ShopPicker({
  shops,
  count,
  onClose,
  onPrepared,
  encryptionAvailable,
  onShopSaved,
}: {
  shops: Shop[];
  count: number;
  onClose: () => void;
  onPrepared: (selections: ShopPickerSelection[]) => Promise<void>;
  encryptionAvailable: boolean;
  onShopSaved: (id: string) => Promise<void>;
}) {
  const [chosenIds, setChosenIds] = useState<string[]>([]);
  const [diffEnabled, setDiffEnabled] = useState(false);
  const [activeRuleShopId, setActiveRuleShopId] = useState('');
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, ShopRuleDraft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);

  const selectedShops = chosenIds
    .map((id) => shops.find((s) => s.id === id))
    .filter((s): s is Shop => Boolean(s));
  const isMultiShop = selectedShops.length >= 2;
  const effectiveActiveShopId = selectedShops.some((s) => s.id === activeRuleShopId)
    ? activeRuleShopId
    : selectedShops[0]?.id || '';
  const activeDraft = ruleDrafts[effectiveActiveShopId] || EMPTY_SHOP_RULE_DRAFT;

  const extensionShopCount = selectedShops.filter(
    (s) => s.browserProfile?.provider !== 'bitbrowser',
  ).length;
  const duplicateBitProfile = (() => {
    const seen = new Set<string>();
    for (const s of selectedShops) {
      if (s.browserProfile?.provider === 'bitbrowser' && s.browserProfile.profileId) {
        if (seen.has(s.browserProfile.profileId)) return true;
        seen.add(s.browserProfile.profileId);
      }
    }
    return false;
  })();
  const hasChannelConflict = isMultiShop && (extensionShopCount >= 2 || duplicateBitProfile);

  const invalidSelected = selectedShops.find((s) => {
    const m = platformMeta(s.platform);
    return !m.enabled || !m.draftPublishing;
  });

  const toggleShop = (shopId: string) => {
    setChosenIds((prev) => {
      const exists = prev.includes(shopId);
      const next = exists ? prev.filter((id) => id !== shopId) : [...prev, shopId];
      if (!exists && next.length === 2) {
        setActiveRuleShopId(shopId);
      }
      return next;
    });
  };

  const updateActiveDraft = (patch: Partial<ShopRuleDraft>) => {
    if (!effectiveActiveShopId) return;
    setRuleDrafts((prev) => ({
      ...prev,
      [effectiveActiveShopId]: {
        ...(prev[effectiveActiveShopId] || EMPTY_SHOP_RULE_DRAFT),
        ...patch,
      },
    }));
  };

  const applyAutoDifferentiate = () => {
    const orders: ShopMainImageOrder[] = ['keep', 'rotate', 'shuffle_rest', 'shuffle_all'];
    const nextDrafts: Record<string, ShopRuleDraft> = { ...ruleDrafts };
    selectedShops.forEach((shop, idx) => {
      if (idx === 0) {
        nextDrafts[shop.id] = { ...EMPTY_SHOP_RULE_DRAFT };
      } else {
        const pickedOrder = orders[idx % orders.length];
        nextDrafts[shop.id] = {
          priceMode: 'none',
          priceValue: '',
          priceEnding: 'none',
          mainImageOrder: pickedOrder === 'keep' ? 'rotate' : pickedOrder,
          skuCodePrefix: `S${idx + 1}-`,
          titlePrefix: '',
          titleSuffix: '',
        };
      }
    });
    setRuleDrafts(nextDrafts);
    setDiffEnabled(true);
    if (selectedShops[1]) setActiveRuleShopId(selectedShops[1].id);
  };

  let activePricePreview = '';
  let activeRuleError = '';
  try {
    const normalizedRule = draftToRule(activeDraft);
    if (
      normalizedRule &&
      ((normalizedRule.priceMode && normalizedRule.priceMode !== 'none') ||
        (normalizedRule.priceEnding && normalizedRule.priceEnding !== 'none'))
    ) {
      activePricePreview = `调价示例：原价 ¥199 → 铺货价 ¥${adjustPriceByRule('199', normalizedRule)}`;
    }
  } catch (e) {
    activeRuleError = (e as Error).message;
  }

  return (
    <>
      <Modal
        title="选择目标店铺"
        subtitle={`已选 ${count} 件商品，可单选 1 家或多选多家店铺并发上新。`}
        onClose={onClose}
        busy={busy || adding}
        footer={
          <>
            <span className="footer-note">
              {invalidSelected
                ? !platformMeta(invalidSelected.platform).enabled
                  ? `${platformMeta(invalidSelected.platform).label}暂未开放`
                  : platformMeta(invalidSelected.platform).draftPendingMessage
                : hasChannelConflict
                  ? '多店并发需各自绑定独立比特窗口，不能共用扩展或同一窗口'
                  : isMultiShop
                    ? `将并发向 ${selectedShops.length} 家店铺填写并保存草稿${diffEnabled ? '（已启用差异化防重）' : ''}`
                    : '默认通过已绑定的比特浏览器窗口填写并保存到后台草稿箱'}
            </span>
            <button
              className="button primary"
              disabled={
                !selectedShops.length ||
                busy ||
                adding ||
                Boolean(invalidSelected) ||
                hasChannelConflict
              }
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  const selections: ShopPickerSelection[] = selectedShops.map((shop) => {
                    if (!isMultiShop || !diffEnabled) {
                      return { shopId: shop.id, listingRule: null };
                    }
                    const rule = draftToRule(ruleDrafts[shop.id]) ?? null;
                    return { shopId: shop.id, listingRule: rule };
                  });
                  await onPrepared(selections);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy
                ? '启动中…'
                : isMultiShop
                  ? `并发启动 ${selectedShops.length} 家店铺并保存草稿`
                  : '开始填写并保存草稿'}
            </button>
          </>
        }
      >
        <div className="modal-body shop-picker-body">
          {error ? (
            <div className="error-message" role="alert">
              {error}
            </div>
          ) : null}
          <div className="picker-heading">
            <span>
              {shops.length
                ? `已保存 ${shops.length} 家店铺${selectedShops.length ? ` · 已勾选 ${selectedShops.length} 家` : ''}`
                : '还没有保存店铺'}
            </span>
            <button className="text-button" disabled={busy} onClick={() => setAdding(true)}>
              <Plus size={16} />
              添加店铺
            </button>
          </div>
          {shops.length ? (
            <div className="shop-options">
              {shops.map((shop) => {
                const platformId = normalizePlatform(shop.platform);
                const shopMeta = platformMeta(platformId);
                const platformGlyph =
                  platformId === 'pdd' ? '拼' : platformId === 'taobao' ? '淘' : '抖';
                const boundId = shop.douyinShopId || (shop.mallId ? String(shop.mallId) : '');
                const checked = chosenIds.includes(shop.id);
                const disabledShop = busy || !shopMeta.enabled || !shopMeta.draftPublishing;
                const statusTone = !shopMeta.enabled
                  ? 'neutral'
                  : shopMeta.draftPublishing
                    ? 'ready'
                    : 'neutral';
                const statusText = !shopMeta.enabled
                  ? '暂未开放'
                  : shopMeta.draftPublishing
                    ? shop.browserProfile?.provider === 'bitbrowser'
                      ? `比特 #${shop.browserProfile.profileSeq ?? ''}`
                      : shopCanLoginWithoutPassword(platformId, shop.account, shop.loginMode)
                        ? '短信登录可用'
                        : '扩展兼容'
                    : '仅登录与核对';
                return (
                  <label
                    className={`shop-option ${checked ? 'selected' : ''} ${
                      !shopMeta.enabled || !shopMeta.draftPublishing ? 'disabled' : ''
                    }`}
                    key={shop.id}
                  >
                    <input
                      type="checkbox"
                      name="target-shop"
                      value={shop.id}
                      checked={checked}
                      disabled={disabledShop}
                      onChange={() => toggleShop(shop.id)}
                    />
                    <span className={`platform-icon platform-${platformId}`} aria-hidden="true">
                      {platformGlyph}
                    </span>
                    <div className="shop-option-body">
                      <strong>
                        <span className="shop-option-name">{shop.name}</span>
                        <span className="shop-option-platform">{shopMeta.label}</span>
                      </strong>
                      <span className="shop-option-meta">
                        <span>{maskAccount(shop.account)}</span>
                        <span className="shop-option-sep" aria-hidden="true">
                          ·
                        </span>
                        {(() => {
                          const bind = shopBindMeta(shop, platformId, boundId);
                          return (
                            <span
                              className={bind.bound ? 'shop-option-bound' : 'shop-option-unbound'}
                            >
                              {bind.label}
                            </span>
                          );
                        })()}
                      </span>
                    </div>
                    <span className={`status ${statusTone}`}>{statusText}</span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p>
              点击“添加店铺”保存账号（抖店手机号用短信验证码，不用密码），完成后会回到这里并选中新店铺。
            </p>
          )}
          {hasChannelConflict ? (
            <div className="error-message" role="alert">
              {duplicateBitProfile
                ? '所选多家店铺绑定了同一个比特窗口，并发上新前请为每家店铺分配独立的比特 Chrome 窗口。'
                : '检测到 2 家以上所选店铺使用「系统浏览器（扩展兼容模式）」，并发上新请先在店铺管理绑定独立的比特浏览器窗口。'}
            </div>
          ) : null}
          {isMultiShop ? (
            <section className="picker-diff-card" aria-label="多店同时上新差异化设置">
              <div className="picker-diff-head">
                <label className="picker-diff-toggle">
                  <input
                    type="checkbox"
                    checked={diffEnabled}
                    onChange={(e) => setDiffEnabled(e.target.checked)}
                  />
                  <div>
                    <strong>多店同时上新 · 差异化调价与防同质化（可选）</strong>
                    <span>
                      已选 {selectedShops.length}{' '}
                      家店铺，可按店差异化改价、轮换首图与加前缀，避免同款判重
                    </span>
                  </div>
                </label>
                <button
                  type="button"
                  className="button picker-diff-auto-btn"
                  disabled={busy}
                  onClick={applyAutoDifferentiate}
                >
                  一键防重
                </button>
              </div>
              {diffEnabled ? (
                <div className="picker-diff-body">
                  <div
                    className="picker-diff-tabs"
                    role="tablist"
                    aria-label="按店铺配置差异化规则"
                  >
                    {selectedShops.map((shop, idx) => {
                      const isActive = shop.id === effectiveActiveShopId;
                      let summary = '';
                      try {
                        summary = describeShopListingRule(draftToRule(ruleDrafts[shop.id]));
                      } catch {
                        summary = '配置待修正';
                      }
                      return (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          key={shop.id}
                          className={`picker-diff-tab ${isActive ? 'active' : ''}`}
                          onClick={() => setActiveRuleShopId(shop.id)}
                        >
                          <span className="picker-diff-tab-title">
                            {idx + 1}. {shop.name}
                          </span>
                          <span className={`picker-diff-tab-tag ${summary ? 'has-rule' : ''}`}>
                            {summary ? '已设规则' : '原资料'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="shop-rule-grid picker-diff-grid">
                    <div className="shop-rule-row shop-rule-row-2">
                      <label>
                        <span>价格调整</span>
                        <select
                          value={activeDraft.priceMode}
                          onChange={(e) =>
                            updateActiveDraft({
                              priceMode: e.target.value as ShopListingPriceMode,
                            })
                          }
                        >
                          <option value="none">不调价（按原资料）</option>
                          <option value="percent">按比例涨跌（%）</option>
                          <option value="fixed">固定加减金额（元）</option>
                        </select>
                      </label>
                      <label>
                        <span>
                          {activeDraft.priceMode === 'percent'
                            ? '涨跌幅度（%，可填负数）'
                            : activeDraft.priceMode === 'fixed'
                              ? '加减金额（元，可填负数）'
                              : '调价值'}
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          disabled={activeDraft.priceMode === 'none'}
                          value={activeDraft.priceValue}
                          placeholder={
                            activeDraft.priceMode === 'percent'
                              ? '如 10 表示 +10%'
                              : '如 15 表示 +15元'
                          }
                          onChange={(e) => updateActiveDraft({ priceValue: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="shop-rule-row shop-rule-row-2">
                      <label>
                        <span>价格尾数规则</span>
                        <select
                          value={activeDraft.priceEnding}
                          onChange={(e) =>
                            updateActiveDraft({
                              priceEnding: e.target.value as ShopListingPriceEnding,
                            })
                          }
                        >
                          <option value="none">不处理尾数</option>
                          <option value="int">保留整元（四舍五入）</option>
                          <option value=".9">统一 .9 尾数</option>
                          <option value=".8">统一 .8 尾数</option>
                          <option value=".99">统一 .99 尾数</option>
                        </select>
                      </label>
                      <label>
                        <span>主图防同质化顺序</span>
                        <select
                          value={activeDraft.mainImageOrder}
                          onChange={(e) =>
                            updateActiveDraft({
                              mainImageOrder: e.target.value as ShopMainImageOrder,
                            })
                          }
                        >
                          <option value="keep">保持原图顺序</option>
                          <option value="rotate">按店铺轮换首图</option>
                          <option value="shuffle_rest">保留首图，副图重排</option>
                          <option value="shuffle_all">全部主图按店重排</option>
                        </select>
                      </label>
                    </div>
                    <div className="shop-rule-row shop-rule-row-3">
                      <label>
                        <span>SKU 编码前缀</span>
                        <input
                          maxLength={20}
                          value={activeDraft.skuCodePrefix}
                          placeholder="如 S2-"
                          onChange={(e) => updateActiveDraft({ skuCodePrefix: e.target.value })}
                        />
                      </label>
                      <label>
                        <span>标题前缀</span>
                        <input
                          maxLength={16}
                          value={activeDraft.titlePrefix}
                          placeholder="如 【热销】"
                          onChange={(e) => updateActiveDraft({ titlePrefix: e.target.value })}
                        />
                      </label>
                      <label>
                        <span>标题后缀</span>
                        <input
                          maxLength={16}
                          value={activeDraft.titleSuffix}
                          placeholder="如 现货"
                          onChange={(e) => updateActiveDraft({ titleSuffix: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="picker-diff-foot">
                      <p className={`shop-rule-note ${activeRuleError ? 'is-error' : ''}`}>
                        {activeRuleError ||
                          activePricePreview ||
                          '仅对本次多店上新快照生效，绝不修改商品库原资料；标题超长时自动截断正文。'}
                      </p>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => updateActiveDraft({ ...EMPTY_SHOP_RULE_DRAFT })}
                      >
                        重置本店
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
          <div className="connection-note">
            <AlertCircle size={16} />
            <p>
              默认通过各店铺绑定的比特浏览器 Chrome
              窗口免扩展直连，勾选多家店铺可一键并发上新；已有正确登录状态时直接继续。
            </p>
          </div>
          {selectedShops.length && !invalidSelected ? (
            <section className="preflight-note">
              <strong>所选店铺执行前还需核验</strong>
              <ul>
                <li>店铺登录身份与品牌可选项</li>
                <li>类目属性、规格选项与图片要求</li>
                <li>该店铺的运费模板、发货与售后承诺</li>
                <li>满件折扣及折后价格</li>
              </ul>
              <p>
                执行时逐项核对后台资料；品牌资质与最终发布审核不在草稿核验范围。运费模板须确认；折扣留空时沿用后台设置。
              </p>
            </section>
          ) : null}
        </div>
      </Modal>
      {adding ? (
        <ShopEditor
          shops={shops}
          encryptionAvailable={encryptionAvailable}
          onClose={() => setAdding(false)}
          onSaved={async (id) => {
            await onShopSaved(id);
            setChosenIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
          }}
        />
      ) : null}
    </>
  );
}
export const maskAccount = (account: string) =>
  /^\d{11}$/.test(account) ? `${account.slice(0, 3)}****${account.slice(-4)}` : account;

function shopBindMeta(shop: Shop, platformId: PlatformId, boundId: string) {
  if (boundId) {
    return { bound: true, label: `ID ${boundId}`, title: '已绑定后台店铺编号' };
  }
  if (shop.loginObservation?.status === 'verified' || shop.boundAt) {
    return {
      bound: true,
      label: platformId === 'taobao' ? '已核对千牛身份' : '已核对登录',
      title: '已通过后台身份核对',
    };
  }
  if (platformId === 'taobao') {
    return { bound: true, label: '按店名核对', title: '淘宝按千牛后台店铺名核对' };
  }
  return { bound: false, label: '待核对绑定', title: '尚未核对后台店铺绑定' };
}

/**
 * 到店安装：表格里填的是意图（要不要装、装到店还是到家、用哪个模板），
 * 这里让人在保存前看见它，必要时就地改。模板名留到执行时换 SIST_ 编号，
 * 解析结果落在 apiDraft.installTemplateId，已经解析过就把编号显示出来。
 */
function InstallEditor(props: { product: Product; update: (fn: (p: Product) => Product) => void }) {
  const { product, update } = props;
  const taobao = Boolean(product.taobao);
  const install = product.install;
  const total = product.skus.length;
  const withRim = product.skus.filter((sku) => sku.rim).length;
  // 开着到店安装却有空行时，打开就按规格补上——后台那一列是必填，没必要让人逐行点。
  useEffect(() => {
    if (taobao || !install || total === 0 || withRim === total) return;
    update((p) => ({
      ...p,
      skus: p.skus.map((sku) =>
        sku.rim
          ? sku
          : {
              ...sku,
              rim:
                rimDiameterLabel(...(sku.options || []).map((option) => option.value), p.title) ||
                '',
            },
      ),
    }));
  }, [taobao, Boolean(install), total, withRim]);
  // 后台模板做成下拉：名字每次都不一样，运营不该记 SIST_ 编号。
  const [templates, setTemplates] = useState<{ label: string; value: string }[]>([]);
  const [templateNote, setTemplateNote] = useState('');
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const readTemplates = async () => {
    setLoadingTemplates(true);
    setTemplateNote('');
    try {
      const list = await window.desktop.installTemplates(product.id);
      setTemplates(list);
      if (!list.length) setTemplateNote('后台一个模板也没有，请先到拼多多后台新建到店安装模板。');
      else if (list.length === 1) {
        applyTemplate(list[0]);
        setTemplateNote(`后台只有一个模板「${list[0].label}」，已经选上并记到这家店了。`);
      } else
        setTemplateNote(`读到 ${list.length} 个模板，选一个就会记到这家店，下次新建商品自动带上。`);
    } catch (error) {
      // 主进程抛错经 IPC 会被包一层 "Error invoking remote method 'x': Error: ..."，界面上只留原因。
      const text = error instanceof Error ? error.message : String(error);
      setTemplateNote(text.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    } finally {
      setLoadingTemplates(false);
    }
  };
  const applyTemplate = (option: { label: string; value: string }) => {
    update((p) => ({
      ...p,
      install: {
        delivery: p.install?.delivery ?? 'store',
        template: option.value,
      },
    }));
    void window.desktop
      .bindInstallTemplate(product.id, { id: option.value, label: option.label })
      .catch(() => undefined);
  };
  if (taobao) return null;
  const patch = (field: 'delivery' | 'template', value: string) =>
    update((p) => ({
      ...p,
      install: {
        delivery:
          field === 'delivery' ? (value as 'store' | 'home') : (p.install?.delivery ?? 'store'),
        template: field === 'template' ? value : (p.install?.template ?? ''),
      },
    }));
  return (
    <>
      <div className="section-title">
        <h3>到店安装</h3>
      </div>
      {install ? (
        <div className="install-block">
          <div className="field-grid">
            <label>
              安装类型
              <select value={install.delivery} onChange={(e) => patch('delivery', e.target.value)}>
                <option value="store">配送到店</option>
                <option value="home">配送到家</option>
              </select>
            </label>
            <label>
              后台模板
              <select
                value={install.template}
                onChange={(e) => {
                  const picked = templates.find((option) => option.value === e.target.value);
                  if (picked) applyTemplate(picked);
                  else patch('template', e.target.value);
                }}
              >
                <option value="">点右边「读取后台模板」再选</option>
                {install.template &&
                !templates.some((option) => option.value === install.template) ? (
                  <option value={install.template}>{install.template}</option>
                ) : null}
                {templates.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="install-foot">
            <p className="quiet-note">
              {withRim < total
                ? `轮辋直径 ${withRim}/${total} 行已填，缺的行后台会拒绝提交。`
                : `轮辋直径 ${total} 行齐全。`}
              {
                ' 执行时按名称到后台下拉里换成 SIST_ 开头模板编号，换不到会停下来告诉你后台有哪些模板。'
              }
            </p>
            <button
              type="button"
              className="button"
              onClick={() =>
                update((p) => ({
                  ...p,
                  skus: p.skus.map((sku) =>
                    sku.rim
                      ? sku
                      : {
                          ...sku,
                          rim:
                            rimDiameterLabel(
                              ...(sku.options || []).map((option) => option.value),
                              p.title,
                            ) || '',
                        },
                  ),
                }))
              }
            >
              按规格自动填轮辋直径
            </button>
            <button
              type="button"
              className="button"
              disabled={loadingTemplates}
              onClick={() => void readTemplates()}
            >
              {loadingTemplates ? '读取中…' : '读取后台模板'}
            </button>
          </div>
          {templateNote ? <p className="quiet-note">{templateNote}</p> : null}
        </div>
      ) : (
        <div className="install-block install-empty">
          <div className="install-copy">
            <strong>未开启</strong>
            <p className="quiet-note">
              表格「到店安装」填「是」即开启。开启后后台的「价格及库存」会多出一列必填的轮辋直径。
            </p>
          </div>
          <button
            type="button"
            className="button"
            onClick={() => update((p) => ({ ...p, install: { delivery: 'store', template: '' } }))}
          >
            开启到店安装
          </button>
        </div>
      )}
    </>
  );
}
