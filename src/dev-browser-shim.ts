import type {
  AiImagePlanRequest,
  AiImageSlotPlan,
  Asset,
  DesktopApi,
  ImageProviderSettings,
  Product,
  Shop,
  Task,
  TaskUpdate,
  Workspace,
} from './types';
import { newProduct, problems } from './domain';
import { detectAiImageTemplate } from './ai-image-template';
import { applyShopListingRule, normalizeShopListingRule } from './shop-listing-rule';
import { normalizePlatform } from './platforms';

function makePreviewSvgDataUrl(title: string, sub: string, width: number, height: number): string {
  const dark = title.includes('细节') || title.includes('首屏');
  const bg = dark ? '#1a2433' : '#edf3f1';
  const fg = dark ? '#ffffff' : '#252d3b';
  const accent = dark ? '#4cc9a6' : '#24705f';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="${bg}"/>
    <rect x="${Math.round(width * 0.22)}" y="${Math.round(height * 0.18)}" width="${Math.round(width * 0.56)}" height="${Math.round(height * 0.44)}" rx="24" fill="${dark ? '#28364a' : '#ffffff'}" stroke="${accent}" stroke-opacity="0.28" stroke-width="3"/>
    <circle cx="${Math.round(width * 0.5)}" cy="${Math.round(height * 0.4)}" r="${Math.round(Math.min(width, height) * 0.12)}" fill="${accent}" fill-opacity="0.22"/>
    <text x="50%" y="${Math.round(height * 0.76)}" text-anchor="middle" fill="${fg}" font-family="-apple-system,PingFang SC,sans-serif" font-size="30" font-weight="700">${title.replace(/[<>&]/g, '')}</text>
    <text x="50%" y="${Math.round(height * 0.83)}" text-anchor="middle" fill="${accent}" font-family="-apple-system,PingFang SC,sans-serif" font-size="20">${sub.replace(/[<>&]/g, '')}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * 仅在 `vite` 开发模式且运行于普通浏览器（无 Electron preload）时注入的轻量预览替身，
 * 方便在侧边栏浏览器实时热更新调样式与交互；在 Electron 客户端与正式构建中绝不生效。
 */
export function installDevBrowserShim(): void {
  const isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  if (!isDev || window.desktop) return;

  const shops: Shop[] = [
    {
      id: 'dev-shop-1',
      name: 'Mandla旗舰店',
      account: 'Mandla旗舰店:小秘',
      credentialsSaved: true,
      loginMode: 'password',
      updatedAt: new Date().toISOString(),
      platform: 'pdd',
      browserProfile: {
        provider: 'bitbrowser',
        profileId: '36c698cdc37c456dadaf3fcf363dfbc4',
        profileSeq: 3,
        profileName: '拼多多',
      },
    },
    {
      id: 'dev-shop-2',
      name: '优品工厂直营店',
      account: '优品工厂直营店:运营',
      credentialsSaved: true,
      loginMode: 'password',
      updatedAt: new Date().toISOString(),
      platform: 'pdd',
      browserProfile: {
        provider: 'bitbrowser',
        profileId: 'dev-profile-2',
        profileSeq: 5,
        profileName: '拼多多二号店',
      },
    },
  ];

  const sampleMain1: Asset = {
    id: 'dev_asset_main_1',
    name: 'mj-main-1.jpg',
    url: makePreviewSvgDataUrl('筋膜枪主图 1', '800×800', 800, 800),
    bytes: 120 * 1024,
    width: 800,
    height: 800,
    format: 'jpg',
  };
  const sampleMain2: Asset = {
    id: 'dev_asset_main_2',
    name: 'mj-main-2.jpg',
    url: makePreviewSvgDataUrl('筋膜枪细节 2', '800×800', 800, 800),
    bytes: 118 * 1024,
    width: 800,
    height: 800,
    format: 'jpg',
  };
  const sampleDetail1: Asset = {
    id: 'dev_asset_detail_1',
    name: 'mj-detail-1.jpg',
    url: makePreviewSvgDataUrl('详情卖点图', '750×1000', 750, 1000),
    bytes: 160 * 1024,
    width: 750,
    height: 1000,
    format: 'jpg',
  };

  const sampleProd = newProduct();
  sampleProd.code = 'MJ-2026';
  sampleProd.title = '德国电机便携静音筋膜枪 专业深层肌肉放松按摩器';
  sampleProd.category = '运动按摩器材';
  sampleProd.brand = '无品牌';
  sampleProd.reference = '199';
  sampleProd.freight = '包邮模板';
  sampleProd.shipping = '48小时内发货';
  sampleProd.skus = [{ spec: '曜石黑【标配4头】', group: '129', single: '139', stock: '500' }];
  sampleProd.main = [sampleMain1.name, sampleMain2.name];
  sampleProd.detail = [sampleDetail1.name];
  sampleProd.images = {
    [sampleMain1.name]: sampleMain1,
    [sampleMain2.name]: sampleMain2,
    [sampleDetail1.name]: sampleDetail1,
  };
  sampleProd.savedAt = new Date().toISOString();

  let workspaceState: Workspace = {
    products: [sampleProd],
    shops,
    tasks: [],
    version: '0.1.70-dev',
    encryptionAvailable: true,
  };

  let providerSettings: ImageProviderSettings = {
    activeId: 'preset_gemini_default',
    presets: [
      {
        id: 'preset_gemini_default',
        name: 'Nano Banana（Gemini 原生）',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash-image-preview',
        concurrency: 2,
        keySaved: true,
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'preset_openai_default',
        name: 'OpenAI 兼容中转站',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-image-1',
        concurrency: 2,
        keySaved: false,
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'preset_volcengine_default',
        name: '火山引擎 · 即梦 Seedream',
        protocol: 'volcengine',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seedream-3-0-t2i-250415',
        concurrency: 2,
        keySaved: false,
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'preset_dashscope_default',
        name: '阿里云百炼 · 通义万相 Wanx',
        protocol: 'dashscope',
        baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        model: 'wanx2.1-t2i-plus',
        concurrency: 2,
        keySaved: false,
        updatedAt: new Date().toISOString(),
      },
    ],
  };

  const assetsMap = new Map<string, Asset>();
  const taskListeners = new Set<(task: TaskUpdate) => void>();
  const noopUnsub = () => () => {};
  const emitTask = (task: Task) => {
    const { productSnapshot: _omit, ...update } = task;
    for (const listener of taskListeners) listener(update);
  };

  const buildDevSlots = (input: AiImagePlanRequest): AiImageSlotPlan[] => {
    const mainW = 800;
    const mainH = 800;
    const detailW = input.platform === 'taobao' ? 790 : 750;
    const detailH = input.platform === 'taobao' ? 1054 : 1000;
    const slots: AiImageSlotPlan[] = [];
    const mainRoles = [
      '主图 1 · 高点击首图',
      '主图 2 · 核心卖点拆解',
      '主图 3 · 真实使用场景',
      '主图 4 · 工艺细节特写',
      '主图 5 · 卖点汇总 / 配置',
    ];
    const mainCount = Math.max(1, Math.min(10, Math.round(input.mainCount ?? 5)));
    for (let i = 0; i < mainCount; i++) {
      const role = mainRoles[i] || `主图 ${i + 1} · 补充卖点展示`;
      slots.push({
        id: `main_${i + 1}`,
        group: 'main',
        role,
        aspectRatio: '1:1',
        targetWidth: mainW,
        targetHeight: mainH,
        copyText:
          input.renderText !== false
            ? (input.sellingPoints || [])[i % Math.max(1, (input.sellingPoints || []).length)] ||
              input.heroBadge ||
              (input.title || '').slice(0, 14)
            : '',
        prompt: `${input.title || ''} · ${role}，保持实拍参考图外观一致`,
        enabled: true,
      });
    }
    if (input.platform === 'taobao') {
      if (input.taobaoExtras?.threeToFour) {
        slots.push({
          id: 'extra_34',
          group: 'threeToFour',
          role: '淘宝专属 · 3:4 竖版主图',
          aspectRatio: '3:4',
          targetWidth: 900,
          targetHeight: 1200,
          copyText: input.renderText !== false ? input.heroBadge || '' : '',
          prompt: `淘宝信息流 3:4 竖版主图 · ${input.title || ''}`,
          enabled: true,
        });
      }
      if (input.taobaoExtras?.whiteBg) {
        slots.push({
          id: 'extra_white',
          group: 'whiteBg',
          role: '淘宝专属 · 纯白底图',
          aspectRatio: '1:1',
          targetWidth: 800,
          targetHeight: 800,
          copyText: '',
          prompt: `纯白底 #FFFFFF 电商合规图 · ${input.title || ''}`,
          enabled: true,
        });
      }
    }
    const detailRoles = [
      '详情图 1 · 首屏痛点引入',
      '详情图 2 · 核心卖点精讲',
      '详情图 3 · 实景应用体验',
      '详情图 4 · 材质工艺细节',
      '详情图 5 · 性能配置对比',
      '详情图 6 · 规格参数与售后',
    ];
    const detailCount = Math.max(0, Math.min(20, Math.round(input.detailCount ?? 4)));
    for (let i = 0; i < detailCount; i++) {
      const role = detailRoles[i] || `详情图 ${i + 1} · 卖点补充说明`;
      slots.push({
        id: `detail_${i + 1}`,
        group: 'detail',
        role,
        aspectRatio: '3:4',
        targetWidth: detailW,
        targetHeight: detailH,
        copyText:
          input.renderText !== false
            ? (input.sellingPoints || [])[i % Math.max(1, (input.sellingPoints || []).length)] ||
              (input.title || '').slice(0, 16)
            : '',
        prompt: `详情页模块：${role} · ${input.title || ''}`,
        enabled: true,
      });
    }
    return slots;
  };

  const shim: Partial<DesktopApi> = {
    load: async () => workspaceState,
    browserConnection: async () => ({
      state: 'ready',
      message: '已连接',
      httpAddress: 'http://127.0.0.1:54345',
      wsAddress: 'ws://127.0.0.1:54345',
      serviceVersion: 'dev',
      extensionVersion: 'dev',
    }),
    bitbrowserList: async () => ({
      available: true,
      apiUrl: 'http://127.0.0.1:54345',
      message: '浏览器热更新预览模式',
      latencyMs: 18,
      checkedAt: new Date().toISOString(),
      profiles: [
        {
          id: '36c698cdc37c456dadaf3fcf363dfbc4',
          seq: 3,
          name: '拼多多-01 Mandla旗舰店',
          coreProduct: 'chrome',
          coreVersion: '148',
          cdpSupported: true,
          status: 1,
          remark: '业务二部 | 主账号 131****7187',
          running: true,
          debugPort: '60730',
        },
        {
          id: 'dev-profile-2',
          seq: 5,
          name: '拼多多-02 蓝小鱼甄选',
          coreProduct: 'chrome',
          coreVersion: '148',
          cdpSupported: true,
          status: 0,
          remark: '业务二部 | 主账号 132****6695',
          running: false,
        },
      ],
    }),
    bitbrowserGetConfig: async () => ({ apiUrl: 'http://127.0.0.1:54345' }),
    bitbrowserSaveConfig: async (apiUrl) => ({
      available: true,
      apiUrl: apiUrl || 'http://127.0.0.1:54345',
      message: '浏览器热更新预览模式',
      latencyMs: 12,
      checkedAt: new Date().toISOString(),
      profiles: [],
    }),
    bitbrowserOpen: async (profileId) => ({
      profileId,
      http: '127.0.0.1:60730',
      ws: 'ws://127.0.0.1:60730/devtools/browser/dev',
    }),
    bindShopBrowser: async ({ shopId, browserProfile }) => {
      workspaceState = {
        ...workspaceState,
        shops: workspaceState.shops.map((s) =>
          s.id === shopId
            ? {
                ...s,
                browserProfile: browserProfile ?? undefined,
                updatedAt: new Date().toISOString(),
              }
            : s,
        ),
      };
      return workspaceState;
    },
    concurrencyGet: async () => ({ maxConcurrentShops: 3, activeShopIds: [] }),
    concurrencySet: async (n) => ({ maxConcurrentShops: n, activeShopIds: [] }),
    updateState: async () => ({
      currentVersion: '0.1.70-dev',
      status: 'idle',
      feedUrl: '',
      received: 0,
    }),
    mcpStatus: async () => ({
      enabled: false,
      running: false,
      port: 39188,
      url: 'http://127.0.0.1:39188/mcp',
      token: 'dev-token',
      toolCount: 16,
    }),
    collectionState: async () => ({
      shopId: '',
      shopName: '',
      status: 'idle',
      message: '',
      goods: [],
      completeList: false,
      completed: 0,
      total: 0,
    }),
    onCollectionChanged: noopUnsub,
    onEnvNotice: noopUnsub,
    onUpdateChanged: noopUnsub,
    onShopLoginChanged: noopUnsub,
    onTaskChanged: (listener) => {
      taskListeners.add(listener);
      return () => taskListeners.delete(listener);
    },
    onWorkspaceChanged: noopUnsub,
    saveProducts: async (incoming) => {
      const nextProducts = [...workspaceState.products];
      for (const item of incoming) {
        const saved = { ...structuredClone(item), savedAt: new Date().toISOString() };
        const idx = nextProducts.findIndex((p) => p.id === saved.id);
        if (idx >= 0) nextProducts[idx] = saved;
        else nextProducts.unshift(saved);
      }
      workspaceState = { ...workspaceState, products: nextProducts };
      return workspaceState;
    },
    prepareTasks: async (input) => {
      const shop = workspaceState.shops.find((s) => s.id === input.shopId);
      if (!shop) throw new Error('店铺不存在');
      const platform = normalizePlatform(shop.platform);
      const effectiveRule =
        input.listingRule !== undefined
          ? normalizeShopListingRule(input.listingRule)
          : normalizeShopListingRule(shop.listingRule);
      const created: Task[] = input.productIds.map((pid) => {
        const prod = workspaceState.products.find((p) => p.id === pid);
        if (!prod) throw new Error('商品不存在');
        const { product: snapshot, summary } = applyShopListingRule(
          prod,
          { ...shop, listingRule: effectiveRule },
          platform,
        );
        const now = new Date().toISOString();
        return {
          id: `dev_task_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          shopId: shop.id,
          shopName: shop.name,
          platform,
          shopSnapshot: {
            name: shop.name,
            account: shop.account,
            updatedAt: shop.updatedAt,
            platform,
          },
          revision: 0,
          code: snapshot.code,
          title: snapshot.title,
          status: 'prepared',
          phase: '待执行',
          message: summary
            ? `已准备上架快照（差异化规则：${summary}）`
            : '已准备上架快照，等待浏览器执行',
          time: now,
          productSnapshot: snapshot,
          ...(effectiveRule ? { listingRule: effectiveRule } : {}),
          logs: [
            {
              time: now,
              message: summary
                ? `已套用多店差异化规则：${summary}；目标窗口：比特 #${shop.browserProfile?.profileSeq ?? '-'}`
                : `已按原资料生成上架快照；目标窗口：比特 #${shop.browserProfile?.profileSeq ?? '-'}`,
            },
          ],
          executionMode:
            platform === 'pdd' ? 'pdd_api' : platform === 'douyin' ? 'douyin_api' : undefined,
        };
      });
      workspaceState = { ...workspaceState, tasks: [...created, ...workspaceState.tasks] };
      return { workspace: workspaceState, taskIds: created.map((t) => t.id) };
    },
    runTasks: async (ids) => {
      const idSet = new Set(ids);
      const now = new Date().toISOString();
      workspaceState = {
        ...workspaceState,
        tasks: workspaceState.tasks.map((t) => {
          if (!idSet.has(t.id)) return t;
          const shop = workspaceState.shops.find((s) => s.id === t.shopId);
          const bitLabel =
            shop?.browserProfile?.provider === 'bitbrowser'
              ? `比特窗口 #${shop.browserProfile.profileSeq ?? ''}（${shop.browserProfile.profileName || shop.name}）`
              : '系统浏览器';
          const skuSummary = (t.productSnapshot.skus || [])
            .map((s) => `${s.spec} ¥${s.group || s.single}${s.code ? ` [${s.code}]` : ''}`)
            .join(' / ');
          const updated: Task = {
            ...t,
            revision: (t.revision || 0) + 1,
            status: 'running',
            startedAt: now,
            phase: '正在连接店铺窗口并填写商品资料',
            message: `已派发至 ${bitLabel} · 主图 ${t.productSnapshot.main.length} 张 / 详情图 ${t.productSnapshot.detail.length} 张 · ${skuSummary}`,
            logs: [
              ...(t.logs || []),
              {
                time: now,
                message: `开始执行上架动作 → 连接 ${bitLabel}，提交标题「${t.title}」，首图「${t.productSnapshot.main[0] || '-'}」，SKU：${skuSummary}`,
              },
            ],
            timings: [
              {
                attempt: 1,
                name: '连接比特窗口',
                step: 'connect',
                status: 'done',
                startedAt: now,
                endedAt: now,
                durationMs: 120,
              },
              {
                attempt: 1,
                name: '填写商品基础信息与上传主图',
                step: 'basic',
                status: 'running',
                startedAt: now,
              },
            ],
          };
          return updated;
        }),
      };
      // 模拟短暂填写后保存到草稿箱，方便预览完整闭环动作
      window.setTimeout(() => {
        const doneAt = new Date().toISOString();
        workspaceState = {
          ...workspaceState,
          tasks: workspaceState.tasks.map((t) => {
            if (!idSet.has(t.id) || t.status !== 'running') return t;
            const goodsId = `DRAFT_${Math.floor(100000 + Math.random() * 900000)}`;
            const finished: Task = {
              ...t,
              revision: (t.revision || 0) + 1,
              status: 'succeeded',
              completedAt: doneAt,
              runElapsedMs: 800,
              goodsId,
              phase: '已保存至后台草稿箱',
              message: `草稿保存成功（${goodsId}）· 标题「${t.title}」`,
              result: {
                goodsId,
                status: '草稿已保存',
                shopName: t.shopName,
                title: t.title,
                verifiedAt: doneAt,
              },
              logs: [
                ...(t.logs || []),
                {
                  time: doneAt,
                  message: `草稿箱回读确认成功：草稿编号 ${goodsId}（主图 ${t.productSnapshot.main.length} 张，详情图 ${t.productSnapshot.detail.length} 张）`,
                },
              ],
              timings: [
                {
                  attempt: 1,
                  name: '连接比特窗口',
                  step: 'connect',
                  status: 'done',
                  startedAt: t.startedAt || doneAt,
                  endedAt: doneAt,
                  durationMs: 120,
                },
                {
                  attempt: 1,
                  name: '填写商品基础信息与上传主图',
                  step: 'basic',
                  status: 'done',
                  startedAt: t.startedAt || doneAt,
                  endedAt: doneAt,
                  durationMs: 420,
                },
                {
                  attempt: 1,
                  name: '保存草稿并回读确认',
                  step: 'save',
                  status: 'done',
                  startedAt: doneAt,
                  endedAt: doneAt,
                  durationMs: 260,
                },
              ],
            };
            emitTask(finished);
            return finished;
          }),
        };
      }, 900);
      return workspaceState;
    },
    aiImageConfigGet: async () => providerSettings,
    aiImageConfigSave: async (input) => {
      const id = input.id || `preset_${Date.now()}`;
      const existingIdx = providerSettings.presets.findIndex((p) => p.id === id);
      const nextPreset = {
        id,
        name: input.name,
        protocol: input.protocol,
        baseUrl: input.baseUrl,
        model: input.model,
        concurrency: input.concurrency ?? 2,
        keySaved: Boolean(
          input.apiKey || (existingIdx >= 0 && providerSettings.presets[existingIdx].keySaved),
        ),
        updatedAt: new Date().toISOString(),
      };
      const presets = [...providerSettings.presets];
      if (existingIdx >= 0) presets[existingIdx] = nextPreset;
      else presets.push(nextPreset);
      providerSettings = { activeId: id, presets };
      return providerSettings;
    },
    aiImageConfigDelete: async (id) => {
      const presets = providerSettings.presets.filter((p) => p.id !== id);
      providerSettings = { activeId: presets[0]?.id || '', presets };
      return providerSettings;
    },
    aiImageConfigSetActive: async (id) => {
      providerSettings = { ...providerSettings, activeId: id };
      return providerSettings;
    },
    aiImageConfigTest: async (input) => ({
      ok: true,
      model: input.model,
      durationMs: 420,
      message: `热更新预览模式校验通过 · ${input.model} · 0.42 秒`,
    }),
    aiImageConfigProbeModels: async (input) => ({
      ok: true,
      source: 'remote',
      durationMs: 280,
      message: '热更新预览模式已探测到 3 个模型',
      models: [
        {
          id: input.model || 'gemini-2.5-flash-image-preview',
          imageGen: true,
          referenceEdit: input.protocol !== 'dashscope',
          vision: input.protocol === 'gemini',
        },
        { id: 'gpt-image-1', imageGen: true, referenceEdit: true, vision: false },
        { id: 'gpt-4o', imageGen: false, referenceEdit: false, vision: true },
      ],
    }),
    probeAgentModels: async () => ({
      ok: true,
      source: 'remote',
      durationMs: 260,
      message: '热更新预览模式已探测到 2 个模型',
      models: [
        { id: 'gpt-4o', imageGen: false, referenceEdit: false, vision: true },
        { id: 'deepseek-chat', imageGen: false, referenceEdit: false, vision: false },
      ],
    }),
    categoryRecipesList: async () => [],
    categoryRecipeDetail: async () => null,
    categoryRecipeSetStatus: async () => [],
    categoryRecipeDelete: async () => [],
    categoryRecipeExport: async () => null,
    categoryRecipeImport: async () => null,
    categoryListProfiles: async () => [],
    categoryDeleteProfile: async () => [],
    categoryProbeAndAdapt: async (input) => ({
      profile: {
        id: `cat-dev-${Date.now()}`,
        platform: 'pdd',
        shopId: input.shopId,
        shopName: '预览店铺',
        categoryPath: input.category,
        freightTemplates: ['默认包邮模板'],
        shippingDefault: '48小时内发货',
        properties: [
          { name: '材质', required: true, controlType: 'single', options: ['纯棉', '涤纶'] },
        ],
        defaultValues: { 材质: '纯棉' },
        verifiedAt: new Date().toISOString(),
        source: 'probe',
      },
      mappedCount: 1,
      unresolved: [],
    }),
    categoryExportTemplate: async () => ({ canceled: false, filePath: 'preview.xlsx' }),
    diagnosticConfigGet: async () => ({ endpointUrl: '' }),
    diagnosticConfigSave: async (input) => ({
      endpointUrl: input.endpointUrl,
      updatedAt: new Date().toISOString(),
    }),
    diagnosticBuild: async (input) => ({
      schemaVersion: 1,
      appVersion: '0.2.2',
      createdAt: new Date().toISOString(),
      platform: input.platform || 'pdd',
      errorCode: 'manual_feedback',
      sanitizedMessage: '热更新预览模式诊断包',
      categoryPath: input.categoryPath || '',
      propertySpecs: [],
      skuDimensionCount: 1,
      userNote: input.userNote,
    }),
    diagnosticExport: async () => ({ canceled: false, filePath: 'diagnostic.json' }),
    diagnosticUpload: async () => ({ ok: true, message: '热更新预览模式已模拟上报' }),
    copilotChat: async (input) => ({
      reply: `热更新预览模式收到指令：「${input.messages.at(-1)?.content || ''}」。在桌面端配置 Agent 模型后，我会调用内置安全工具帮你排查失败任务、探测新类目或导出专属标准 Excel。`,
      toolLogs: [
        { name: 'get_workspace_summary', label: '查看工作台状态', ok: true, summary: '预览模式' },
      ],
      actions: [{ kind: 'open_agent_settings', label: '配置 Agent 模型' }],
    }),
    copilotCreateAndStartTask: async () => ({
      workspace: workspaceState,
      taskIds: [`dev-task-${Date.now()}`],
    }),
    copilotPickFolder: async () => 'D:\\示例素材文件夹',
    copilotResolveDroppedPaths: async () => ({ folders: [], imageAssets: [] }),
    aiImagePickRefImages: async () => {
      const asset: Asset = {
        id: `dev-ref-${Date.now()}`,
        name: '示例产品实拍图.png',
        url: makePreviewSvgDataUrl('产品实拍参考图', '800×800 · 预览占位', 800, 800),
        width: 800,
        height: 800,
        bytes: 186 * 1024,
        format: 'png',
      };
      assetsMap.set(asset.id, asset);
      return [asset];
    },
    aiImageImportRefPaths: async (files) => {
      const out: Asset[] = [];
      for (const file of files.slice(0, 5)) {
        const url = URL.createObjectURL(file);
        const asset: Asset = {
          id: `dev-drop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          url,
          width: 800,
          height: 800,
          bytes: file.size || 120 * 1024,
          format: 'jpg',
        };
        assetsMap.set(asset.id, asset);
        out.push(asset);
      }
      return out;
    },
    aiImagePickLocalResult: async () => {
      const asset: Asset = {
        id: `dev-local-${Date.now()}`,
        name: '本地实拍混排.jpg',
        url: makePreviewSvgDataUrl('本地实拍混排', '800×800 · 已合入画布', 800, 800),
        width: 800,
        height: 800,
        bytes: 210 * 1024,
        format: 'jpg',
      };
      assetsMap.set(asset.id, asset);
      return asset;
    },
    aiImageGenerateTitles: async (input) => {
      const desc = input.productDescription.trim() || '便携静音筋膜枪';
      const core = desc.split(/[\n，,。；;]/)[0].slice(0, 16) || '品质精选好物';
      const titles: Partial<
        Record<import('./platforms').PlatformId, { title: string; shortTitle?: string }>
      > = {};
      for (const pf of input.platforms) {
        if (pf === 'pdd') titles.pdd = { title: `${core} 工厂直发静音便携新款` };
        else if (pf === 'taobao') titles.taobao = { title: `${core} 官方升级款家用便携送收纳包` };
        else if (pf === 'douyin')
          titles.douyin = { title: `${core} 同款好物实用推荐`, shortTitle: core };
      }
      return { titles, usedAi: false };
    },
    aiImagePlanSlots: async (input) => {
      const platforms = input.platforms?.length ? input.platforms : [input.platform || 'pdd'];
      const desc = (input.productDescription || '').trim() || '品质精选好物';
      const core = desc.split(/[\n，,。；;]/)[0].slice(0, 16) || '精选商品';
      const plans = platforms.map((pf) => {
        const title =
          input.platformTitles?.[pf]?.trim() ||
          (pf === 'pdd'
            ? `${core} 工厂直发静音便携新款`
            : pf === 'taobao'
              ? `${core} 官方升级款家用便携`
              : `${core} 同款好物实用推荐`);
        const slots = buildDevSlots({
          ...input,
          platform: pf,
          title,
          sellingPoints: desc.split(/[\n，,。；;]/).filter(Boolean),
        });
        return {
          platform: pf,
          title,
          ...(pf === 'douyin' ? { shortTitle: core } : {}),
          slots: slots.map((s) => ({ ...s, id: `${pf}_${s.id}` })),
        };
      });
      const resolvedTemplateId =
        input.templateId && input.templateId !== 'auto'
          ? input.templateId
          : detectAiImageTemplate(desc);
      return { plans, slots: plans[0]?.slots || [], resolvedTemplateId, usedAi: false };
    },
    aiImageCancel: async () => ({ cancelled: 0 }),
    aiImageDistillStyle: async (input) => ({
      slotKind: input?.slotKind && input.slotKind !== 'auto' ? input.slotKind : 'hero',
      name: '开发预览风格',
      tag: '主图模板',
      desc: '预览模式蒸馏示例风格',
      prompt: '100%完整保留上传原图「{{product}}」的全部原始外观细节，突出「{{sellingPoints}}」。',
      asset: {
        id: 'demo',
        name: 'demo.jpg',
        url: '',
        width: 800,
        height: 800,
        bytes: 1024,
        format: 'jpg',
      },
    }),
    aiImageDistillProductSuite: async () => ({
      name: '开发预览爆款套图',
      desc: '预览模式整套蒸馏套图',
      visualTone: '暖米棚拍柔光',
      slots: [
        {
          group: 'main',
          role: '首图 · 吸睛棚拍',
          aspectRatio: '1:1',
          prompt: '100%完整保留上传原图「{{product}}」外观，突出「{{sellingPoints}}」',
        },
      ],
      coverUrl: '',
      sourceProductCode: 'DEMO',
      sourceProductTitle: '示例商品',
      sampledCount: 1,
    }),
    aiImageGenerateSlot: async (input) => {
      await new Promise((r) => setTimeout(r, 380));
      const asset: Asset = {
        id: `dev-gen-${input.slot.id}-${Date.now()}`,
        name: `ai-${input.platform}-${input.slot.id}.jpg`,
        url: makePreviewSvgDataUrl(
          input.slot.copyText || input.slot.role,
          `${input.slot.targetWidth}×${input.slot.targetHeight} · ${input.slot.role}`,
          input.slot.targetWidth,
          input.slot.targetHeight,
        ),
        width: input.slot.targetWidth,
        height: input.slot.targetHeight,
        bytes: 340 * 1024,
        format: 'jpg',
      };
      assetsMap.set(asset.id, asset);
      return { asset, durationMs: 380 };
    },
    aiImageCommitProduct: async (input) => {
      const target =
        (input.existingProductId &&
          workspaceState.products.find((p) => p.id === input.existingProductId)) ||
        newProduct();
      const next: Product = {
        ...structuredClone(target),
        title: input.productInfo.title || target.title || 'AI 生图商品',
        code: input.productInfo.code || target.code || `AI-${Date.now().toString(36).slice(-4)}`,
        main: [],
        detail: [],
        images: { ...target.images },
        savedAt: new Date().toISOString(),
      };
      for (const s of input.slots) {
        const asset = assetsMap.get(s.assetId);
        if (!asset) continue;
        next.images[asset.name] = asset;
        if (s.group === 'main') next.main.push(asset.name);
        else if (s.group === 'detail') next.detail.push(asset.name);
      }
      const others = workspaceState.products.filter((p) => p.id !== next.id);
      workspaceState = { ...workspaceState, products: [next, ...others] };
      return {
        workspace: workspaceState,
        product: next,
        issues: problems(next, input.platform),
      };
    },
  };

  window.desktop = new Proxy(shim as DesktopApi, {
    get(target, prop) {
      if (prop in target) return target[prop as keyof DesktopApi];
      return async () => {
        throw new Error('该操作需要在 Electron 桌面窗口中执行（当前为浏览器热更新样式预览）');
      };
    },
  });
}
