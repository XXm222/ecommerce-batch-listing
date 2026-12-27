import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ImagePlus,
  LayoutGrid,
  List,
  LoaderCircle,
  RefreshCw,
  Settings2,
  Sparkles,
  Upload,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import { Modal } from './components';
import { AiImageProviderModal } from './AiImageProviderModal';
import { PLATFORM_ORDER, platformMeta, type PlatformId } from './platforms';
import { AI_IMAGE_TEMPLATE_LABELS, detectAiImageTemplate } from './ai-image-template';
import {
  AI_PROMPT_PRESET_CATEGORY_LABELS,
  AI_PROMPT_SLOT_KIND_LABELS,
  BUILTIN_AI_IMAGE_PROMPT_PRESETS,
  deleteCustomAiPromptPreset,
  deleteCustomAiSuitePreset,
  loadCustomAiPromptPresets,
  loadCustomAiSuitePresets,
  renderAiImagePromptPreset,
  saveCustomAiPromptPreset,
  saveCustomAiSuitePreset,
  type AiImagePromptPreset,
  type AiPromptPresetCategory,
  type AiPromptSlotKind,
  type CustomAiSuitePreset,
} from './ai-image-prompt-presets';
import { AI_PROMPT_PRESET_PREVIEW_URLS } from './ai-image-preset-previews';
import { isDouyinProduct, isTaobaoProduct } from './domain';
import type {
  AiImageCommitResult,
  AiImageSlotGroup,
  AiImageSlotPlan,
  AiImageStyleId,
  AiImageTemplateId,
  Asset,
  ImageProviderSettings,
  Product,
} from './types';

type StudioSlotState = AiImageSlotPlan & {
  platform: PlatformId;
  status: 'planned' | 'generating' | 'done' | 'error';
  asset?: Asset;
  error?: string;
  durationMs?: number;
};

const TEMPLATE_OPTIONS: { id: AiImageTemplateId; label: string; desc: string }[] = [
  { id: 'auto', label: '自动识别（推荐）', desc: '根据产品说明自动匹配最佳品类套图模板' },
  { id: 'general', label: '通用爆款', desc: '全品类黄金五图 + AIDA 详情骨架' },
  { id: 'home', label: '家居百货', desc: '暖光实景台面 + 材质收纳特写' },
  { id: 'electronics', label: '3C 数码', desc: '科技轮廓光 + 参数卖点拆解' },
  { id: 'beauty_health', label: '美妆医药', desc: '洁净通透光感 + 成分与包装细节' },
  { id: 'apparel', label: '服饰鞋包', desc: '杂志穿搭光影 + 面料走线微距' },
  { id: 'food', label: '食品冲饮', desc: '食欲暖光 + 原料与开袋质感' },
];

const STYLE_OPTIONS: { id: AiImageStyleId; label: string }[] = [
  { id: 'ecommerce', label: '高点击电商风' },
  { id: 'minimal', label: '极简棚拍' },
  { id: 'premium', label: '高端质感' },
  { id: 'warm', label: '家居生活' },
  { id: 'whitebg', label: '纯白底合规' },
];

type Props = {
  products: Product[];
  onCommitted: (result: AiImageCommitResult, extraCommittedCount?: number) => void;
  onNotice: (text: string) => void;
};

