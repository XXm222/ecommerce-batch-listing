import type { Store } from './store';
import type { CategoryAdaptationStore } from './category-adaptation';
import type { ModelMessage, ModelReply } from './model-client';
import { sanitizeProducts } from './product-service';
import { organizeFolderImages } from './folder-asset-organizer';
import type { DistillVisionBackend } from './ai-image-style-distill';
import {
  DOUYIN_TEMPLATE_FORMAT,
  newProduct,
  problems,
  TAOBAO_TEMPLATE_FORMAT,
} from '../src/domain';
import type {
  Asset,
  CategoryAdaptationProfile,
  CopilotActionCard,
  CopilotAttachedAsset,
  CopilotChatMessage,
  CopilotChatResponse,
  CopilotMediaPreview,
  CopilotToolLog,
  PlatformId,
  Product,
  Shop,
  Task,
} from '../src/types';

export type CopilotModelClient = {
  modelName?: string;
  complete: (
    messages: ModelMessage[],
    tools?: unknown[],
    signal?: AbortSignal,
    options?: { maxTokens?: number },
  ) => Promise<ModelReply>;
};

export type CopilotServiceDeps = {
  store: Store;
  adaptationStore: CategoryAdaptationStore;
  getModelClient: () => Promise<CopilotModelClient | null>;
  probeAndAdaptCategory: (input: {
    shopId: string;
    category: string;
    sampleTitle?: string;
    useAgent?: boolean;
  }) => Promise<{
    profile: CategoryAdaptationProfile;
    mappedCount: number;
    unresolved: { name: string; reason: string }[];
  }>;
  getVisionBackend?: () => Promise<DistillVisionBackend | null>;
  importImageFiles?: (filePaths: string[]) => Promise<Asset[]>;
};

const TOOL_LABELS: Record<string, string> = {
  get_workspace_summary: '查看工作台状态',
  inspect_failed_task: '排查失败任务详情',
  list_category_profiles: '查看类目适配档案',
  probe_and_adapt_category: '探测并适配类目',
  organize_folder_assets: '智能看图整理素材目录',
  create_product_from_brief: '按店铺类目建品入库',
  patch_product_attributes: '补齐本地商品属性',
  propose_create_draft_task: '生成新建存草稿确认卡',
  propose_retry_task: '生成重跑存草稿确认卡',
  prepare_diagnostic_report: '准备脱敏诊断包',
};