export function AiImageStudio({ products, onCommitted, onNotice }: Props) {
  const [providerSettings, setProviderSettings] = useState<ImageProviderSettings | null>(null);
  const [providerModalOpen, setProviderModalOpen] = useState(false);

  // 极简核心输入（无脑化：多选平台 + 上传实拍图 + 写产品说明）
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>(['pdd']);
  const [activePlatform, setActivePlatform] = useState<PlatformId>('pdd');
  const [refAssets, setRefAssets] = useState<Asset[]>([]);
  const [primaryRefId, setPrimaryRefId] = useState('');
  const [styleRefAsset, setStyleRefAsset] = useState<Asset | null>(null);
  const [distillingStyle, setDistillingStyle] = useState(false);
  const [libraryStylePickerMode, setLibraryStylePickerMode] = useState<null | 'styleRef' | 'suite'>(
    null,
  );
  const [libraryStyleProductId, setLibraryStyleProductId] = useState('');
  const [distillingSuite, setDistillingSuite] = useState(false);
  const [customSuites, setCustomSuites] = useState<CustomAiSuitePreset[]>(() =>
    loadCustomAiSuitePresets(),
  );
  const [productDescription, setProductDescription] = useState('');
  const [platformTitles, setPlatformTitles] = useState<Partial<Record<PlatformId, string>>>({});
  const [douyinShortTitle, setDouyinShortTitle] = useState('');
  const [generatingTitles, setGeneratingTitles] = useState(false);

  // 可选：从商品库一键带入
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState('');

  // 默认已配好的高级选项（折叠隐藏，不打扰常规使用）
  const [templateId, setTemplateId] = useState<AiImageTemplateId>('auto');
  const [style, setStyle] = useState<AiImageStyleId>('ecommerce');
  const [renderText, setRenderText] = useState(true);
  const [mainCount, setMainCount] = useState(5);
  const [detailCount, setDetailCount] = useState(4);
  const [tbThreeToFour, setTbThreeToFour] = useState(true);
  const [tbWhiteBg, setTbWhiteBg] = useState(true);
  const [tbUsp, setTbUsp] = useState(false);
  const [code, setCode] = useState('');
  const [spec, setSpec] = useState('');
  const [groupPrice, setGroupPrice] = useState('');
  const [stock, setStock] = useState('100');

  // 右侧画布状态
  const [canvasView, setCanvasView] = useState<'gallery' | 'storyboard' | 'presets'>('gallery');
  const [activeTab, setActiveTab] = useState<'all' | 'main' | 'detail' | 'extra'>('all');
  const [slots, setSlots] = useState<StudioSlotState[]>([]);
  const [drawerSlotId, setDrawerSlotId] = useState<string | null>(null);
  const [lightboxSlot, setLightboxSlot] = useState<StudioSlotState | null>(null);
  const [previewPreset, setPreviewPreset] = useState<AiImagePromptPreset | null>(null);
  const [customPresets, setCustomPresets] = useState<AiImagePromptPreset[]>(() =>
    loadCustomAiPromptPresets(),
  );
  const [presetFilter, setPresetFilter] = useState<AiPromptPresetCategory | 'all' | 'custom'>(
    'all',
  );
  const [galleryPool, setGalleryPool] = useState<AiPromptSlotKind | 'all'>('hero');
  const [pickedHeroId, setPickedHeroId] = useState<string>('lock_luxury_studio');
  const [pickedCarouselIds, setPickedCarouselIds] = useState<string[]>([
    'ecom_selling_infographic',
    'split_comparison',
  ]);
  const [pickedDetailIds, setPickedDetailIds] = useState<string[]>([
    'apparel_craft_detail',
    'tech_rim_light_poster',
  ]);
  const [distillModalOpen, setDistillModalOpen] = useState(false);
  const [distillSourceTab, setDistillSourceTab] = useState<'upload' | 'library'>('upload');
  const [distillAsset, setDistillAsset] = useState<Asset | null>(null);
  const [distillSlotChoice, setDistillSlotChoice] = useState<'auto' | AiPromptSlotKind>('auto');
  const [distillHintName, setDistillHintName] = useState('');
  const [distillDragOver, setDistillDragOver] = useState(false);
  const [distillPreview, setDistillPreview] = useState<{
    slotKind: AiPromptSlotKind;
    name: string;
    tag: string;
    desc: string;
    prompt: string;
    previewUrl: string;
    strippedEntities: string[];
  } | null>(null);
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');

  const [planning, setPlanning] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const cancelBatchRef = useRef(false);
  const slotsRef = useRef<StudioSlotState[]>(slots);
  slotsRef.current = slots;

  useEffect(() => {
    let alive = true;
    void window.desktop
      .aiImageConfigGet()
      .then((res) => {
        if (alive) setProviderSettings(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const activeProvider = useMemo(
    () =>
      providerSettings?.presets.find((p) => p.id === providerSettings.activeId) ||
      providerSettings?.presets[0],
    [providerSettings],
  );

  const detectedTemplateId = useMemo(
    () =>
      templateId === 'auto'
        ? detectAiImageTemplate(
            [productDescription, ...Object.values(platformTitles)].filter(Boolean).join(' '),
          )
        : templateId,
    [templateId, productDescription, platformTitles],
  );

  const orderedRefIds = useMemo(() => {
    if (!refAssets.length) return [];
    const primary = refAssets.find((a) => a.id === primaryRefId);
    const rest = refAssets.filter((a) => a.id !== primaryRefId);
    return [...(primary ? [primary] : []), ...rest].map((a) => a.id);
  }, [refAssets, primaryRefId]);

  const togglePlatform = (id: PlatformId) => {
    setSelectedPlatforms((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev; // 至少保留 1 个平台
        const next = prev.filter((x) => x !== id);
        if (activePlatform === id) setActivePlatform(next[0]);
        return next;
      }
      const next = PLATFORM_ORDER.filter((p) => prev.includes(p) || p === id);
      return next;
    });
  };

  const handleSelectLibraryProduct = (id: string) => {
    setSelectedProductId(id);
    const prod = products.find((p) => p.id === id);
    if (!prod) return;
    const inferredPlatform: PlatformId = isDouyinProduct(prod)
      ? 'douyin'
      : isTaobaoProduct(prod)
        ? 'taobao'
        : 'pdd';
    setSelectedPlatforms((prev) =>
      prev.includes(inferredPlatform) ? prev : [...prev, inferredPlatform],
    );
    setActivePlatform(inferredPlatform);
    setPlatformTitles((prev) => ({ ...prev, [inferredPlatform]: prod.title || '' }));
    const descLines = [
      prod.title,
      prod.category ? `品类：${prod.category}` : '',
      prod.brand && prod.brand !== '无品牌' ? `品牌：${prod.brand}` : '',
      prod.skus[0]?.spec ? `规格：${prod.skus[0].spec}` : '',
      prod.skus[0]?.group ? `售价：¥${prod.skus[0].group}` : '',
    ].filter(Boolean);
    setProductDescription(descLines.join('\n'));
    setCode(prod.code || '');
    setSpec(prod.skus[0]?.spec || '');
    setGroupPrice(prod.skus[0]?.group || '');
    setStock(prod.skus[0]?.stock || '100');

    const existingMainAssets = prod.main
      .map((name) => prod.images[name])
      .filter((a): a is Asset => Boolean(a))
      .slice(0, 5);
    if (existingMainAssets.length) {
      setRefAssets(existingMainAssets);
      setPrimaryRefId(existingMainAssets[0].id);
    }
    setShowLibraryPicker(false);
    setError('');
    onNotice(`已带入商品「${prod.code}」信息与主图作为参考`);
  };

  const handleSwitchProvider = async (id: string) => {
    try {
      const next = await window.desktop.aiImageConfigSetActive(id);
      setProviderSettings(next);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const productsWithImages = useMemo(
    () =>
      products.filter(
        (p) =>
          p.main.some((k) => Boolean(p.images[k])) ||
          p.detail.some((k) => Boolean(p.images[k])) ||
          (p.threeToFour || []).some((k) => Boolean(p.images[k])),
      ),
    [products],
  );

  const openLibraryStylePicker = (mode: 'styleRef' | 'suite') => {
    if (!productsWithImages.length) {
      setError('当前商品资料库中还没有已保存的商品图片，请先采集或导入商品，或直接选本地图片');
      return;
    }
    setError('');
    setLibraryStyleProductId((prev) =>
      productsWithImages.some((p) => p.id === prev) ? prev : productsWithImages[0].id,
    );
    setLibraryStylePickerMode(mode);
  };

  const handleDistillProductSuite = async (productId: string) => {
    if (distillingSuite || !productId) return;
    setLibraryStylePickerMode(null);
    setDistillingSuite(true);
    setError('');
    try {
      const res = await window.desktop.aiImageDistillProductSuite({ productId });
      const next = saveCustomAiSuitePreset({
        name: res.name,
        desc: res.desc,
        visualTone: res.visualTone,
        coverUrl: res.coverUrl,
        sourceLabel: `${res.sourceProductCode || '商品'}（抽样 ${res.sampledCount} 张）`,
        slots: res.slots,
      });
      setCustomSuites(next);
      setCanvasView('presets');
      onNotice(`已整套蒸馏出「${res.name}」（共 ${res.slots.length} 张主图/详情分镜），可一键套用`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDistillingSuite(false);
    }
  };

  const applyCustomSuiteToWorkspace = async (suite: CustomAiSuitePreset) => {
    if (!productDescription.trim() && !refAssets.length) {
      setError('请先在左侧上传新品实拍图或写几句「产品说明」，再套用整套爆款模板');
      return;
    }
    setError('');
    const nextTitles: Partial<Record<PlatformId, string>> = { ...platformTitles };
    // 若当前平台还没标题且写了产品说明，自动补齐基础标题
    const fallbackName = productDescription.trim().split(/\r?\n/)[0]?.slice(0, 30) || '当前商品';
    const sellingPoints = productDescription.trim().replace(/\s+/g, ' ').slice(0, 120);

    const builtSlots: StudioSlotState[] = [];
    for (const pf of selectedPlatforms) {
      const title = nextTitles[pf]?.trim() || fallbackName;
      nextTitles[pf] = title;
      suite.slots.forEach((s, idx) => {
        const isDetail = s.group === 'detail';
        const isSquare = s.aspectRatio === '1:1';
        builtSlots.push({
          id: `${pf}_suite_${s.group}_${idx + 1}`,
          platform: pf,
          group: s.group,
          role: s.role,
          aspectRatio: s.aspectRatio,
          targetWidth: isDetail ? 900 : isSquare ? 800 : 900,
          targetHeight: isDetail ? 1200 : isSquare ? 800 : 1200,
          copyText: '',
          prompt: renderAiImagePromptPreset(s.prompt, {
            productName: title,
            sellingPoints,
          }),
          enabled: true,
          status: 'planned',
        });
      });
    }
    setPlatformTitles(nextTitles);
    setSlots(builtSlots);
    slotsRef.current = builtSlots;
    setActivePlatform(selectedPlatforms[0]);
    setActiveTab('all');
    setCanvasView('gallery');
    setDrawerSlotId(builtSlots[0]?.id || null);
    onNotice(
      `已按爆款套图「${suite.name}」铺好 ${builtSlots.length} 张分镜，核对后点「开始批量生图」即可`,
    );
  };

  const libraryPickerProduct =
    productsWithImages.find((p) => p.id === libraryStyleProductId) || productsWithImages[0] || null;

  const libraryPickerGroups = useMemo(() => {
    if (!libraryPickerProduct) return [];
    const pick = (names: string[] | undefined) =>
      (names || [])
        .map((n) => libraryPickerProduct.images[n])
        .filter((a): a is Asset => Boolean(a));
    return [
      { label: '宝贝详情图', assets: pick(libraryPickerProduct.detail) },
      { label: '商品主图', assets: pick(libraryPickerProduct.main) },
      {
        label: '3:4 / 其他图位',
        assets: [
          ...pick(libraryPickerProduct.threeToFour),
          ...pick(libraryPickerProduct.whiteBg),
          ...pick(libraryPickerProduct.usp),
        ],
      },
    ].filter((g) => g.assets.length > 0);
  }, [libraryPickerProduct]);

  const handleSelectLibraryStyleAsset = (asset: Asset) => {
    const mode = libraryStylePickerMode;
    setLibraryStylePickerMode(null);
    if (mode === 'styleRef') {
      setStyleRefAsset(asset);
      onNotice('已选用商品库图片作为风格参考图：生图时将锁产品外观、抄此图光影构图');
    }
  };

  const handlePickStyleRef = async () => {
    setError('');
    try {
      const asset = await window.desktop.aiImagePickLocalResult();
      if (!asset) return;
      setStyleRefAsset(asset);
      onNotice('已设置风格参考图：生图时将锁定产品实拍图外观，同时复刻该图构图与光影');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const openDistillModal = (initialPool?: 'auto' | AiPromptSlotKind) => {
    setError('');
    setDistillPreview(null);
    setDistillAsset(null);
    setDistillHintName('');
    setDistillSlotChoice(initialPool || (galleryPool === 'all' ? 'auto' : galleryPool));
    setDistillSourceTab('upload');
    if (productsWithImages.length) {
      setLibraryStyleProductId((prev) =>
        productsWithImages.some((p) => p.id === prev) ? prev : productsWithImages[0].id,
      );
    }
    setDistillModalOpen(true);
  };

  const handleDropDistillFile = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');
    try {
      const imported = await window.desktop.aiImageImportRefPaths([files[0]]);
      if (imported[0]) {
        setDistillAsset(imported[0]);
        setDistillPreview(null);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handlePickDistillLocalFile = async () => {
    setError('');
    try {
      const asset = await window.desktop.aiImagePickLocalResult();
      if (asset) {
        setDistillAsset(asset);
        setDistillPreview(null);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleRunModalDistill = async () => {
    if (distillingStyle) return;
    if (!distillAsset) {
      setError('请先拖入或选择一张要蒸馏的参考图片');
      return;
    }
    setError('');
    setDistillingStyle(true);
    try {
      const res = await window.desktop.aiImageDistillStyle({
        assetId: distillAsset.id,
        slotKind: distillSlotChoice,
        hintName: distillHintName.trim() || undefined,
      });
      setDistillPreview({
        slotKind: res.slotKind,
        name: res.name,
        tag: res.tag,
        desc: res.desc,
        prompt: res.prompt,
        previewUrl: res.asset.url || distillAsset.url,
        strippedEntities: res.spec?.strippedEntities || [],
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDistillingStyle(false);
    }
  };

  const handleSaveModalDistill = () => {
    if (!distillPreview) return;
    try {
      const next = saveCustomAiPromptPreset({
        name: distillPreview.name,
        prompt: distillPreview.prompt,
        slotKind: distillPreview.slotKind,
        tag: distillPreview.tag,
        desc: distillPreview.desc,
        previewUrl: distillPreview.previewUrl,
      });
      setCustomPresets(next);
      const created = next[0];
      if (created) {
        if (distillPreview.slotKind === 'hero') setPickedHeroId(created.id);
        else if (distillPreview.slotKind === 'carousel') {
          setPickedCarouselIds((prev) =>
            prev.includes(created.id) ? prev : [...prev, created.id],
          );
        } else {
          setPickedDetailIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
        }
      }
      setDistillModalOpen(false);
      setCanvasView('presets');
      setGalleryPool(distillPreview.slotKind);
      onNotice(`已存入「${AI_PROMPT_SLOT_KIND_LABELS[distillPreview.slotKind]}」并自动加入组合栏`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleDistillStyle = async (existingAsset?: Asset, targetKind?: AiPromptSlotKind) => {
    if (distillingStyle) return;
    setError('');
    try {
      const target = existingAsset ?? (await window.desktop.aiImagePickLocalResult());
      if (!target) return;
      const slotKind: AiPromptSlotKind =
        targetKind || (galleryPool === 'all' ? 'hero' : galleryPool);
      setDistillingStyle(true);
      const distilled = await window.desktop.aiImageDistillStyle({
        assetId: target.id,
        slotKind,
      });
      const next = saveCustomAiPromptPreset({
        name: distilled.name,
        prompt: distilled.prompt,
        slotKind: distilled.slotKind,
        tag: distilled.tag,
        desc: distilled.desc,
        previewUrl: distilled.asset.url || target.url,
      });
      setCustomPresets(next);
      const created = next[0];
      if (created) {
        if (slotKind === 'hero') setPickedHeroId(created.id);
        else if (slotKind === 'carousel') {
          setPickedCarouselIds((prev) =>
            prev.includes(created.id) ? prev : [...prev, created.id],
          );
        } else {
          setPickedDetailIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
        }
      }
      setCanvasView('presets');
      setGalleryPool(slotKind);
      onNotice(
        `已按「${AI_PROMPT_SLOT_KIND_LABELS[slotKind]}」蒸馏出「${distilled.name}」并自动加入下方组合栏`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDistillingStyle(false);
    }
  };
  const handlePickRefImages = async () => {
    setError('');
    try {
      const picked = await window.desktop.aiImagePickRefImages();
      if (!picked?.length) return;
      setRefAssets((prev) => {
        const merged = [...prev];
        for (const asset of picked) {
          if (!merged.some((a) => a.id === asset.id) && merged.length < 5) merged.push(asset);
        }
        return merged;
      });
      setPrimaryRefId((prev) => prev || picked[0].id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleDropRefFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');
    try {
      const imported = await window.desktop.aiImageImportRefPaths(Array.from(files));
      if (!imported.length) return;
      setRefAssets((prev) => {
        const merged = [...prev];
        for (const asset of imported) {
          if (!merged.some((a) => a.id === asset.id) && merged.length < 5) merged.push(asset);
        }
        return merged;
      });
      setPrimaryRefId((prev) => prev || imported[0].id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleGenerateTitles = async (targetPlatforms = selectedPlatforms) => {
    if (!productDescription.trim()) {
      setError('请先在「产品说明」里简单写几句产品介绍、卖点或参数');
      return;
    }
    setGeneratingTitles(true);
    setError('');
    try {
      const res = await window.desktop.aiImageGenerateTitles({
        platforms: targetPlatforms,
        productDescription: productDescription.trim(),
      });
      setPlatformTitles((prev) => {
        const next = { ...prev };
        for (const pf of targetPlatforms) {
          if (res.titles[pf]?.title) next[pf] = res.titles[pf]!.title;
        }
        return next;
      });
      if (res.titles.douyin?.shortTitle) {
        setDouyinShortTitle(res.titles.douyin.shortTitle);
      }
      onNotice(res.usedAi ? '已由 AI 生成适配各平台的商品标题' : '已按产品说明自动生成商品标题');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGeneratingTitles(false);
    }
  };

  const buildPlan = async (): Promise<StudioSlotState[] | null> => {
    if (!productDescription.trim() && !refAssets.length) {
      setError('请至少填写一段「产品说明」或上传产品实拍图');
      return null;
    }
    setPlanning(true);
    setError('');
    try {
      const res = await window.desktop.aiImagePlanSlots({
        platforms: selectedPlatforms,
        productDescription: productDescription.trim(),
        platformTitles,
        templateId,
        style,
        renderText,
        mainCount,
        detailCount,
        taobaoExtras: { threeToFour: tbThreeToFour, whiteBg: tbWhiteBg, usp: tbUsp },
        useAiPlanner: true,
      });

      const nextTitles: Partial<Record<PlatformId, string>> = { ...platformTitles };
      const allSlots: StudioSlotState[] = [];
      for (const plan of res.plans) {
        nextTitles[plan.platform] = plan.title;
        if (plan.platform === 'douyin' && plan.shortTitle) {
          setDouyinShortTitle(plan.shortTitle);
        }
        for (const s of plan.slots) {
          allSlots.push({
            ...s,
            platform: plan.platform,
            status: 'planned',
          });
        }
      }
      setPlatformTitles(nextTitles);
      setSlots(allSlots);
      setActivePlatform(selectedPlatforms[0]);
      setActiveTab('all');
      setDrawerSlotId(null);
      const labelList = selectedPlatforms.map((p) => platformMeta(p).label).join('、');
      const tplName = AI_IMAGE_TEMPLATE_LABELS[res.resolvedTemplateId] || '通用爆款套图';
      onNotice(
        `已自动匹配「${tplName}」，为 ${labelList} 生成商品标题与 ${allSlots.length} 张出图分镜`,
      );
      return allSlots;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setPlanning(false);
    }
  };

  const generateOneSlot = async (slot: StudioSlotState) => {
    if (!activeProvider?.keySaved) {
      setError('尚未配置生图平台 API Key，请先点击右上角「配置生图平台」填写并保存');
      setProviderModalOpen(true);
      return;
    }
    setSlots((prev) =>
      prev.map((s) => (s.id === slot.id ? { ...s, status: 'generating', error: undefined } : s)),
    );
    try {
      const res = await window.desktop.aiImageGenerateSlot({
        providerId: activeProvider.id,
        platform: slot.platform,
        slot: {
          id: slot.id,
          group: slot.group,
          role: slot.role,
          aspectRatio: slot.aspectRatio,
          targetWidth: slot.targetWidth,
          targetHeight: slot.targetHeight,
          copyText: slot.copyText,
          prompt: slot.prompt,
          enabled: slot.enabled,
        },
        referenceAssetIds: orderedRefIds,
        styleReferenceAssetId: styleRefAsset?.id,
        title: platformTitles[slot.platform] || '',
        style,
        renderText,
      });
      setSlots((prev) =>
        prev.map((s) =>
          s.id === slot.id
            ? {
                ...s,
                status: 'done',
                asset: res.asset,
                durationMs: res.durationMs,
                error: undefined,
              }
            : s,
        ),
      );
    } catch (e) {
      const msg = (e as Error).message;
      const aborted = cancelBatchRef.current || /已停止生图|已取消/.test(msg);
      setSlots((prev) =>
        prev.map((s) =>
          s.id === slot.id
            ? aborted
              ? { ...s, status: s.asset ? 'done' : 'planned', error: undefined }
              : { ...s, status: 'error', error: msg }
            : s,
        ),
      );
    }
  };

  const runBatch = async (explicitSlots?: StudioSlotState[]) => {
    if (batchRunning) return;
    if (!activeProvider?.keySaved) {
      setError('尚未配置生图平台 API Key，请先点击右上角「配置生图平台」填写并保存');
      setProviderModalOpen(true);
      return;
    }
    if (explicitSlots) {
      slotsRef.current = explicitSlots;
    }
    const list = explicitSlots ?? slotsRef.current;
    const targetIds = list.filter((s) => s.enabled).map((s) => s.id);
    if (!targetIds.length) {
      setError('请先生成分镜方案并至少勾选 1 张要生成的图片');
      return;
    }
    if (activeProvider.protocol === 'dashscope' && orderedRefIds.length > 0) {
      onNotice(
        '提示：阿里云通义万相当前走纯文生图接口，参考图不会传入模型；如需垫图可切至 Gemini / 即梦 / OpenAI 兼容渠道',
      );
    }
    setBatchRunning(true);
    setError('');
    cancelBatchRef.current = false;
    const queue = [...targetIds];
    const concurrency = Math.max(1, Math.min(3, activeProvider.concurrency || 2));

    const worker = async () => {
      while (queue.length && !cancelBatchRef.current) {
        const nextId = queue.shift();
        if (!nextId) break;
        const latest = slotsRef.current.find((s) => s.id === nextId);
        if (!latest || !latest.enabled) continue;
        await generateOneSlot(latest);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, targetIds.length) }, worker));
      if (!cancelBatchRef.current) {
        onNotice('全部平台生图已完成，核对满意后点右下角一键上架');
      } else {
        onNotice('已停止批量生图');
      }
    } finally {
      setBatchRunning(false);
    }
  };

  const handlePlanAndGenerate = async () => {
    const built = await buildPlan();
    if (built) {
      setCanvasView('gallery');
      await runBatch(built);
    }
  };

  const handleInsertLocalImage = async () => {
    setError('');
    try {
      const asset = await window.desktop.aiImagePickLocalResult();
      if (!asset) return;
      const group: AiImageSlotGroup = activeTab === 'detail' ? 'detail' : 'main';
      const next: StudioSlotState = {
        id: `${activePlatform}_local_${Date.now()}`,
        platform: activePlatform,
        group,
        role: `${group === 'detail' ? '详情图' : '主图'} · 本地实拍混排`,
        aspectRatio: group === 'detail' ? '3:4' : '1:1',
        targetWidth: asset.width,
        targetHeight: asset.height,
        copyText: '',
        prompt: '本地实拍混排图片',
        enabled: true,
        status: 'done',
        asset,
      };
      setSlots((prev) => [...prev, next]);
      onNotice('已将本地实拍图混排加入当前平台画布');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const moveSlot = (id: string, dir: -1 | 1) => {
    setSlots((prev) => {
      const idx = prev.findIndex((s) => s.id === id);
      if (idx < 0) return prev;
      const { group, platform: pf } = prev[idx];
      const indices = prev
        .map((s, i) => (s.platform === pf && s.group === group ? i : -1))
        .filter((i) => i !== -1);
      const pos = indices.indexOf(idx);
      const swapPos = pos + dir;
      if (swapPos < 0 || swapPos >= indices.length) return prev;
      const next = [...prev];
      const swapIdx = indices[swapPos];
      [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
      return next;
    });
  };

  const updateSlot = (id: string, patch: Partial<StudioSlotState>) => {
    setSlots((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const applyPromptPreset = (slot: StudioSlotState, preset: AiImagePromptPreset) => {
    const productName =
      platformTitles[slot.platform]?.trim() ||
      productDescription.trim().split(/\r?\n/)[0]?.slice(0, 30) ||
      '当前商品';
    const sellingPoints =
      slot.copyText.trim() || productDescription.trim().replace(/\s+/g, ' ').slice(0, 100);
    const rendered = renderAiImagePromptPreset(preset.prompt, { productName, sellingPoints });
    updateSlot(slot.id, { prompt: rendered });
    onNotice(`已套用「${preset.name}」提示词模板`);
  };

  const presetPreviewOf = (preset: AiImagePromptPreset) =>
    preset.previewUrl || AI_PROMPT_PRESET_PREVIEW_URLS[preset.id] || '';

  const applyPromptPresetFromGallery = async (preset: AiImagePromptPreset) => {
    const targetSlot =
      (drawerSlotId ? slotsRef.current.find((s) => s.id === drawerSlotId) : null) ||
      slotsRef.current.find((s) => s.platform === activePlatform && s.group === 'main') ||
      slotsRef.current.find((s) => s.platform === activePlatform);
    if (targetSlot) {
      applyPromptPreset(targetSlot, preset);
      setCanvasView('gallery');
      setDrawerSlotId(targetSlot.id);
      return;
    }
    const built = await buildPlan();
    if (!built?.length) return;
    const firstSlot = built.find((s) => s.group === 'main') || built[0];
    applyPromptPreset(firstSlot, preset);
    setCanvasView('gallery');
    setDrawerSlotId(firstSlot.id);
  };

  const handleSaveCustomPreset = (slot: StudioSlotState) => {
    try {
      const slotKind: AiPromptSlotKind =
        slot.group === 'detail' ? 'detail' : slot.role.includes('首图') ? 'hero' : 'carousel';
      const next = saveCustomAiPromptPreset({
        name: newPresetName,
        prompt: slot.prompt,
        slotKind,
        tag: slot.group === 'detail' ? '详情模板' : slotKind === 'hero' ? '主图模板' : '轮播模板',
        previewUrl: slot.asset?.url,
      });
      setCustomPresets(next);
      setNewPresetName('');
      setSavingPresetOpen(false);
      setPresetFilter('custom');
      onNotice(`已收藏到「${AI_PROMPT_SLOT_KIND_LABELS[slotKind]}」，可在模板画廊自由组合`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    setCustomPresets(deleteCustomAiPromptPreset(presetId));
    if (pickedHeroId === presetId) setPickedHeroId('');
    setPickedCarouselIds((prev) => prev.filter((id) => id !== presetId));
    setPickedDetailIds((prev) => prev.filter((id) => id !== presetId));
  };

  const allPresetsMerged = useMemo(
    () => [...customPresets, ...BUILTIN_AI_IMAGE_PROMPT_PRESETS],
    [customPresets],
  );

  const galleryPoolPresets = useMemo(() => {
    if (galleryPool === 'all') return allPresetsMerged;
    return allPresetsMerged.filter((p) => p.slotKind === galleryPool);
  }, [allPresetsMerged, galleryPool]);

  const isPresetPicked = (preset: AiImagePromptPreset) => {
    if (preset.slotKind === 'hero') return pickedHeroId === preset.id;
    if (preset.slotKind === 'carousel') return pickedCarouselIds.includes(preset.id);
    return pickedDetailIds.includes(preset.id);
  };

  const togglePresetPick = (preset: AiImagePromptPreset) => {
    if (preset.slotKind === 'hero') {
      setPickedHeroId((prev) => (prev === preset.id ? '' : preset.id));
    } else if (preset.slotKind === 'carousel') {
      setPickedCarouselIds((prev) =>
        prev.includes(preset.id) ? prev.filter((x) => x !== preset.id) : [...prev, preset.id],
      );
    } else {
      setPickedDetailIds((prev) =>
        prev.includes(preset.id) ? prev.filter((x) => x !== preset.id) : [...prev, preset.id],
      );
    }
  };

  const buildSlotsFromPickedCombination = async (autoGenerate = false) => {
    const byId = new Map(allPresetsMerged.map((p) => [p.id, p]));
    const heroPreset = pickedHeroId ? byId.get(pickedHeroId) : undefined;
    const carouselPresets = pickedCarouselIds
      .map((id) => byId.get(id))
      .filter((p): p is AiImagePromptPreset => Boolean(p));
    const detailPresets = pickedDetailIds
      .map((id) => byId.get(id))
      .filter((p): p is AiImagePromptPreset => Boolean(p));

    const totalPicked = (heroPreset ? 1 : 0) + carouselPresets.length + detailPresets.length;
    if (!totalPicked) {
      setError('请先在上方模板池至少勾选 1 个主图、轮播图或详情图模板');
      return;
    }
    if (!productDescription.trim() && !refAssets.length) {
      setError('请先在左侧上传新品实拍图或写几句「产品说明」，再按组合生成分镜');
      return;
    }
    setError('');
    const nextTitles: Partial<Record<PlatformId, string>> = { ...platformTitles };
    const fallbackName = productDescription.trim().split(/\r?\n/)[0]?.slice(0, 30) || '当前商品';
    const sellingPoints = productDescription.trim().replace(/\s+/g, ' ').slice(0, 120);

    const builtSlots: StudioSlotState[] = [];
    for (const pf of selectedPlatforms) {
      const title = nextTitles[pf]?.trim() || fallbackName;
      nextTitles[pf] = title;
      if (heroPreset) {
        builtSlots.push({
          id: `${pf}_combo_hero_1`,
          platform: pf,
          group: 'main',
          role: `首图 · ${heroPreset.name}`,
          aspectRatio: '1:1',
          targetWidth: 800,
          targetHeight: 800,
          copyText: '',
          prompt: renderAiImagePromptPreset(heroPreset.prompt, {
            productName: title,
            sellingPoints,
          }),
          enabled: true,
          status: 'planned',
        });
      }
      carouselPresets.forEach((preset, idx) => {
        builtSlots.push({
          id: `${pf}_combo_carousel_${idx + 1}`,
          platform: pf,
          group: 'main',
          role: `轮播 ${idx + 2} · ${preset.name}`,
          aspectRatio: '1:1',
          targetWidth: 800,
          targetHeight: 800,
          copyText: '',
          prompt: renderAiImagePromptPreset(preset.prompt, {
            productName: title,
            sellingPoints,
          }),
          enabled: true,
          status: 'planned',
        });
      });
      detailPresets.forEach((preset, idx) => {
        builtSlots.push({
          id: `${pf}_combo_detail_${idx + 1}`,
          platform: pf,
          group: 'detail',
          role: `详情 ${idx + 1} · ${preset.name}`,
          aspectRatio: '3:4',
          targetWidth: 900,
          targetHeight: 1200,
          copyText: '',
          prompt: renderAiImagePromptPreset(preset.prompt, {
            productName: title,
            sellingPoints,
          }),
          enabled: true,
          status: 'planned',
        });
      });
    }

    setPlatformTitles(nextTitles);
    setSlots(builtSlots);
    slotsRef.current = builtSlots;
    setActivePlatform(selectedPlatforms[0]);
    setActiveTab('all');
    setCanvasView('gallery');
    setDrawerSlotId(builtSlots[0]?.id || null);
    onNotice(
      `已按你的积木组合（主图 ${heroPreset ? 1 : 0} + 轮播 ${carouselPresets.length} + 详情 ${detailPresets.length}）生成 ${builtSlots.length} 张分镜`,
    );
    if (autoGenerate) {
      await runBatch(builtSlots);
    }
  };

  const filteredPromptPresets = useMemo(() => {
    if (presetFilter === 'custom') return customPresets;
    if (presetFilter === 'all') return [...customPresets, ...BUILTIN_AI_IMAGE_PROMPT_PRESETS];
    return BUILTIN_AI_IMAGE_PROMPT_PRESETS.filter((p) => p.category === presetFilter);
  }, [presetFilter, customPresets]);

  const handleCommit = async () => {
    const platformsWithImages = selectedPlatforms.filter((pf) =>
      slots.some((s) => s.platform === pf && s.enabled && s.status === 'done' && s.asset),
    );
    if (!platformsWithImages.length) {
      setError('请至少生成并勾选 1 张主图后再确认上架');
      return;
    }
    setCommitting(true);
    setError('');
    try {
      let primaryResult: AiImageCommitResult | null = null;
      let totalCommitted = 0;

      for (const pf of platformsWithImages) {
        const pfSlots = slots.filter(
          (s) => s.platform === pf && s.enabled && s.status === 'done' && s.asset,
        );
        if (!pfSlots.length) continue;
        const canUpdateExisting = Boolean(selectedProductId && platformsWithImages.length === 1);
        const pfCode = code.trim()
          ? platformsWithImages.length > 1
            ? `${code.trim()}-${pf.toUpperCase()}`
            : code.trim()
          : undefined;
        const res = await window.desktop.aiImageCommitProduct({
          platform: pf,
          existingProductId: canUpdateExisting ? selectedProductId : undefined,
          replaceExistingImages: true,
          productInfo: {
            code: pfCode,
            title:
              platformTitles[pf]?.trim() || productDescription.trim().slice(0, 30) || 'AI 生图商品',
            shortTitle: pf === 'douyin' ? douyinShortTitle.trim() || undefined : undefined,
            spec: spec.trim() || undefined,
            groupPrice: groupPrice.trim() || undefined,
            singlePrice: groupPrice.trim() || undefined,
            stock: stock.trim() || undefined,
          },
          slots: pfSlots.map((s) => ({ group: s.group, assetId: s.asset!.id })),
        });
        totalCommitted += 1;
        if (pf === activePlatform || !primaryResult) primaryResult = res;
      }

      if (primaryResult) {
        onCommitted(primaryResult, totalCommitted > 1 ? totalCommitted : undefined);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCommitting(false);
    }
  };

  // 当前预览平台的图位
  const currentPlatformSlots = slots.filter((s) => s.platform === activePlatform);
  const mainSlots = currentPlatformSlots.filter((s) => s.group === 'main');
  const detailSlots = currentPlatformSlots.filter((s) => s.group === 'detail');
  const extraSlots = currentPlatformSlots.filter((s) =>
    ['threeToFour', 'whiteBg', 'usp'].includes(s.group),
  );
  const totalReadyMain = slots.filter(
    (s) => s.group === 'main' && s.enabled && s.status === 'done' && s.asset,
  ).length;
  const totalReadyAll = slots.filter((s) => s.enabled && s.status === 'done' && s.asset).length;
  const drawerSlot = slots.find((s) => s.id === drawerSlotId) || null;

  const visibleSlots =
    activeTab === 'all'
      ? currentPlatformSlots
      : activeTab === 'main'
        ? mainSlots
        : activeTab === 'detail'
          ? detailSlots
          : extraSlots;

  const currentTitle = platformTitles[activePlatform] || '';

  return (
    <div className="ai-studio-page">
      <div className="page-heading ai-studio-heading">
        <div>
          <h1>AI 生图工作台</h1>
          <p>多选平台 + 实拍图，AI 自动生成合规套图并一键存草稿</p>
        </div>
        <div className="page-actions">
          <div className="ai-provider-select-wrap">
            <span
              className={`breath ${activeProvider?.keySaved ? 'on' : 'warn'}`}
              aria-hidden="true"
            />
            <select
              aria-label="选择生图渠道"
              value={providerSettings?.activeId || ''}
              onChange={(e) => void handleSwitchProvider(e.target.value)}
              disabled={batchRunning}
            >
              {(providerSettings?.presets || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.keySaved ? '' : '（未填密钥）'}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="button"
            onClick={() => setProviderModalOpen(true)}
            disabled={batchRunning}
          >
            <Settings2 size={15} strokeWidth={1.75} />
            配置生图平台
          </button>
        </div>
      </div>

      {error ? (
        <div className="error-message" role="alert">
          {error}
        </div>
      ) : null}

      <div className="ai-studio-shell">
        {/* 极简无脑化左侧栏：仅保留 3 步 */}
        <aside className="ai-studio-inspector">
          {/* 1. 多选目标平台 */}
          <section className="ai-insp-block">
            <div className="ai-insp-head">
              <span className="ai-insp-title">1. 目标平台（可多选）</span>
              <span className="ai-insp-sub">已选 {selectedPlatforms.length} 个</span>
            </div>
            <div className="ai-platform-multi">
              {PLATFORM_ORDER.map((id) => {
                const checked = selectedPlatforms.includes(id);
                return (
                  <button
                    key={id}
                    type="button"
                    className={`ai-pf-check-btn ${checked ? 'checked' : ''}`}
                    onClick={() => togglePlatform(id)}
                    disabled={batchRunning}
                  >
                    <span className={`ai-pf-box ${checked ? 'checked' : ''}`}>
                      {checked ? <Check size={11} strokeWidth={2.5} /> : null}
                    </span>
                    <span>{platformMeta(id).label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. 产品实拍图 */}
          <section className="ai-insp-block">
            <div className="ai-insp-head">
              <span className="ai-insp-title">2. 产品实拍图</span>
              {products.length ? (
                <button
                  type="button"
                  className="button ghost ai-mini-btn"
                  onClick={() => setShowLibraryPicker((v) => !v)}
                  disabled={batchRunning}
                >
                  {showLibraryPicker ? '收起选品' : '从商品库选品'}
                </button>
              ) : null}
            </div>

            {showLibraryPicker ? (
              <div className="ai-field" style={{ marginTop: 0, marginBottom: 10 }}>
                <select
                  aria-label="从商品库带入"
                  value={selectedProductId}
                  onChange={(e) => handleSelectLibraryProduct(e.target.value)}
                  disabled={batchRunning}
                >
                  <option value="">-- 选择已有商品自动带入说明与参考图 --</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.title || '未命名商品'}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div
              className={`ai-dropzone ${dragOver ? 'dragover' : ''}`}
              onClick={() => void handlePickRefImages()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleDropRefFiles(e.dataTransfer.files);
              }}
            >
              <Upload size={16} strokeWidth={1.75} />
              <div>
                <strong>点击或拖入产品实拍图（1~5 张）</strong>
                <span>支持 PNG / JPG · 点击缩略图设主参考</span>
              </div>
            </div>
            {refAssets.length ? (
              <div className="ai-ref-grid">
                {refAssets.map((a) => {
                  const isPrimary = a.id === (primaryRefId || refAssets[0]?.id);
                  return (
                    <div
                      key={a.id}
                      className={`ai-ref-thumb ${isPrimary ? 'primary' : ''}`}
                      onClick={() => setPrimaryRefId(a.id)}
                      title="点击设为主参考图"
                    >
                      <img src={a.url} alt={a.name} />
                      {isPrimary ? <span className="ai-ref-tag">主参考</span> : null}
                      <button
                        type="button"
                        className="ai-ref-del"
                        aria-label="移除参考图"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRefAssets((prev) => prev.filter((x) => x.id !== a.id));
                        }}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="ai-style-ref-box">
              {styleRefAsset ? (
                <div className="ai-style-ref-active">
                  <img src={styleRefAsset.url} alt="风格参考图" />
                  <div className="ai-style-ref-meta">
                    <strong>双图复刻已开启</strong>
                    <span>锁实拍图外观 · 抄此图光影构图</span>
                    <div className="ai-style-ref-btns">
                      <button
                        type="button"
                        className="button ghost small"
                        disabled={distillingStyle || batchRunning}
                        onClick={() => void handleDistillStyle(styleRefAsset)}
                      >
                        {distillingStyle ? '蒸馏中…' : '蒸馏为模板'}
                      </button>
                      <button
                        type="button"
                        className="button ghost small"
                        disabled={batchRunning}
                        onClick={() => setStyleRefAsset(null)}
                      >
                        移除
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="ai-style-ref-trigger-row">
                  <button
                    type="button"
                    className="ai-style-ref-trigger"
                    disabled={batchRunning}
                    onClick={() => void handlePickStyleRef()}
                  >
                    <Sparkles size={13} strokeWidth={1.75} />
                    <span>+ 风格参考图（本地）</span>
                  </button>
                  {productsWithImages.length ? (
                    <button
                      type="button"
                      className="ai-style-ref-trigger compact"
                      disabled={batchRunning}
                      onClick={() => openLibraryStylePicker('styleRef')}
                    >
                      从商品库选
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </section>

          {/* 3. 产品说明（唯一核心文本框）+ AI 生成标题 */}
          <section className="ai-insp-block">
            <div className="ai-insp-head">
              <span className="ai-insp-title">3. 产品说明</span>
              <button
                type="button"
                className="button ghost ai-mini-btn"
                onClick={() => void handleGenerateTitles()}
                disabled={generatingTitles || batchRunning}
              >
                {generatingTitles ? (
                  <LoaderCircle size={13} className="spin" />
                ) : (
                  <Wand2 size={13} strokeWidth={1.75} />
                )}
                AI 生成标题
              </button>
            </div>
            <div className="ai-field" style={{ marginTop: 0 }}>
              <textarea
                rows={6}
                aria-label="产品说明"
                value={productDescription}
                onChange={(e) => setProductDescription(e.target.value)}
                placeholder={
                  '随便粘贴一段产品介绍、卖点、规格或价格即可，AI 会自动识别品类模板并生成标题与各平台套图。\n\n例如：便携静音筋膜枪，38dB超静音无刷电机，12mm深层振幅，Type-C快充30天续航，送4个按摩头，适合健身和办公久坐人群，卖129元。'
                }
                disabled={batchRunning}
              />
            </div>

            <div className="ai-detected-tpl-row">
              <span>{templateId === 'auto' ? '自动识别模板' : '已指定模板'}</span>
              <strong>{AI_IMAGE_TEMPLATE_LABELS[detectedTemplateId]}</strong>
            </div>

            {selectedPlatforms.some((pf) => platformTitles[pf]) ? (
              <div className="ai-titles-preview">
                <span className="ai-sub-label">AI 已生成标题（可直接微调）</span>
                {selectedPlatforms.map((pf) => (
                  <div key={pf} className="ai-title-item">
                    <span className="ai-title-pf">{platformMeta(pf).label}</span>
                    <input
                      value={platformTitles[pf] || ''}
                      onChange={(e) =>
                        setPlatformTitles((prev) => ({ ...prev, [pf]: e.target.value }))
                      }
                      placeholder="点击「AI 生成标题」或生成分镜自动填写"
                      disabled={batchRunning}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          {/* 其余非必填项全部收进一个默认折叠抽屉 */}
          <section className="ai-insp-block">
            <details className="ai-collapse">
              <summary>更多设置（套图模板、张数、价格等 · 默认已配好）</summary>
              <div className="ai-collapse-body">
                <div className="ai-field" style={{ marginTop: 6 }}>
                  <span className="ai-sub-label">内置电商套图模板</span>
                  <div className="ai-style-chips">
                    {TEMPLATE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`ai-style-chip ${templateId === opt.id ? 'active' : ''}`}
                        title={opt.desc}
                        onClick={() => setTemplateId(opt.id)}
                        disabled={batchRunning}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ai-field">
                  <span className="ai-sub-label">光影基调</span>
                  <div className="ai-style-chips">
                    {STYLE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`ai-style-chip ${style === opt.id ? 'active' : ''}`}
                        onClick={() => setStyle(opt.id)}
                        disabled={batchRunning}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ai-form-row">
                  <div className="ai-stepper-field">
                    <span className="ai-sub-label">主图张数（1~10）</span>
                    <div className="ai-stepper">
                      <button
                        type="button"
                        aria-label="减少主图张数"
                        disabled={batchRunning || mainCount <= 1}
                        onClick={() => setMainCount((n) => Math.max(1, n - 1))}
                      >
                        −
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        aria-label="主图张数"
                        value={mainCount}
                        disabled={batchRunning}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (!Number.isNaN(v)) setMainCount(Math.max(1, Math.min(10, v)));
                        }}
                      />
                      <button
                        type="button"
                        aria-label="增加主图张数"
                        disabled={batchRunning || mainCount >= 10}
                        onClick={() => setMainCount((n) => Math.min(10, n + 1))}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="ai-stepper-field">
                    <span className="ai-sub-label">详情图张数（0~20）</span>
                    <div className="ai-stepper">
                      <button
                        type="button"
                        aria-label="减少详情图张数"
                        disabled={batchRunning || detailCount <= 0}
                        onClick={() => setDetailCount((n) => Math.max(0, n - 1))}
                      >
                        −
                      </button>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        aria-label="详情图张数"
                        value={detailCount}
                        disabled={batchRunning}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (!Number.isNaN(v)) setDetailCount(Math.max(0, Math.min(20, v)));
                        }}
                      />
                      <button
                        type="button"
                        aria-label="增加详情图张数"
                        disabled={batchRunning || detailCount >= 20}
                        onClick={() => setDetailCount((n) => Math.min(20, n + 1))}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
                <label className="ai-check-inline">
                  <input
                    type="checkbox"
                    checked={renderText}
                    onChange={(e) => setRenderText(e.target.checked)}
                    disabled={batchRunning}
                  />
                  <span>允许画面带中文卖点文字</span>
                </label>
                {selectedPlatforms.includes('taobao') ? (
                  <div className="ai-taobao-extras">
                    <span className="ai-sub-label">淘宝专属图位</span>
                    <div className="ai-check-row">
                      <label className="ai-check-inline">
                        <input
                          type="checkbox"
                          checked={tbThreeToFour}
                          onChange={(e) => setTbThreeToFour(e.target.checked)}
                        />
                        <span>3:4 竖图</span>
                      </label>
                      <label className="ai-check-inline">
                        <input
                          type="checkbox"
                          checked={tbWhiteBg}
                          onChange={(e) => setTbWhiteBg(e.target.checked)}
                        />
                        <span>纯白底图</span>
                      </label>
                      <label className="ai-check-inline">
                        <input
                          type="checkbox"
                          checked={tbUsp}
                          onChange={(e) => setTbUsp(e.target.checked)}
                        />
                        <span>卖点图</span>
                      </label>
                    </div>
                  </div>
                ) : null}
                <div className="ai-form-row tri" style={{ marginTop: 10 }}>
                  <label>
                    售价 ¥
                    <input
                      value={groupPrice}
                      onChange={(e) => setGroupPrice(e.target.value)}
                      placeholder="选填"
                    />
                  </label>
                  <label>
                    规格
                    <input
                      value={spec}
                      onChange={(e) => setSpec(e.target.value)}
                      placeholder="默认规格"
                    />
                  </label>
                  <label>
                    库存
                    <input
                      value={stock}
                      onChange={(e) => setStock(e.target.value)}
                      placeholder="100"
                    />
                  </label>
                </div>
              </div>
            </details>
          </section>
        </aside>

        {/* 右侧画布与分镜工作区 */}
        <section className="ai-studio-stage">
          <div className="ai-stage-toolbar">
            <div className="ai-stage-left">
              {selectedPlatforms.length > 1 ? (
                <div className="ai-platform-tabs">
                  {selectedPlatforms.map((pf) => {
                    const pfSlots = slots.filter((s) => s.platform === pf);
                    const done = pfSlots.filter((s) => s.status === 'done' && s.asset).length;
                    return (
                      <button
                        key={pf}
                        type="button"
                        className={`ai-pf-tab ${activePlatform === pf ? 'active' : ''}`}
                        onClick={() => {
                          setActivePlatform(pf);
                          setActiveTab('all');
                          setDrawerSlotId(null);
                        }}
                      >
                        {platformMeta(pf).label}
                        {pfSlots.length ? (
                          <span className="ai-pf-tab-count">
                            {done}/{pfSlots.length}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="ai-seg compact">
                <button
                  type="button"
                  className={`ai-seg-btn ${canvasView === 'gallery' ? 'active' : ''}`}
                  onClick={() => setCanvasView('gallery')}
                >
                  <LayoutGrid size={13} strokeWidth={1.75} />
                  画布预览
                </button>
                <button
                  type="button"
                  className={`ai-seg-btn ${canvasView === 'storyboard' ? 'active' : ''}`}
                  onClick={() => {
                    setCanvasView('storyboard');
                    setDrawerSlotId(null);
                  }}
                >
                  <List size={13} strokeWidth={1.75} />
                  分镜策划
                </button>
                <button
                  type="button"
                  className={`ai-seg-btn ${canvasView === 'presets' ? 'active' : ''}`}
                  onClick={() => setCanvasView('presets')}
                >
                  <Sparkles size={13} strokeWidth={1.75} />
                  模板画廊
                </button>
              </div>

              {currentPlatformSlots.length ? (
                <div className="ai-tabs">
                  <button
                    type="button"
                    className={`ai-tab ${activeTab === 'all' ? 'active' : ''}`}
                    onClick={() => setActiveTab('all')}
                  >
                    全部 ({currentPlatformSlots.length})
                  </button>
                  <button
                    type="button"
                    className={`ai-tab ${activeTab === 'main' ? 'active' : ''}`}
                    onClick={() => setActiveTab('main')}
                  >
                    主图 ({mainSlots.length})
                  </button>
                  <button
                    type="button"
                    className={`ai-tab ${activeTab === 'detail' ? 'active' : ''}`}
                    onClick={() => setActiveTab('detail')}
                  >
                    详情图 ({detailSlots.length})
                  </button>
                  {extraSlots.length ? (
                    <button
                      type="button"
                      className={`ai-tab ${activeTab === 'extra' ? 'active' : ''}`}
                      onClick={() => setActiveTab('extra')}
                    >
                      淘宝专属 ({extraSlots.length})
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {canvasView !== 'presets' ? (
              <div className="ai-stage-right">
                {currentPlatformSlots.length ? (
                  <button
                    type="button"
                    className="button ai-mini-btn"
                    onClick={() => void handleInsertLocalImage()}
                    disabled={batchRunning}
                  >
                    <ImagePlus size={14} strokeWidth={1.75} />
                    混排本地图
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button ai-mini-btn"
                  onClick={() => void buildPlan()}
                  disabled={planning || batchRunning}
                >
                  {planning ? (
                    <LoaderCircle size={14} className="spin" />
                  ) : (
                    <RefreshCw size={14} strokeWidth={1.75} />
                  )}
                  {slots.length ? '重出分镜' : '生成分镜'}
                </button>
                <button
                  type="button"
                  className="button primary ai-mini-btn"
                  onClick={() => void handlePlanAndGenerate()}
                  disabled={planning || batchRunning}
                >
                  <Sparkles size={14} strokeWidth={1.75} />
                  一键生成标题与套图
                </button>
              </div>
            ) : null}
          </div>

          {/* 当前平台 AI 标题栏（已出分镜或标题时显示，随手可改） */}
          {slots.length || currentTitle ? (
            <div className="ai-stage-titlebar">
              <span className="ai-stage-title-badge">{platformMeta(activePlatform).label}标题</span>
              <input
                value={currentTitle}
                onChange={(e) =>
                  setPlatformTitles((prev) => ({ ...prev, [activePlatform]: e.target.value }))
                }
                placeholder="AI 将自动生成适配该平台的商品标题…"
                disabled={batchRunning}
              />
              <button
                type="button"
                className="button ghost ai-mini-btn"
                onClick={() => void handleGenerateTitles([activePlatform])}
                disabled={generatingTitles || batchRunning}
              >
                <Wand2 size={13} strokeWidth={1.75} />
                AI 重写
              </button>
            </div>
          ) : null}

          <div className="ai-stage-body">
            <div className="ai-stage-scroll">
              {canvasView === 'presets' ? (
                <div className="ai-preset-gallery">
                  <div className="ai-preset-toolbar-row">
                    <div className="ai-preset-tabs">
                      {(
                        [
                          [
                            'hero',
                            `主图 (${allPresetsMerged.filter((p) => p.slotKind === 'hero').length})`,
                          ],
                          [
                            'carousel',
                            `轮播 (${allPresetsMerged.filter((p) => p.slotKind === 'carousel').length})`,
                          ],
                          [
                            'detail',
                            `详情 (${allPresetsMerged.filter((p) => p.slotKind === 'detail').length})`,
                          ],
                          ['all', `全部 (${allPresetsMerged.length})`],
                        ] as const
                      ).map(([poolKey, label]) => (
                        <button
                          key={poolKey}
                          type="button"
                          className={`ai-preset-tab ${galleryPool === poolKey ? 'active' : ''}`}
                          onClick={() => setGalleryPool(poolKey)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="button-group" style={{ flexShrink: 0 }}>
                      <button
                        type="button"
                        className="button small"
                        disabled={distillingStyle || distillingSuite || batchRunning}
                        onClick={() => openDistillModal('auto')}
                      >
                        <Wand2 size={13} strokeWidth={1.75} />+ 蒸馏新模板
                      </button>
                      {productsWithImages.length ? (
                        <button
                          type="button"
                          className="button small"
                          disabled={distillingSuite || distillingStyle || batchRunning}
                          onClick={() => openLibraryStylePicker('suite')}
                        >
                          {distillingSuite ? (
                            <LoaderCircle size={13} className="spin" />
                          ) : (
                            <Sparkles size={13} strokeWidth={1.75} />
                          )}
                          {distillingSuite ? '整套蒸馏中…' : '整款蒸馏'}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* 单行紧凑积木组合栏 */}
                  <div className="ai-combo-bar">
                    <div className="ai-combo-summary">
                      <span className="ai-combo-label">已选组合</span>
                      <span className={`ai-combo-pill ${pickedHeroId ? 'on' : ''}`}>
                        主图 {pickedHeroId ? 1 : 0}
                      </span>
                      <span className={`ai-combo-pill ${pickedCarouselIds.length ? 'on' : ''}`}>
                        轮播 {pickedCarouselIds.length}
                      </span>
                      <span className={`ai-combo-pill ${pickedDetailIds.length ? 'on' : ''}`}>
                        详情 {pickedDetailIds.length}
                      </span>
                    </div>
                    <div className="ai-combo-actions">
                      <button
                        type="button"
                        className="button small ghost"
                        onClick={() => {
                          setPickedHeroId('');
                          setPickedCarouselIds([]);
                          setPickedDetailIds([]);
                        }}
                      >
                        清空
                      </button>
                      <button
                        type="button"
                        className="button small"
                        disabled={planning || batchRunning}
                        onClick={() => void buildSlotsFromPickedCombination(false)}
                      >
                        出分镜
                      </button>
                      <button
                        type="button"
                        className="button small primary"
                        disabled={planning || batchRunning}
                        onClick={() => void buildSlotsFromPickedCombination(true)}
                      >
                        <Sparkles size={12} strokeWidth={1.75} />
                        一键生图
                      </button>
                    </div>
                  </div>

                  {customSuites.length ? (
                    <div className="ai-suite-section">
                      <div className="ai-suite-section-head">
                        <strong>我的爆款整套模板（{customSuites.length}）</strong>
                        <span>包含首图 + 轮播 + 详情完整分镜，一键套用到新品</span>
                      </div>
                      <div className="ai-suite-grid">
                        {customSuites.map((suite) => {
                          const mCount = suite.slots.filter((s) => s.group === 'main').length;
                          const dCount = suite.slots.filter((s) => s.group === 'detail').length;
                          return (
                            <div key={suite.id} className="ai-suite-card">
                              {suite.coverUrl ? (
                                <img
                                  src={suite.coverUrl}
                                  alt={suite.name}
                                  className="ai-suite-cover"
                                />
                              ) : null}
                              <div className="ai-suite-body">
                                <div className="ai-suite-title-row">
                                  <strong>{suite.name}</strong>
                                  <span className="ai-preset-chip-tag">
                                    {mCount}主图 + {dCount}详情
                                  </span>
                                </div>
                                <p className="ai-preset-gallery-desc">{suite.desc}</p>
                                <div className="ai-suite-tone">视觉基调：{suite.visualTone}</div>
                                <div className="ai-preset-gallery-actions">
                                  <button
                                    type="button"
                                    className="button small primary"
                                    disabled={planning || batchRunning}
                                    onClick={() => void applyCustomSuiteToWorkspace(suite)}
                                  >
                                    按此整套模板出分镜
                                  </button>
                                  <button
                                    type="button"
                                    className="button small ghost"
                                    onClick={() =>
                                      setCustomSuites(deleteCustomAiSuitePreset(suite.id))
                                    }
                                  >
                                    删除
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  {galleryPoolPresets.length ? (
                    <div className="ai-preset-gallery-grid">
                      {galleryPoolPresets.map((preset) => {
                        const imgUrl = presetPreviewOf(preset);
                        const picked = isPresetPicked(preset);
                        return (
                          <div
                            key={preset.id}
                            className={`ai-preset-gallery-card ${picked ? 'picked' : ''}`}
                          >
                            <div
                              className="ai-preset-gallery-thumb"
                              onClick={() => setPreviewPreset(preset)}
                              title="点击放大查看效果与提示词"
                            >
                              {imgUrl ? (
                                <img src={imgUrl} alt={preset.name} />
                              ) : (
                                <div className="ai-preset-gallery-placeholder">
                                  <Sparkles size={20} />
                                  <span>蒸馏模板</span>
                                </div>
                              )}
                              <span className="ai-preset-gallery-badge">{preset.tag}</span>
                              <button
                                type="button"
                                className={`ai-preset-pick-btn ${picked ? 'picked' : ''}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  togglePresetPick(preset);
                                }}
                              >
                                {picked ? (
                                  <>
                                    <Check size={12} strokeWidth={2.5} /> 已选入组合
                                  </>
                                ) : (
                                  '+ 选入组合'
                                )}
                              </button>
                            </div>
                            <div className="ai-preset-gallery-info">
                              <div className="ai-preset-gallery-title">{preset.name}</div>
                              <p className="ai-preset-gallery-desc">{preset.desc}</p>
                              <div className="ai-preset-gallery-actions">
                                <button
                                  type="button"
                                  className="button small ghost"
                                  onClick={() => setPreviewPreset(preset)}
                                >
                                  看详情
                                </button>
                                {!preset.builtin ? (
                                  <button
                                    type="button"
                                    className="button small ghost"
                                    onClick={() => handleDeleteCustomPreset(preset.id)}
                                  >
                                    删除
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div
                      className="ai-preset-empty"
                      style={{ padding: '24px 8px', textAlign: 'center' }}
                    >
                      本池暂无模板，可点右上角「从商品库蒸馏」或「+ 本地图蒸馏」沉淀专属模板。
                    </div>
                  )}
                </div>
              ) : !currentPlatformSlots.length ? (
                <div className="ai-empty-wrap">
                  <div className="ai-empty-state">
                    <Sparkles size={26} strokeWidth={1.6} />
                    <h2>选平台 → 传产品图 → 写一段产品说明，剩下的交给 AI</h2>
                    <p>
                      支持一次性勾选拼多多、淘宝、抖店，AI
                      会自动为每个平台生成对应标题和合规主图/详情图；确认后一键写入商品库并选店上架。
                    </p>
                    <div className="button-group" style={{ justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="button"
                        onClick={() => void buildPlan()}
                        disabled={planning}
                      >
                        先看标题和分镜（省额度）
                      </button>
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => void handlePlanAndGenerate()}
                        disabled={planning || batchRunning}
                      >
                        一键生成标题与套图
                      </button>
                    </div>
                  </div>
                  <div className="ai-empty-presets">
                    <div className="ai-empty-presets-head">
                      <span>精选商业模板效果速览</span>
                      <button
                        type="button"
                        className="button ghost small"
                        onClick={() => setCanvasView('presets')}
                      >
                        查看全部 {BUILTIN_AI_IMAGE_PROMPT_PRESETS.length + customPresets.length}{' '}
                        套模板 →
                      </button>
                    </div>
                    <div className="ai-empty-presets-row">
                      {BUILTIN_AI_IMAGE_PROMPT_PRESETS.slice(0, 4).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className="ai-empty-preset-card"
                          onClick={() => setPreviewPreset(preset)}
                        >
                          <img src={presetPreviewOf(preset)} alt={preset.name} />
                          <div className="ai-empty-preset-meta">
                            <strong>{preset.name}</strong>
                            <span>{preset.tag}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : canvasView === 'storyboard' ? (
                <div className="ai-storyboard-list">
                  {visibleSlots.map((slot) => (
                    <div key={slot.id} className={`ai-sb-row ${slot.enabled ? '' : 'excluded'}`}>
                      <div
                        className="ai-sb-thumb"
                        onClick={() => slot.asset && setLightboxSlot(slot)}
                      >
                        {slot.asset ? (
                          <img src={slot.asset.url} alt={slot.role} />
                        ) : (
                          <span>
                            {slot.targetWidth}×{slot.targetHeight}
                          </span>
                        )}
                      </div>
                      <div className="ai-sb-fields">
                        <div className="ai-sb-top">
                          <label className="ai-check-inline">
                            <input
                              type="checkbox"
                              checked={slot.enabled}
                              onChange={(e) => updateSlot(slot.id, { enabled: e.target.checked })}
                            />
                            <strong>{slot.role}</strong>
                          </label>
                          <span className="ai-ratio-badge">
                            {slot.aspectRatio} · {slot.targetWidth}×{slot.targetHeight}
                          </span>
                        </div>
                        <input
                          value={slot.copyText}
                          onChange={(e) => updateSlot(slot.id, { copyText: e.target.value })}
                          placeholder="画面卖点文案（留空则纯图无字）"
                          disabled={slot.group === 'whiteBg' || slot.status === 'generating'}
                        />
                        <textarea
                          rows={2}
                          value={slot.prompt}
                          onChange={(e) => updateSlot(slot.id, { prompt: e.target.value })}
                          disabled={slot.status === 'generating'}
                        />
                        {slot.error ? <span className="ai-slot-err">{slot.error}</span> : null}
                      </div>
                      <div className="ai-sb-actions">
                        <button
                          type="button"
                          className="button ai-mini-btn"
                          disabled={slot.status === 'generating' || batchRunning}
                          onClick={() => void generateOneSlot(slot)}
                        >
                          {slot.status === 'generating' ? '生成中…' : slot.asset ? '重绘' : '生成'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="ai-gallery-grid">
                  {visibleSlots.map((slot) => {
                    const groupList = currentPlatformSlots.filter((s) => s.group === slot.group);
                    const idxInGroup = groupList.findIndex((s) => s.id === slot.id);
                    const isHero = slot.group === 'main' && idxInGroup === 0;
                    return (
                      <div
                        key={slot.id}
                        className={`ai-art-card ${slot.enabled ? '' : 'excluded'} ${
                          drawerSlotId === slot.id ? 'active' : ''
                        }`}
                        onClick={() => setDrawerSlotId(slot.id)}
                      >
                        <div
                          className={`ai-art-frame ${slot.aspectRatio === '3:4' ? 'ratio-34' : ''}`}
                        >
                          {slot.asset ? (
                            <img src={slot.asset.url} alt={slot.role} />
                          ) : (
                            <div className="ai-art-placeholder">
                              <strong>
                                {slot.targetWidth}×{slot.targetHeight}
                              </strong>
                              <span>点击卡片可改文案与提示词</span>
                            </div>
                          )}
                          {slot.status === 'generating' ? (
                            <div className="ai-art-loading">
                              <LoaderCircle size={20} className="spin" />
                              <span>生图与合规裁切中…</span>
                            </div>
                          ) : null}
                          <div className="ai-art-top">
                            <button
                              type="button"
                              className={`ai-art-check ${slot.enabled ? 'checked' : ''}`}
                              aria-label="采用或取消此图"
                              onClick={(e) => {
                                e.stopPropagation();
                                updateSlot(slot.id, { enabled: !slot.enabled });
                              }}
                            >
                              {slot.enabled ? <Check size={12} strokeWidth={2.5} /> : null}
                            </button>
                            <span className={`ai-art-pill ${isHero ? 'hero' : ''}`}>
                              {isHero ? '首图 · 1:1' : slot.aspectRatio}
                            </span>
                          </div>
                          <div className="ai-art-dock" onClick={(e) => e.stopPropagation()}>
                            <div className="ai-dock-group">
                              <button
                                type="button"
                                className="icon-button ai-dock-icon"
                                disabled={idxInGroup <= 0}
                                title="前移"
                                onClick={() => moveSlot(slot.id, -1)}
                              >
                                <ArrowLeft size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-button ai-dock-icon"
                                disabled={idxInGroup >= groupList.length - 1}
                                title="后移"
                                onClick={() => moveSlot(slot.id, 1)}
                              >
                                <ArrowRight size={13} />
                              </button>
                              {slot.asset ? (
                                <button
                                  type="button"
                                  className="icon-button ai-dock-icon"
                                  title="放大预览"
                                  onClick={() => setLightboxSlot(slot)}
                                >
                                  <ZoomIn size={13} />
                                </button>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              className="button ai-dock-redraw"
                              disabled={slot.status === 'generating' || batchRunning}
                              onClick={() => void generateOneSlot(slot)}
                            >
                              {slot.asset ? '重绘' : '生成'}
                            </button>
                          </div>
                        </div>

                        <div className="ai-art-meta">
                          <strong title={slot.role}>{slot.role}</strong>
                          <div className="ai-art-sub">
                            {slot.asset ? (
                              <>
                                <span>
                                  {slot.asset.width}×{slot.asset.height} ·{' '}
                                  {Math.round(slot.asset.bytes / 1024)}KB
                                </span>
                                <span className="ai-ok">合规</span>
                              </>
                            ) : slot.error ? (
                              <span className="ai-slot-err" title={slot.error}>
                                {slot.error}
                              </span>
                            ) : (
                              <span>待生图</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {drawerSlot && canvasView === 'gallery' ? (
              <aside className="ai-card-drawer">
                <div className="ai-drawer-head">
                  <strong>{drawerSlot.role}</strong>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="关闭微调面板"
                    onClick={() => setDrawerSlotId(null)}
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="ai-drawer-body">
                  {drawerSlot.asset ? (
                    <div className="ai-drawer-preview" onClick={() => setLightboxSlot(drawerSlot)}>
                      <img src={drawerSlot.asset.url} alt={drawerSlot.role} />
                    </div>
                  ) : null}
                  <div className="ai-field">
                    <label>
                      画面卖点文案（留空不出字）
                      <input
                        value={drawerSlot.copyText}
                        onChange={(e) => updateSlot(drawerSlot.id, { copyText: e.target.value })}
                        disabled={drawerSlot.group === 'whiteBg'}
                      />
                    </label>
                  </div>
                  <div className="ai-field">
                    <div className="ai-preset-header">
                      <span>电商提示词模板（一键套用）</span>
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button
                          type="button"
                          className="button ghost small"
                          onClick={() => setCanvasView('presets')}
                        >
                          看效果图 →
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          onClick={() => {
                            setSavingPresetOpen((v) => !v);
                            setNewPresetName(drawerSlot.role.slice(0, 18));
                          }}
                        >
                          {savingPresetOpen ? '取消' : '+ 收藏'}
                        </button>
                      </div>
                    </div>
                    {savingPresetOpen ? (
                      <div className="ai-preset-save-row">
                        <input
                          placeholder="输入模板名称，如：男装夹克棚拍"
                          value={newPresetName}
                          onChange={(e) => setNewPresetName(e.target.value)}
                          maxLength={40}
                        />
                        <button
                          type="button"
                          className="button small primary"
                          onClick={() => handleSaveCustomPreset(drawerSlot)}
                        >
                          保存
                        </button>
                      </div>
                    ) : null}
                    <div className="ai-preset-tabs">
                      {(
                        [
                          'all',
                          'custom',
                          'hero',
                          'selling',
                          'apparel',
                          'beauty',
                          'food',
                          'tech',
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          className={`ai-preset-tab ${presetFilter === cat ? 'active' : ''}`}
                          onClick={() => setPresetFilter(cat)}
                        >
                          {AI_PROMPT_PRESET_CATEGORY_LABELS[cat]}
                          {cat === 'custom' && customPresets.length
                            ? ` (${customPresets.length})`
                            : ''}
                        </button>
                      ))}
                    </div>
                    <div className="ai-preset-list">
                      {filteredPromptPresets.length ? (
                        filteredPromptPresets.map((preset) => (
                          <div key={preset.id} className="ai-preset-chip">
                            <button
                              type="button"
                              className="ai-preset-chip-main"
                              title={preset.desc}
                              onClick={() => applyPromptPreset(drawerSlot, preset)}
                            >
                              <span className="ai-preset-chip-title">{preset.name}</span>
                              <span className="ai-preset-chip-tag">{preset.tag}</span>
                            </button>
                            {!preset.builtin ? (
                              <button
                                type="button"
                                className="ai-preset-chip-del"
                                aria-label={`删除自定义模板 ${preset.name}`}
                                onClick={() => handleDeleteCustomPreset(preset.id)}
                              >
                                <X size={12} />
                              </button>
                            ) : null}
                          </div>
                        ))
                      ) : (
                        <div className="ai-preset-empty">
                          暂无收藏模板，可修改下方提示词后点「+ 存为我的模板」
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="ai-field">
                    <label>
                      生图提示词
                      <textarea
                        rows={5}
                        value={drawerSlot.prompt}
                        onChange={(e) => updateSlot(drawerSlot.id, { prompt: e.target.value })}
                      />
                    </label>
                  </div>
                  {drawerSlot.error ? (
                    <div className="error-message">{drawerSlot.error}</div>
                  ) : null}
                  <label className="ai-check-inline">
                    <input
                      type="checkbox"
                      checked={drawerSlot.enabled}
                      onChange={(e) => updateSlot(drawerSlot.id, { enabled: e.target.checked })}
                    />
                    <span>确认上架时采用此图片</span>
                  </label>
                </div>
                <div className="ai-drawer-foot">
                  <button
                    type="button"
                    className="button primary"
                    style={{ width: '100%' }}
                    disabled={drawerSlot.status === 'generating' || batchRunning}
                    onClick={() => void generateOneSlot(drawerSlot)}
                  >
                    {drawerSlot.status === 'generating' ? (
                      <LoaderCircle size={15} className="spin" />
                    ) : (
                      <Sparkles size={15} strokeWidth={1.75} />
                    )}
                    {drawerSlot.status === 'generating' ? '正在重绘…' : '按修改后提示词重绘'}
                  </button>
                </div>
              </aside>
            ) : null}
          </div>

          <footer className="ai-stage-foot">
            <div className="ai-foot-summary">
              {totalReadyAll > 0 ? (
                <span>
                  已选 {selectedPlatforms.map((p) => platformMeta(p).label).join(' + ')} · 已生成{' '}
                  <strong>{totalReadyAll} 张合规图</strong>
                </span>
              ) : (
                <span>
                  {slots.length
                    ? `已规划 ${selectedPlatforms.length} 个平台共 ${slots.filter((s) => s.enabled).length} 张图位`
                    : `已选 ${selectedPlatforms.map((p) => platformMeta(p).label).join(' + ')}`}
                </span>
              )}
            </div>
            <div className="button-group">
              {batchRunning ? (
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    cancelBatchRef.current = true;
                    void window.desktop.aiImageCancel?.().catch(() => {});
                  }}
                >
                  停止批量生图
                </button>
              ) : (
                <button
                  type="button"
                  className="button"
                  disabled={!slots.some((s) => s.enabled)}
                  onClick={() => void runBatch()}
                >
                  <Sparkles size={15} strokeWidth={1.75} />
                  {totalReadyAll > 0 ? '批量重新生图' : '开始批量生图'}
                </button>
              )}
              <button
                type="button"
                className="button primary"
                disabled={batchRunning || committing || totalReadyMain === 0}
                onClick={() => void handleCommit()}
              >
                {committing ? <LoaderCircle size={15} className="spin" /> : null}
                {selectedPlatforms.length > 1
                  ? `确认全部 ${selectedPlatforms.length} 个平台并选店上架`
                  : '确认图片并选择店铺上架'}
              </button>
            </div>
          </footer>
        </section>
      </div>

      {distillModalOpen ? (
        <Modal title="风格蒸馏 · 提取可复用模板" onClose={() => setDistillModalOpen(false)}>
          <div className="ai-distill-modal">
            {productsWithImages.length ? (
              <div className="ai-distill-tabs">
                <button
                  type="button"
                  className={`ai-preset-tab ${distillSourceTab === 'upload' ? 'active' : ''}`}
                  onClick={() => setDistillSourceTab('upload')}
                >
                  拖入或上传本地图片
                </button>
                <button
                  type="button"
                  className={`ai-preset-tab ${distillSourceTab === 'library' ? 'active' : ''}`}
                  onClick={() => setDistillSourceTab('library')}
                >
                  从商品库选主图 / 详情图
                </button>
              </div>
            ) : null}

            {distillSourceTab === 'upload' ? (
              <div
                className={`ai-dropzone ai-distill-dropzone ${distillDragOver ? 'dragover' : ''}`}
                onClick={() => void handlePickDistillLocalFile()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDistillDragOver(true);
                }}
                onDragLeave={() => setDistillDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDistillDragOver(false);
                  void handleDropDistillFile(e.dataTransfer.files);
                }}
              >
                {distillAsset ? (
                  <div className="ai-distill-picked">
                    <img src={distillAsset.url} alt={distillAsset.name} />
                    <div>
                      <strong>已选参考图：{distillAsset.name}</strong>
                      <span>点击或重新拖入图片可替换</span>
                    </div>
                  </div>
                ) : (
                  <>
                    <Upload size={18} strokeWidth={1.75} />
                    <div>
                      <strong>把爆款参考图拖到这里，或点击选择本地图片</strong>
                      <span>支持 PNG / JPG · 系统会自动剥离原商品与品牌文字，只保留风格基因</span>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="ai-distill-library-box">
                <select
                  value={libraryPickerProduct?.id || ''}
                  onChange={(e) => setLibraryStyleProductId(e.target.value)}
                >
                  {productsWithImages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.title || '未命名商品'}（主图 {p.main.length} / 详情{' '}
                      {p.detail.length}）
                    </option>
                  ))}
                </select>
                <div className="ai-distill-lib-grid">
                  {libraryPickerGroups.flatMap((g) =>
                    g.assets.map((asset, idx) => (
                      <button
                        key={`${g.label}-${asset.id}-${idx}`}
                        type="button"
                        className={`ai-lib-picker-tile ${distillAsset?.id === asset.id ? 'selected' : ''}`}
                        onClick={() => {
                          setDistillAsset(asset);
                          setDistillPreview(null);
                        }}
                      >
                        <img src={asset.url} alt={asset.name} />
                        <span>
                          {g.label.replace('商品', '').replace('宝贝', '')} {idx + 1}
                        </span>
                      </button>
                    )),
                  )}
                </div>
              </div>
            )}

            <div className="ai-distill-section">
              <div className="ai-distill-label">模板归属图位</div>
              <div className="ai-distill-kind-group">
                {(
                  [
                    ['auto', '自动识别（推荐）'],
                    ['hero', '主图（首图）'],
                    ['carousel', '轮播图'],
                    ['detail', '详情图'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`ai-preset-tab ${distillSlotChoice === k ? 'active' : ''}`}
                    onClick={() => setDistillSlotChoice(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="ai-field" style={{ marginTop: 0 }}>
              <label>
                模板名称（选填，留空由 AI 自动命名）
                <input
                  value={distillHintName}
                  onChange={(e) => setDistillHintName(e.target.value)}
                  placeholder="例如：奶油洞石轻奢首图"
                  maxLength={32}
                />
              </label>
            </div>

            {/* 3. 蒸馏结果预览与确认入池 */}
            {distillPreview ? (
              <div className="ai-distill-result">
                <div className="ai-distill-result-head">
                  <strong>已提取结构化模板</strong>
                  <span className="ai-combo-pill on">
                    归入：{AI_PROMPT_SLOT_KIND_LABELS[distillPreview.slotKind]}
                  </span>
                </div>
                {distillPreview.strippedEntities.length ? (
                  <div className="ai-distill-stripped">
                    已自动剥离原商品/品牌词：{distillPreview.strippedEntities.join('、')}
                  </div>
                ) : null}
                <div className="ai-distill-row">
                  <div className="ai-field" style={{ flex: 1, marginTop: 0 }}>
                    <label>
                      模板名称
                      <input
                        value={distillPreview.name}
                        onChange={(e) =>
                          setDistillPreview((p) => (p ? { ...p, name: e.target.value } : p))
                        }
                      />
                    </label>
                  </div>
                  <div className="ai-field" style={{ width: 180, marginTop: 0 }}>
                    <label>
                      调整存入池子
                      <select
                        value={distillPreview.slotKind}
                        onChange={(e) => {
                          const nextKind = e.target.value as AiPromptSlotKind;
                          const nextTag =
                            nextKind === 'detail'
                              ? '详情模板'
                              : nextKind === 'carousel'
                                ? '轮播模板'
                                : '主图模板';
                          setDistillPreview((p) =>
                            p ? { ...p, slotKind: nextKind, tag: nextTag } : p,
                          );
                        }}
                      >
                        <option value="hero">主图模板（首图）</option>
                        <option value="carousel">轮播图模板（主图2~5）</option>
                        <option value="detail">详情图模板（竖屏）</option>
                      </select>
                    </label>
                  </div>
                </div>
                <div className="ai-field" style={{ marginTop: 6 }}>
                  <label>
                    蒸馏出的可复用提示词（可微调）
                    <textarea
                      rows={4}
                      value={distillPreview.prompt}
                      onChange={(e) =>
                        setDistillPreview((p) => (p ? { ...p, prompt: e.target.value } : p))
                      }
                    />
                  </label>
                </div>
              </div>
            ) : null}

            {error ? (
              <div className="ai-error" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            ) : null}

            <div className="ai-distill-footer">
              <button type="button" className="button" onClick={() => setDistillModalOpen(false)}>
                关闭
              </button>
              <button
                type="button"
                className={`button ${distillPreview ? '' : 'primary'}`}
                disabled={distillingStyle || !distillAsset}
                onClick={() => void handleRunModalDistill()}
              >
                {distillingStyle ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <Wand2 size={14} strokeWidth={1.75} />
                )}
                {distillingStyle ? '正在结构化蒸馏…' : distillPreview ? '重新蒸馏' : '开始蒸馏'}
              </button>
              {distillPreview ? (
                <button type="button" className="button primary" onClick={handleSaveModalDistill}>
                  <Check size={14} strokeWidth={2} />
                  存入模板池并加入组合
                </button>
              ) : null}
            </div>
          </div>
        </Modal>
      ) : null}

      {libraryStylePickerMode ? (
        <Modal
          title={
            libraryStylePickerMode === 'suite'
              ? '选择已采集/保存的爆款商品进行整套蒸馏'
              : '从商品库选一张详情图/主图作为风格参考'
          }
          onClose={() => setLibraryStylePickerMode(null)}
        >
          <div className="ai-lib-picker">
            <div className="ai-field" style={{ marginTop: 0 }}>
              <label>
                选择已保存的商品
                <select
                  value={libraryPickerProduct?.id || ''}
                  onChange={(e) => setLibraryStyleProductId(e.target.value)}
                >
                  {productsWithImages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.title || '未命名商品'}（主图 {p.main.length} / 详情{' '}
                      {p.detail.length}）
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {libraryStylePickerMode === 'suite' && libraryPickerProduct ? (
              <div className="ai-suite-picker-hint">
                AI 将自动抽样该商品的 <strong>首图(主图1) + 轮播图 + 代表详情图</strong>（最多 6
                张），剥离原商品后蒸馏成一套可直接复用到新品的完整分镜模板。
              </div>
            ) : null}
            <div className="ai-lib-picker-scroll">
              {libraryPickerGroups.map((group) => (
                <div key={group.label} className="ai-lib-picker-group">
                  <div className="ai-lib-picker-label">
                    {group.label}（{group.assets.length} 张
                    {libraryStylePickerMode === 'suite' ? ' · 预览' : ' · 点击直接选用'}）
                  </div>
                  <div className="ai-lib-picker-grid">
                    {group.assets.map((asset, idx) => (
                      <button
                        key={`${asset.id}-${idx}`}
                        type="button"
                        className="ai-lib-picker-tile"
                        onClick={() => {
                          if (libraryStylePickerMode !== 'suite') {
                            handleSelectLibraryStyleAsset(asset);
                          }
                        }}
                        title={
                          libraryStylePickerMode === 'suite'
                            ? asset.name
                            : '点击设为双图复刻风格参考图'
                        }
                      >
                        <img src={asset.url} alt={asset.name} />
                        <span>
                          {group.label.replace('商品', '').replace('宝贝', '')} {idx + 1}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {libraryStylePickerMode === 'suite' && libraryPickerProduct ? (
              <div className="button-group" style={{ justifyContent: 'flex-end', marginTop: 6 }}>
                <button
                  type="button"
                  className="button"
                  onClick={() => setLibraryStylePickerMode(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={distillingSuite}
                  onClick={() => void handleDistillProductSuite(libraryPickerProduct.id)}
                >
                  <Sparkles size={14} strokeWidth={1.75} />
                  开始整套蒸馏（主图 + 轮播 + 详情）
                </button>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {previewPreset ? (
        <Modal title={`模板预览 · ${previewPreset.name}`} onClose={() => setPreviewPreset(null)}>
          <div className="ai-preset-modal">
            {presetPreviewOf(previewPreset) ? (
              <div className="ai-preset-modal-img">
                <img src={presetPreviewOf(previewPreset)} alt={previewPreset.name} />
              </div>
            ) : null}
            <p className="ai-preset-modal-desc">{previewPreset.desc}</p>
            <div className="ai-field">
              <label>
                模板提示词骨架（套用时自动填入当前商品名称与卖点）
                <textarea rows={5} readOnly value={previewPreset.prompt} />
              </label>
            </div>
            <div className="button-group" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button type="button" className="button" onClick={() => setPreviewPreset(null)}>
                关闭
              </button>
              <button
                type="button"
                className="button primary"
                disabled={planning || batchRunning}
                onClick={() => {
                  const p = previewPreset;
                  setPreviewPreset(null);
                  void applyPromptPresetFromGallery(p);
                }}
              >
                {drawerSlotId
                  ? '套用到当前图位'
                  : currentPlatformSlots.length
                    ? '套用到主图 1'
                    : '以此模板生成分镜'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      {providerModalOpen ? (
        <AiImageProviderModal
          onClose={() => setProviderModalOpen(false)}
          onSaved={(next) => setProviderSettings(next)}
        />
      ) : null}

      {lightboxSlot?.asset ? (
        <Modal
          title={lightboxSlot.role}
          subtitle={`${platformMeta(lightboxSlot.platform).label} · ${lightboxSlot.asset.width}×${lightboxSlot.asset.height} · ${Math.round(lightboxSlot.asset.bytes / 1024)}KB`}
          onClose={() => setLightboxSlot(null)}
          wide
        >
          <div className="modal-body" style={{ alignItems: 'center' }}>
            <img
              src={lightboxSlot.asset.url}
              alt={lightboxSlot.role}
              style={{ maxWidth: '100%', maxHeight: '68vh', borderRadius: 8 }}
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