const COPILOT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_workspace_summary',
      description:
        '查看当前软件内的店铺列表（脱敏）、商品数量、最近失败任务列表以及已缓存的类目适配档案数量。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_failed_task',
      description:
        '查看指定失败任务（或不传 taskId 查看最近一条失败任务）的报错码、报错信息、商品类目与已填属性、最近日志。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '可选，任务 ID；留空则查最近一条失败任务' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_category_profiles',
      description: '列出本地已适配缓存的店铺类目档案，每个档案可导出专属标准 Excel。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'probe_and_adapt_category',
      description:
        '连接已登录的拼多多或抖店店铺，只读探测目标类目的后台真实必填属性与运费模板，并用 Agent 补齐推荐默认值后缓存，同时生成「导出专属 Excel」按钮。',
      parameters: {
        type: 'object',
        properties: {
          shopId: { type: 'string', description: '店铺 ID（可先调用 get_workspace_summary 获取）' },
          category: {
            type: 'string',
            description: '目标类目名称或完整路径，如「男装 > T恤」或「收纳盒」',
          },
          sampleTitle: {
            type: 'string',
            description: '可选，示例商品标题，用于辅助推断属性默认值',
          },
        },
        required: ['shopId', 'category'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'organize_folder_assets',
      description:
        '扫描用户提供的本地素材文件夹路径（哪怕图片全无命名/杂乱），自动去重、过滤过小垃圾图，优先调用视觉大模型「看图」自动选出首图、排好主图轮播顺序、排好详情图顺序、识别颜色 SKU 图并反推标题/类目/属性；若同时提供了 shopId，会自动按该店铺类目建品入库并弹出「一键存草稿」确认卡。',
      parameters: {
        type: 'object',
        properties: {
          folderPath: { type: 'string', description: '本地素材文件夹绝对路径' },
          shopId: {
            type: 'string',
            description: '可选，目标店铺 ID；提供后会自动按该店铺类目建品并弹出存草稿确认卡',
          },
          title: {
            type: 'string',
            description: '可选，指定商品标题；留空则使用看图推断的标题草稿',
          },
          category: { type: 'string', description: '可选，指定目标类目；留空则使用看图推断的类目' },
          groupPrice: { type: 'string', description: '可选，默认售价（元），默认「99」' },
          stock: { type: 'string', description: '可选，默认库存，默认「100」' },
          autoCreateProduct: {
            type: 'boolean',
            description: '提供 shopId 时是否自动建品入库，默认 true',
          },
        },
        required: ['folderPath'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_product_from_brief',
      description:
        '根据用户提供的零散素材（标题/类目/价格规格/属性/已附带图片），自动按指定店铺的类目适配档案（必要时自动探测）补齐必填属性与运费模板，生成标准商品写入本地资料库，并自动生成「一键推送至店铺存草稿」确认卡。',
      parameters: {
        type: 'object',
        properties: {
          shopId: {
            type: 'string',
            description: '目标店铺 ID（可先用 get_workspace_summary 获取）',
          },
          title: { type: 'string', description: '商品标题' },
          category: { type: 'string', description: '目标类目名称或完整路径，如「男装 > 羽绒服」' },
          code: { type: 'string', description: '可选，自定义商品编码；留空自动生成' },
          brand: { type: 'string', description: '可选，品牌名称，默认「无品牌」' },
          freight: { type: 'string', description: '可选，运费模板名；留空自动取店铺首个可用模板' },
          shipping: { type: 'string', description: '可选，发货承诺，默认「48小时内发货」' },
          skus: {
            type: 'array',
            description: 'SKU 规格价格库存列表，至少 1 条',
            items: {
              type: 'object',
              properties: {
                spec: { type: 'string', description: '规格名，如「黑色 / L」或「默认规格」' },
                groupPrice: { type: 'string', description: '拼单价/售价（元），如「199」' },
                singlePrice: { type: 'string', description: '可选，单买价/划线价（元）' },
                stock: { type: 'string', description: '可选，库存数，默认「100」' },
              },
              required: ['spec', 'groupPrice'],
            },
          },
          attributes: {
            type: 'object',
            description: '可选，已知的类目属性键值对，如 { "含绒量": "85%", "充绒量": "360g" }',
            additionalProperties: { type: 'string' },
          },
          mainAssetIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选，主图资产 ID 列表（用户附带图片时会自动传入）',
          },
          detailAssetIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选，详情图资产 ID 列表',
          },
          autoAdaptCategory: {
            type: 'boolean',
            description: '是否自动按目标店铺探测/复用类目适配规则补齐必填项，默认 true',
          },
        },
        required: ['shopId', 'title', 'category'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_create_draft_task',
      description:
        '为资料库中已有商品生成「推送至指定店铺保存草稿」确认卡，供用户点击确认后启动存草稿。',
      parameters: {
        type: 'object',
        properties: {
          productCode: { type: 'string', description: '商品编码或商品 ID' },
          shopId: { type: 'string', description: '目标店铺 ID' },
        },
        required: ['productCode', 'shopId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'patch_product_attributes',
      description:
        '只修改本地商品资料库中某件商品的属性或类目（不操作线上店铺），常用于补齐缺失的必填类目属性。',
      parameters: {
        type: 'object',
        properties: {
          productCode: { type: 'string', description: '商品编码（code）' },
          category: { type: 'string', description: '可选，更新目标类目路径' },
          freight: { type: 'string', description: '可选，更新运费模板名称' },
          attributes: {
            type: 'object',
            description: '要新增或更新的属性键值对，如 { "面料材质": "棉", "适用季节": "夏季" }',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['productCode'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_retry_task',
      description:
        '为某条失败任务生成「确认重跑存草稿」卡片，供用户点击确认后执行（绝不绕过用户确认直接跑店）。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '失败任务的 ID' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_diagnostic_report',
      description:
        '遇到底层接口变化、特殊规格绑定等软件暂不支持的问题时，生成「打开脱敏诊断包」卡片供用户预览并一键上报/导出。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '可选，关联失败任务 ID' },
          platform: { type: 'string', enum: ['pdd', 'taobao', 'douyin'], description: '平台标识' },
          categoryPath: { type: 'string', description: '类目名称或路径' },
        },
        additionalProperties: false,
      },
    },
  },
];

const SYSTEM_PROMPT = `你是「电商批量上架助手」的内置 AI 运营副驾驶。你的职责是用简洁、大白话帮助卖家排查存草稿失败原因、探测适配新类目并导出专属 Excel、补齐本地商品缺失属性，或打包脱敏诊断日志。

严格边界：
1. 你只能通过提供的工具读取脱敏信息与操作本地资料，绝不编造店铺数据或类目选项。
2. 涉及重跑店铺存草稿、导出文件、上报诊断日志时，通过对应工具生成确认操作卡片，让用户点按钮执行。
3. 遇到账号掉登录、滑块验证码、平台底层接口变动或特殊规格绑定（unsupported_category_spec）时，明确说明原因并调用 prepare_diagnostic_report 引导用户一键上报/导出脱敏诊断包，绝不强行编造参数。
4. 回答尽量精炼、结构清晰；展示商品清单、店铺列表、失败任务明细、类目必填属性或耗时统计时，优先使用标准 Markdown 表格（| 列名 | ... |）配合简短要点输出，直接给出下一步动作。`;

export class CopilotService {
  constructor(private deps: CopilotServiceDeps) {}

  async chat(input: {
    messages: CopilotChatMessage[];
    attachedAssets?: CopilotAttachedAsset[];
  }): Promise<CopilotChatResponse> {
    const client = await this.deps.getModelClient();
    if (!client) {
      return {
        reply:
          '当前还没有配置「Agent 模型」，配置后我就能帮你自动排查失败任务、探测新类目、按素材建品存草稿并导出专属 Excel。点击下方按钮去填写接口地址和 API Key（支持免费探测可用模型）。',
        toolLogs: [],
        actions: [{ kind: 'open_agent_settings', label: '前往配置 Agent 模型' }],
      };
    }

    const attachedAssets = Array.isArray(input.attachedAssets) ? input.attachedAssets : [];
    const userHistory = (input.messages || [])
      .filter(
        (m) => (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim(),
      )
      .slice(-12)
      .map((m) => ({ role: m.role, content: String(m.content).trim().slice(0, 2000) }));

    if (!userHistory.length) {
      throw new Error('请输入你想让 AI 助手处理的问题');
    }

    if (attachedAssets.length > 0) {
      const last = userHistory[userHistory.length - 1];
      if (last && last.role === 'user') {
        const mainIds = attachedAssets
          .filter((a) => a.role === 'main')
          .map((a) => `${a.name}(id=${a.id})`);
        const detailIds = attachedAssets
          .filter((a) => a.role === 'detail')
          .map((a) => `${a.name}(id=${a.id})`);
        const note = [
          mainIds.length ? `已附带主图：${mainIds.join('、')}` : '',
          detailIds.length ? `已附带详情图：${detailIds.join('、')}` : '',
        ]
          .filter(Boolean)
          .join('；');
        last.content = `${last.content}\n\n[系统提示：${note}]`;
      }
    }

    const conversation: ModelMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...userHistory,
    ];
    const toolLogs: CopilotToolLog[] = [];
    const actions: CopilotActionCard[] = [];
    let mediaPreview: CopilotMediaPreview | undefined;
    const pushAction = (card: CopilotActionCard) => {
      const key = JSON.stringify(card);
      if (!actions.some((a) => JSON.stringify(a) === key)) actions.push(card);
    };
    const setMediaPreview = (preview: CopilotMediaPreview) => {
      mediaPreview = preview;
    };

    const MAX_ROUNDS = 4;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const reply = await client.complete(
        conversation,
        round < MAX_ROUNDS - 1 ? COPILOT_TOOLS : undefined,
        undefined,
        { maxTokens: 1400 },
      );
      const msg = reply.message;
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (!calls.length) {
        return {
          reply: String(msg.content || '').trim() || '已完成处理，请查看上方工具执行记录。',
          toolLogs,
          actions,
          ...(mediaPreview ? { mediaPreview } : {}),
          usedModel: client.modelName,
        };
      }

      conversation.push({
        role: 'assistant',
        content: msg.content ?? '',
        tool_calls: calls,
      });

      for (const call of calls) {
        const name = call.function?.name || '';
        const label = TOOL_LABELS[name] || name;
        let args: Record<string, unknown> = {};
        try {
          args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          args = {};
        }
        try {
          const out = await this.executeTool(
            name,
            args,
            pushAction,
            attachedAssets,
            setMediaPreview,
          );
          toolLogs.push({ name, label, ok: true, summary: out.summary });
          conversation.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(out.data),
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          toolLogs.push({ name, label, ok: false, summary: errMsg.slice(0, 120) });
          conversation.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ error: errMsg }),
          });
        }
      }
    }

    return {
      reply: '已完成工具调用，请查看下方可执行操作卡片或继续告诉我你的需求。',
      toolLogs,
      actions,
      ...(mediaPreview ? { mediaPreview } : {}),
      usedModel: client.modelName,
    };
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
    pushAction: (card: CopilotActionCard) => void,
    attachedAssets: CopilotAttachedAsset[] = [],
    setMediaPreview?: (preview: CopilotMediaPreview) => void,
  ): Promise<{ summary: string; data: unknown }> {
    const shops = this.deps.store.all<Shop>('shops');
    const products = this.deps.store.all<Product>('products');
    const tasks = this.deps.store.all<Task>('tasks');

    if (name === 'get_workspace_summary') {
      const failedTasks = tasks
        .filter(
          (t) => t.status === 'failed' || t.status === 'awaiting_user' || t.status === 'uncertain',
        )
        .slice(-8)
        .reverse()
        .map((t) => ({
          id: t.id,
          productCode: t.productSnapshot?.code || '',
          productTitle: String(t.productSnapshot?.title || '').slice(0, 40),
          category: t.productSnapshot?.category || '',
          shopName: t.shopSnapshot?.name || '',
          errorCode: t.error?.code || '',
          errorMessage: String(t.error?.message || '').slice(0, 120),
        }));
      const profiles = this.deps.adaptationStore.list();
      return {
        summary: `${shops.length} 个店铺 · ${products.length} 件商品 · ${failedTasks.length} 条失败任务 · ${profiles.length} 个已适配类目`,
        data: {
          shops: shops.map((s) => ({
            id: s.id,
            name: s.name,
            platform: s.platform || 'pdd',
          })),
          productCount: products.length,
          recentFailedTasks: failedTasks,
          adaptedCategoryCount: profiles.length,
        },
      };
    }

    if (name === 'inspect_failed_task') {
      const targetId = String(args.taskId || '').trim();
      const task = targetId
        ? tasks.find((t) => t.id === targetId)
        : [...tasks]
            .reverse()
            .find(
              (t) =>
                t.status === 'failed' || t.status === 'awaiting_user' || t.status === 'uncertain',
            );
      if (!task) {
        return { summary: '当前没有找到失败任务', data: { found: false } };
      }
      const shop = shops.find((s) => s.id === task.shopId);
      const needsNewRelease =
        task.error?.code === 'unsupported_category_spec' || task.error?.code === 'platform_changed';
      const isPageFallback =
        (shop?.platform || 'pdd') === 'pdd' && task.executionMode !== 'pdd_api';
      const stepTimings = (task.timings || []).slice(-12).map((s) => ({
        step: s.step || s.name,
        ms: s.durationMs,
        status: s.status,
      }));
      return {
        summary: `已读取任务 ${task.productSnapshot?.code || task.id}（${task.error?.code || task.status} · ${isPageFallback ? '页面模拟模式' : task.executionMode || '默认模式'}）`,
        data: {
          found: true,
          taskId: task.id,
          status: task.status,
          platform: shop?.platform || 'pdd',
          executionMode: task.executionMode || 'page_dom',
          isPageFallback,
          hasGoodsId: Boolean(task.goodsId),
          shopId: task.shopId,
          shopName: task.shopSnapshot?.name || shop?.name || '',
          productCode: task.productSnapshot?.code || '',
          productTitle: task.productSnapshot?.title || '',
          category: task.productSnapshot?.category || '',
          freight: task.productSnapshot?.freight || '',
          attributes: (task.productSnapshot?.attributes || []).slice(0, 30),
          errorCode: task.error?.code || '',
          errorMessage: task.error?.message || '',
          needsNewRelease,
          stepTimings,
          recentLogs: (task.logs || []).slice(-8).map((l) => l.message),
        },
      };
    }

    if (name === 'list_category_profiles') {
      const list = this.deps.adaptationStore.list();
      for (const p of list.slice(0, 3)) {
        pushAction({
          kind: 'export_category_excel',
          label: `导出「${p.categoryPath.split('>').at(-1)?.trim() || p.categoryPath}」专属 Excel`,
          profileId: p.id,
          categoryPath: p.categoryPath,
        });
      }
      return {
        summary: `共 ${list.length} 个已缓存类目档案`,
        data: list.slice(0, 20).map((p) => ({
          id: p.id,
          platform: p.platform,
          shopName: p.shopName,
          categoryPath: p.categoryPath,
          requiredCount: p.properties.filter((x) => x.required).length,
          totalProps: p.properties.length,
          freightTemplates: p.freightTemplates,
          defaultValues: p.defaultValues,
        })),
      };
    }

    if (name === 'probe_and_adapt_category') {
      const shopId = String(args.shopId || '').trim();
      const category = String(args.category || '').trim();
      const sampleTitle = args.sampleTitle ? String(args.sampleTitle).trim() : undefined;
      const res = await this.deps.probeAndAdaptCategory({
        shopId,
        category,
        sampleTitle,
        useAgent: true,
      });
      pushAction({
        kind: 'export_category_excel',
        label: `导出「${res.profile.categoryPath.split('>').at(-1)?.trim() || category}」专属 Excel`,
        profileId: res.profile.id,
        categoryPath: res.profile.categoryPath,
      });
      return {
        summary: `已适配「${res.profile.categoryPath}」（必填 ${res.profile.properties.filter((p) => p.required).length} 项，自动补齐 ${res.mappedCount} 项）`,
        data: {
          profileId: res.profile.id,
          categoryPath: res.profile.categoryPath,
          freightTemplates: res.profile.freightTemplates,
          requiredProperties: res.profile.properties
            .filter((p) => p.required)
            .map((p) => ({
              name: p.name,
              controlType: p.controlType,
              options: p.options.slice(0, 12),
            })),
          mappedDefaults: res.profile.defaultValues,
          unresolved: res.unresolved,
        },
      };
    }

    if (name === 'organize_folder_assets') {
      const folderPath = String(args.folderPath || '').trim();
      if (!folderPath) throw new Error('请提供要整理的本地素材文件夹路径');
      const visionBackend = this.deps.getVisionBackend
        ? await this.deps.getVisionBackend().catch(() => null)
        : null;
      const organized = await organizeFolderImages(folderPath, { visionBackend });

      // 若指定了目标店铺且开启自动建品，则导入分好类的图片并自动适配类目建品入库
      const shopId = String(args.shopId || '').trim();
      const shouldCreate = Boolean(shopId) && args.autoCreateProduct !== false;
      let createdInfo: Record<string, unknown> | undefined;

      if (shouldCreate) {
        const shop = shops.find((s) => s.id === shopId);
        if (!shop) throw new Error(`找不到目标店铺（shopId=${shopId}）`);
        if (!this.deps.importImageFiles) {
          throw new Error('当前环境不支持导入本地图片文件');
        }
        const uniquePaths = Array.from(
          new Set([
            ...organized.main.map((i) => i.filePath),
            ...organized.detail.map((i) => i.filePath),
            ...organized.skuColors.map((s) => s.image.filePath),
          ]),
        );
        const importedAssets = uniquePaths.length
          ? await this.deps.importImageFiles(uniquePaths)
          : [];
        const assetByPath = new Map<string, Asset>();
        uniquePaths.forEach((fp, idx) => {
          if (importedAssets[idx]) assetByPath.set(fp, importedAssets[idx]);
        });

        const platform = (shop.platform || 'pdd') as PlatformId;
        const title = String(args.title || '').trim() || organized.titleDraft;
        const rawCategory = String(args.category || '').trim() || organized.categoryHint;
        let profile = rawCategory
          ? this.deps.adaptationStore.find(platform, shop.id, rawCategory)
          : undefined;
        let adaptNote = profile ? '已命中本地类目适配缓存' : '';
        if (!profile && rawCategory && (platform === 'pdd' || platform === 'douyin')) {
          try {
            const adapted = await this.deps.probeAndAdaptCategory({
              shopId: shop.id,
              category: rawCategory,
              sampleTitle: title,
              useAgent: true,
            });
            profile = adapted.profile;
            adaptNote = `已自动探测并适配类目（补齐 ${adapted.mappedCount} 项）`;
          } catch (err) {
            adaptNote = `类目在线探测未完成（${err instanceof Error ? err.message : String(err)}）`;
          }
        }

        const draft = newProduct();
        draft.source = 'AI助手目录整理';
        draft.expectedShop = shop.name;
        draft.shopId = shop.id;
        draft.templateFormat =
          platform === 'taobao'
            ? TAOBAO_TEMPLATE_FORMAT
            : platform === 'douyin'
              ? DOUYIN_TEMPLATE_FORMAT
              : '运营模板 v3';
        draft.code = `AI-${Date.now().toString(36).toUpperCase().slice(-6)}`;
        draft.title = title;
        draft.category = profile?.categoryPath || rawCategory;
        draft.brand = profile?.defaultValues?.['品牌'] || '无品牌';
        draft.freight = profile?.freightTemplates?.[0] || '';
        draft.shipping = profile?.shippingDefault || '48小时内发货';

        const defaultPrice = String(args.groupPrice || '99').trim() || '99';
        const defaultStock = String(args.stock || '100').trim() || '100';
        const usedAssets: Asset[] = [];

        organized.main.forEach((img, idx) => {
          const asset = assetByPath.get(img.filePath);
          if (!asset) return;
          const key = `main_${idx + 1}_${asset.name || `${asset.id}.jpg`}`;
          draft.images[key] = asset;
          draft.main.push(key);
          usedAssets.push(asset);
        });
        organized.detail.forEach((img, idx) => {
          const asset = assetByPath.get(img.filePath);
          if (!asset) return;
          const key = `detail_${idx + 1}_${asset.name || `${asset.id}.jpg`}`;
          draft.images[key] = asset;
          draft.detail.push(key);
          usedAssets.push(asset);
        });

        if (organized.skuColors.length > 0) {
          draft.skus = organized.skuColors.map((sc, idx) => {
            const asset = assetByPath.get(sc.image.filePath);
            let skuImgKey: string | undefined;
            if (asset) {
              skuImgKey = `sku_${idx + 1}_${asset.name || `${asset.id}.jpg`}`;
              draft.images[skuImgKey] = asset;
              usedAssets.push(asset);
            }
            return {
              spec: sc.color,
              group: defaultPrice,
              single: defaultPrice,
              stock: defaultStock,
              ...(skuImgKey ? { image: skuImgKey } : {}),
            };
          });
        } else {
          draft.skus = [
            { spec: '默认规格', group: defaultPrice, single: defaultPrice, stock: defaultStock },
          ];
        }

        if (platform === 'pdd' && !draft.reference) {
          const pNum = Number(defaultPrice);
          if (Number.isFinite(pNum) && pNum > 0) {
            draft.reference = String(Math.max(Math.ceil(pNum * 1.5), Math.ceil(pNum) + 1));
          }
        }

        const mergedAttrs = new Map<string, { value: string; required: boolean }>();
        for (const [k, v] of Object.entries(organized.inferredAttributes || {})) {
          mergedAttrs.set(k, { value: v, required: false });
        }
        for (const spec of profile?.properties || []) {
          const defVal = profile?.defaultValues?.[spec.name];
          if (defVal) mergedAttrs.set(spec.name, { value: defVal, required: spec.required });
        }
        draft.attributes = [...mergedAttrs.entries()].map(([attrName, info]) => ({
          name: attrName,
          value: info.value,
          required: info.required,
        }));

        const [sanitized] = sanitizeProducts(this.deps.store, [draft], usedAssets);
        this.deps.store.saveProducts([sanitized], usedAssets);
        const remainingIssues = problems(sanitized, platform);

        if (profile) {
          pushAction({
            kind: 'export_category_excel',
            label: `导出「${profile.categoryPath.split('>').at(-1)?.trim() || profile.categoryPath}」专属 Excel`,
            profileId: profile.id,
            categoryPath: profile.categoryPath,
          });
        }
        pushAction({
          kind: 'create_and_start_draft',
          label: `确认推送「${sanitized.code}」到「${shop.name}」存草稿`,
          productId: sanitized.id,
          productCode: sanitized.code,
          shopId: shop.id,
          shopName: shop.name,
        });
        createdInfo = {
          productId: sanitized.id,
          productCode: sanitized.code,
          category: sanitized.category,
          freight: sanitized.freight,
          skuCount: sanitized.skus.length,
          adaptNote,
          remainingIssues,
        };
        setMediaPreview?.({
          title: sanitized.title,
          usedVision: organized.usedVision,
          main: sanitized.main
            .map((k) => sanitized.images[k])
            .filter((a): a is Asset => Boolean(a))
            .slice(0, 6)
            .map((a) => ({ url: a.url, name: a.name })),
          detail: sanitized.detail
            .map((k) => sanitized.images[k])
            .filter((a): a is Asset => Boolean(a))
            .slice(0, 6)
            .map((a) => ({ url: a.url, name: a.name })),
          skuColors: organized.skuColors
            .map((sc) => {
              const a = assetByPath.get(sc.image.filePath);
              return a ? { color: sc.color, url: a.url } : null;
            })
            .filter((x): x is { color: string; url: string } => Boolean(x))
            .slice(0, 6),
        });
      }

      return {
        summary: `${organized.usedVision ? '视觉看图' : '尺寸规则'}整理完成：主图 ${organized.main.length} 张 · 详情 ${organized.detail.length} 张 · 颜色SKU ${organized.skuColors.length} 个${organized.stats.duplicateCount ? ` · 去重 ${organized.stats.duplicateCount} 张` : ''}`,
        data: {
          usedVision: organized.usedVision,
          visionNotice: organized.visionNotice,
          stats: organized.stats,
          titleDraft: organized.titleDraft,
          categoryHint: organized.categoryHint,
          sellingPoints: organized.sellingPoints,
          inferredAttributes: organized.inferredAttributes,
          mainFiles: organized.main.map((i, idx) => ({
            order: idx + 1,
            file: i.relPath,
            size: `${i.width}×${i.height}`,
          })),
          detailFiles: organized.detail.map((i, idx) => ({
            order: idx + 1,
            file: i.relPath,
            size: `${i.width}×${i.height}`,
          })),
          skuColors: organized.skuColors.map((s) => ({ color: s.color, file: s.image.relPath })),
          discarded: organized.discarded.map((d) => ({ file: d.image.relPath, reason: d.reason })),
          ...(createdInfo ? { createdProduct: createdInfo } : {}),
        },
      };
    }

    if (name === 'create_product_from_brief') {
      const shopId = String(args.shopId || '').trim();
      const shop = shops.find((s) => s.id === shopId);
      if (!shop) throw new Error(`找不到目标店铺（shopId=${shopId}），请先查看可用店铺列表`);
      const platform = (shop.platform || 'pdd') as PlatformId;
      const title = String(args.title || '').trim();
      const rawCategory = String(args.category || '').trim();
      if (!title) throw new Error('商品标题不能为空');
      if (!rawCategory) throw new Error('请提供商品目标类目');

      let profile = this.deps.adaptationStore.find(platform, shop.id, rawCategory);
      let adaptNote = profile ? '已命中本地类目适配缓存' : '';
      if (
        !profile &&
        args.autoAdaptCategory !== false &&
        (platform === 'pdd' || platform === 'douyin')
      ) {
        try {
          const adapted = await this.deps.probeAndAdaptCategory({
            shopId: shop.id,
            category: rawCategory,
            sampleTitle: title,
            useAgent: true,
          });
          profile = adapted.profile;
          adaptNote = `已自动探测并适配类目（补齐 ${adapted.mappedCount} 项）`;
        } catch (err) {
          adaptNote = `类目在线探测未完成（${err instanceof Error ? err.message : String(err)}），先按提供资料建品`;
        }
      }

      const draft = newProduct();
      draft.source = 'AI助手建品';
      draft.expectedShop = shop.name;
      draft.shopId = shop.id;
      draft.templateFormat =
        platform === 'taobao'
          ? TAOBAO_TEMPLATE_FORMAT
          : platform === 'douyin'
            ? DOUYIN_TEMPLATE_FORMAT
            : '运营模板 v3';
      const fallbackCode = `AI-${Date.now().toString(36).toUpperCase().slice(-6)}`;
      draft.code = String(args.code || '').trim() || fallbackCode;
      const existingCodes = new Set(products.map((p) => p.code));
      if (existingCodes.has(draft.code)) {
        draft.code = `${draft.code}-${Date.now().toString(36).slice(-3).toUpperCase()}`;
      }
      draft.title = title;
      draft.category = profile?.categoryPath || rawCategory;
      draft.brand = String(args.brand || '').trim() || profile?.defaultValues?.['品牌'] || '无品牌';
      draft.freight = String(args.freight || '').trim() || profile?.freightTemplates?.[0] || '';
      draft.shipping =
        String(args.shipping || '').trim() || profile?.shippingDefault || '48小时内发货';

      const rawSkus = Array.isArray(args.skus) ? args.skus : [];
      draft.skus = rawSkus.length
        ? rawSkus.map((s: any) => {
            const group = String(s?.groupPrice ?? s?.group ?? '99').trim();
            const single = String(s?.singlePrice ?? s?.single ?? group).trim() || group;
            return {
              spec: String(s?.spec || '默认规格').trim() || '默认规格',
              group,
              single,
              stock: String(s?.stock ?? '100').trim() || '100',
            };
          })
        : [{ spec: '默认规格', group: '99', single: '119', stock: '100' }];

      if (platform === 'pdd' && !draft.reference) {
        const firstPrice = Number(draft.skus[0]?.single || draft.skus[0]?.group);
        if (Number.isFinite(firstPrice) && firstPrice > 0) {
          draft.reference = String(
            Math.max(Math.ceil(firstPrice * 1.5), Math.ceil(firstPrice) + 1),
          );
        }
      }

      // 合并类目适配默认值 + 用户显式提供的属性（用户值优先）
      const mergedAttrs = new Map<string, { value: string; required: boolean }>();
      for (const spec of profile?.properties || []) {
        const defVal = profile?.defaultValues?.[spec.name];
        if (defVal) mergedAttrs.set(spec.name, { value: defVal, required: spec.required });
      }
      const userAttrs =
        args.attributes && typeof args.attributes === 'object'
          ? (args.attributes as Record<string, unknown>)
          : {};
      for (const [k, v] of Object.entries(userAttrs)) {
        const ck = String(k || '').trim();
        const cv = String(v || '').trim();
        if (ck && cv) {
          const prev = mergedAttrs.get(ck);
          mergedAttrs.set(ck, { value: cv, required: prev?.required ?? true });
        }
      }
      draft.attributes = [...mergedAttrs.entries()].map(([name, info]) => ({
        name,
        value: info.value,
        required: info.required,
      }));

      // 绑定图片资产（显式传入的 assetIds 优先，其次自动采用本次附带的主图/详情图）
      const allAssets = new Map(this.deps.store.all<Asset>('assets').map((a) => [a.id, a]));
      const mainIds =
        Array.isArray(args.mainAssetIds) && args.mainAssetIds.length
          ? args.mainAssetIds.map((id) => String(id))
          : attachedAssets.filter((a) => a.role === 'main').map((a) => a.id);
      const detailIds =
        Array.isArray(args.detailAssetIds) && args.detailAssetIds.length
          ? args.detailAssetIds.map((id) => String(id))
          : attachedAssets.filter((a) => a.role === 'detail').map((a) => a.id);

      const usedAssets: Asset[] = [];
      const attachGroup = (ids: string[], targetList: string[], prefix: string) => {
        ids.forEach((id, idx) => {
          const asset = allAssets.get(id);
          if (!asset) return;
          const key = `${prefix}_${idx + 1}_${asset.name || `${id}.jpg`}`;
          draft.images[key] = asset;
          targetList.push(key);
          usedAssets.push(asset);
        });
      };
      attachGroup(mainIds.slice(0, 10), draft.main, 'main');
      attachGroup(detailIds.slice(0, 20), draft.detail, 'detail');

      const [sanitized] = sanitizeProducts(this.deps.store, [draft], usedAssets);
      this.deps.store.saveProducts([sanitized], usedAssets);
      const remainingIssues = problems(sanitized, platform);

      if (profile) {
        pushAction({
          kind: 'export_category_excel',
          label: `导出「${profile.categoryPath.split('>').at(-1)?.trim() || profile.categoryPath}」专属 Excel`,
          profileId: profile.id,
          categoryPath: profile.categoryPath,
        });
      }
      pushAction({
        kind: 'create_and_start_draft',
        label: `确认推送「${sanitized.code}」到「${shop.name}」存草稿`,
        productId: sanitized.id,
        productCode: sanitized.code,
        shopId: shop.id,
        shopName: shop.name,
      });

      return {
        summary: `已建品「${sanitized.code}」（主图 ${sanitized.main.length} / 详情 ${sanitized.detail.length} / 属性 ${(sanitized.attributes || []).length}）`,
        data: {
          ok: true,
          productId: sanitized.id,
          productCode: sanitized.code,
          category: sanitized.category,
          freight: sanitized.freight,
          attributeCount: (sanitized.attributes || []).length,
          mainImageCount: sanitized.main.length,
          detailImageCount: sanitized.detail.length,
          adaptNote,
          remainingIssues,
        },
      };
    }

    if (name === 'propose_create_draft_task') {
      const codeOrId = String(args.productCode || '').trim();
      const shopId = String(args.shopId || '').trim();
      const prod = products.find((p) => p.code === codeOrId || p.id === codeOrId);
      if (!prod) throw new Error(`资料库中找不到商品「${codeOrId}」`);
      const shop = shops.find((s) => s.id === shopId);
      if (!shop) throw new Error(`找不到目标店铺（shopId=${shopId}）`);
      pushAction({
        kind: 'create_and_start_draft',
        label: `确认推送「${prod.code}」到「${shop.name}」存草稿`,
        productId: prod.id,
        productCode: prod.code,
        shopId: shop.id,
        shopName: shop.name,
      });
      return {
        summary: `已生成存草稿确认卡：${prod.code} → ${shop.name}`,
        data: { proposed: true, productId: prod.id, shopId: shop.id },
      };
    }

    if (name === 'patch_product_attributes') {
      const code = String(args.productCode || '').trim();
      const prod = products.find((p) => p.code === code || p.id === code);
      if (!prod) throw new Error(`资料库中找不到商品编码「${code}」`);
      const next = structuredClone(prod);
      if (typeof args.category === 'string' && args.category.trim()) {
        next.category = args.category.trim();
      }
      if (typeof args.freight === 'string' && args.freight.trim()) {
        next.freight = args.freight.trim();
      }
      const attrs =
        args.attributes && typeof args.attributes === 'object'
          ? (args.attributes as Record<string, unknown>)
          : {};
      const list = [...(next.attributes || [])];
      const updatedKeys: string[] = [];
      for (const [k, v] of Object.entries(attrs)) {
        const ck = String(k || '').trim();
        const cv = String(v || '').trim();
        if (!ck || !cv) continue;
        const idx = list.findIndex((a) => a.name.trim() === ck);
        if (idx >= 0) list[idx] = { ...list[idx], value: cv };
        else list.push({ name: ck, value: cv, required: true });
        updatedKeys.push(ck);
      }
      next.attributes = list;
      this.deps.store.saveProducts([next], []);
      return {
        summary: `已更新本地商品「${next.code}」${updatedKeys.length ? `属性：${updatedKeys.join('、')}` : '资料'}`,
        data: {
          ok: true,
          code: next.code,
          category: next.category,
          freight: next.freight,
          updatedKeys,
        },
      };
    }

    if (name === 'propose_retry_task') {
      const taskId = String(args.taskId || '').trim();
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new Error(`找不到任务 ${taskId}`);
      pushAction({
        kind: 'retry_task',
        label: `确认重跑「${task.productSnapshot?.code || task.id}」存草稿`,
        taskId: task.id,
        productCode: task.productSnapshot?.code || task.id,
        shopName: task.shopSnapshot?.name || '',
      });
      return {
        summary: `已生成重跑确认卡：${task.productSnapshot?.code || task.id}`,
        data: { proposed: true, taskId: task.id },
      };
    }

    if (name === 'prepare_diagnostic_report') {
      const taskId = args.taskId ? String(args.taskId).trim() : undefined;
      const platform = (args.platform as PlatformId | undefined) || 'pdd';
      const categoryPath = args.categoryPath ? String(args.categoryPath).trim() : undefined;
      pushAction({
        kind: 'open_diagnostic',
        label: '打开脱敏诊断包（预览 / 上报 / 导出）',
        ...(taskId ? { taskId } : {}),
        platform,
        ...(categoryPath ? { categoryPath } : {}),
      });
      return {
        summary: '已准备好脱敏诊断包入口卡片',
        data: { ready: true },
      };
    }

    throw new Error(`未授权的工具：${name}`);
  }
}
