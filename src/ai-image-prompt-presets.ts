export type AiPromptPresetCategory = 'hero' | 'selling' | 'apparel' | 'beauty' | 'food' | 'tech';
export type AiPromptSlotKind = 'hero' | 'carousel' | 'detail';

export type AiImagePromptPreset = {
  id: string;
  name: string;
  category: AiPromptPresetCategory;
  /** 模板所属图位池：主图(首图) / 轮播图 / 详情图 */
  slotKind: AiPromptSlotKind;
  tag: string;
  desc: string;
  prompt: string;
  previewUrl?: string;
  builtin?: boolean;
};

export const AI_PROMPT_SLOT_KIND_LABELS: Record<AiPromptSlotKind, string> = {
  hero: '主图模板（首图）',
  carousel: '轮播图模板（主图2~5）',
  detail: '详情图模板（竖屏）',
};

export const AI_PROMPT_PRESET_CATEGORY_LABELS: Record<
  AiPromptPresetCategory | 'all' | 'custom',
  string
> = {
  all: '全部精选',
  custom: '我的收藏',
  hero: '首图棚拍',
  selling: '卖点/拆解',
  apparel: '服饰鞋包',
  beauty: '美妆礼盒',
  food: '食品饮品',
  tech: '3C/汽配',
};

/**
 * 10 套精选电商高转化提示词预设（去品牌化 + 变量占位符 + 原图锁形保真约束）。
 * 占位符：{{product}}（当前商品名称）、{{sellingPoints}}（核心卖点/说明摘要）。
 */
export const BUILTIN_AI_IMAGE_PROMPT_PRESETS: readonly AiImagePromptPreset[] = [
  {
    id: 'lock_luxury_studio',
    name: '原图锁形 · 轻奢棚拍',
    category: 'hero',
    slotKind: 'hero',
    tag: '保真首图',
    desc: '100% 锁定实拍外观与标签文字，只换高级棚拍光影与柔和留白背景',
    builtin: true,
    prompt:
      '100%完整保留上传原图「{{product}}」的全部原始外观细节、造型比例、材质纹理与原有标签文字，不做任何变形或篡改；主体置于画面中心80%安全区内，搭配极简轻奢高级浅色渐变留白背景、自然柔焦逆光与精致几何道具点缀，浅景深突出商品质感，商业广告级4K高清棚拍摄影，无多余杂乱水印。',
  },
  {
    id: 'pure_white_packshot',
    name: '极简纯白底合规主图',
    category: 'hero',
    slotKind: 'hero',
    tag: '合规白底',
    desc: '纯白 #FFFFFF 背景 + 底部自然接触阴影，适配淘宝/天猫/拼多多白底图',
    builtin: true,
    prompt:
      '严格保留上传原图「{{product}}」的真实造型、颜色与细节，置于纯净无瑕的纯白色背景（#FFFFFF）中央，主体占画面约75%且四周留白均衡，底部保留极柔和自然的真实接触阴影，无任何文字、Logo、边框、多余道具或水印，高锐度商业静物电商白底精修摄影。',
  },
  {
    id: 'ecom_selling_infographic',
    name: '电商核心卖点信息图',
    category: 'selling',
    slotKind: 'carousel',
    tag: '卖点轮播',
    desc: '产品居中放大 + 模块化卖点引线结构，适合展示核心参数与利益点',
    builtin: true,
    prompt:
      '为「{{product}}」创作一张高转化电商卖点信息图，严格保持上传商品原图的真实外观与颜色。画面以产品高清特写为核心视觉，四周预留干净整齐的模块化留白信息分区与极简指向引线，突出展示核心卖点：{{sellingPoints}}。整体商业视觉克制高级、层次清晰、留白充足，适配电商主图与竖版详情页。',
  },
  {
    id: 'exploded_3d_structure',
    name: '3D 爆炸结构 / 材质剖面',
    category: 'selling',
    slotKind: 'carousel',
    tag: '高客单拆解',
    desc: '悬浮多层爆炸拆解视图，直观展现内部构造、多层材质或核心组件',
    builtin: true,
    prompt:
      '为「{{product}}」制作一张专业商业级 3D 爆炸拆解结构展示图，保持产品主体轮廓与配色与参考图一致。将核心部件、多层材质或内部精密结构沿轴线优雅悬浮展开，配合干净的高级灰/浅色渐变棚拍背景、清晰边缘轮廓光与真实材质反射，直观呈现「{{sellingPoints}}」的工艺与用料优势，超写实商业渲染质感。',
  },
  {
    id: 'split_comparison',
    name: '同款多场景四宫格',
    category: 'selling',
    slotKind: 'carousel',
    tag: '2×2场景宫格',
    desc: '同一产品外观锁死，自动生成 4 种不同氛围/季节场景的 2×2 高级宫格大片',
    builtin: true,
    prompt:
      '以 2×2 四宫格商业广告构图展示上传原图「{{product}}」：四格中产品外观轮廓、配色与标签细节保持 100% 高度一致，分别置于 4 种截然不同的高质感生活/季节场景与道具氛围中（如晨光自然、清爽户外、暖调居家、极简静物），四格色调和谐且各有辨识度，紧密体现「{{sellingPoints}}」，无多余杂乱文字，4K 商业摄影质感。',
  },
  {
    id: 'giftbox_family_set',
    name: '礼盒套装 / 家族陈列',
    category: 'beauty',
    slotKind: 'carousel',
    tag: '多件套/送礼',
    desc: '开盒仪式感与同系列组合陈列，提升客单价与品牌高级感',
    builtin: true,
    prompt:
      '为「{{product}}」创作一张高级品牌礼盒与套装陈列商业摄影图，完整保留上传商品外观、瓶身/包装细节与配色体系。采用精致开盒微俯拍构图，周围点缀与产品色调呼应的自然植物、丝带或温润石材台面，柔和自然侧光勾勒高级质感，画面留白克制、氛围统一，呈现成熟消费品牌的送礼与组合装仪式感。',
  },
  {
    id: 'apparel_lookbook',
    name: '品牌视觉画册 / 网格',
    category: 'apparel',
    slotKind: 'detail',
    tag: '服饰/鞋包画册',
    desc: '高级杂志感品牌视觉画册拼版，暖调自然光凸显服饰鞋包质感与格调',
    builtin: true,
    prompt:
      '围绕上传原图「{{product}}」打造一张高级杂志编辑风品牌视觉画册拼版图，严格保留原产品款式、色彩与材质细节。采用克制极简的网格排版，组合呈现产品多角度静物特写、细节工艺微距与自然光穿搭/陈列场景，整体采用温暖米白、浅砂与低饱和高级配色，柔和自然日光勾勒高级质感，凸显「{{sellingPoints}}」，呈现成熟品牌旗舰店调性。',
  },
  {
    id: 'apparel_craft_detail',
    name: '质地与使用感九宫格',
    category: 'beauty',
    slotKind: 'detail',
    tag: '3×3质感网格',
    desc: '极简奶油暖调 3×3 九宫格，同时呈现产品静物、材质/膏体微距与使用体验',
    builtin: true,
    prompt:
      '为「{{product}}」创作一张极简高级 3×3 九宫格商业质感大片，完整保留上传原图外观与包装细节。九宫格均衡融合产品局部静物特写、细腻材质/质地微距与自然真实的使用体验画面，统一采用象牙白、奶油米与香槟暖色调，柔和漫射棚拍光线搭配细腻通透阴影，呼应核心卖点「{{sellingPoints}}」，无杂乱文字，高端品牌视觉质感。',
  },
  {
    id: 'food_macro_appetizing',
    name: '食品饮品分层悬浮摄影',
    category: 'food',
    slotKind: 'carousel',
    tag: '分层微距',
    desc: '干净白底/浅底分层悬浮拆解，直观展示原料层次、新鲜冰感与食欲光泽',
    builtin: true,
    prompt:
      '为「{{product}}」拍摄一张高端商业分层悬浮拆解美食/饮品摄影图，保持上传原图主体的真实形态与色泽。采用纯净浅米白无缝棚拍背景，将产品的核心原料、配料层次或杯体/主体沿垂直轴线优雅悬浮分层呈现，细节刻画水珠、酥脆肌理或通透光影折射，突出「{{sellingPoints}}」，超清商业微距广告摄影，无杂乱遮挡文字。',
  },
  {
    id: 'tech_rim_light_poster',
    name: '3C/家电核心功能详情板',
    category: 'tech',
    slotKind: 'detail',
    tag: '功能+细节板',
    desc: '模块化电商详情图布局，集中展示核心功能实拍、匠心细节与使用步骤',
    builtin: true,
    prompt:
      '为「{{product}}」创作一张专业电商详情页功能展示图，严格保留上传商品的真实工业设计外观与按键结构。采用清晰整齐的商业模块化多图网格布局，分别呈现核心功能使用实拍、关键工艺细节特写与简洁操作场景，紧密围绕「{{sellingPoints}}」，干净白底搭配柔和浅灰卡片与高对比产品光影，信息层次分明，直接适配电商详情页。',
  },
];

export const CUSTOM_PROMPT_PRESETS_STORAGE_KEY = 'goods_workspace_custom_ai_prompt_presets_v1';

/** 把模板里的 {{product}} / {{sellingPoints}} 渲染成当前商品真实内容。 */
export function renderAiImagePromptPreset(
  templatePrompt: string,
  vars: { productName?: string; sellingPoints?: string },
): string {
  const product = String(vars.productName || '').trim() || '当前商品';
  const points =
    String(vars.sellingPoints || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || '高颜值与实用核心卖点';
  return String(templatePrompt || '')
    .replace(/\{\{\s*product\s*\}\}/gi, product)
    .replace(/\{\{\s*sellingPoints\s*\}\}/gi, points)
    .trim();
}

export function loadCustomAiPromptPresets(
  storage?: Pick<Storage, 'getItem'>,
): AiImagePromptPreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return [];
  try {
    const raw = store.getItem(CUSTOM_PROMPT_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is AiImagePromptPreset =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.prompt === 'string' &&
          item.name.trim().length > 0 &&
          item.prompt.trim().length > 0,
      )
      .slice(0, 50)
      .map((item) => ({
        id: item.id,
        name: item.name.trim().slice(0, 40),
        category: item.category || 'hero',
        slotKind:
          item.slotKind === 'carousel' || item.slotKind === 'detail' ? item.slotKind : 'hero',
        tag: (item.tag || '自定义').slice(0, 16),
        desc: (item.desc || '用户自定义收藏的电商提示词模板').slice(0, 80),
        prompt: item.prompt.trim(),
        ...(typeof item.previewUrl === 'string' && item.previewUrl
          ? { previewUrl: item.previewUrl }
          : {}),
        builtin: false,
      }));
  } catch {
    return [];
  }
}

export function saveCustomAiPromptPreset(
  input: {
    name: string;
    prompt: string;
    slotKind?: AiPromptSlotKind;
    tag?: string;
    desc?: string;
    previewUrl?: string;
  },
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): AiImagePromptPreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const name = String(input.name || '')
    .trim()
    .slice(0, 40);
  const prompt = String(input.prompt || '').trim();
  if (!name) throw new Error('请填写自定义模板名称');
  if (!prompt) throw new Error('提示词内容不能为空');
  const existing = loadCustomAiPromptPresets(store);
  const slotKind: AiPromptSlotKind =
    input.slotKind === 'carousel' || input.slotKind === 'detail' ? input.slotKind : 'hero';
  const nextItem: AiImagePromptPreset = {
    id: `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    category: slotKind === 'detail' ? 'selling' : 'hero',
    slotKind,
    tag: String(input.tag || AI_PROMPT_SLOT_KIND_LABELS[slotKind].slice(0, 4))
      .trim()
      .slice(0, 16),
    desc: String(input.desc || '自定义收藏模板')
      .trim()
      .slice(0, 80),
    prompt,
    ...(input.previewUrl ? { previewUrl: input.previewUrl } : {}),
    builtin: false,
  };
  const next = [nextItem, ...existing.filter((p) => p.name !== name)].slice(0, 50);
  store?.setItem(CUSTOM_PROMPT_PRESETS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function deleteCustomAiPromptPreset(
  id: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): AiImagePromptPreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const next = loadCustomAiPromptPresets(store).filter((p) => p.id !== id);
  store?.setItem(CUSTOM_PROMPT_PRESETS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export type CustomAiSuiteSlot = {
  group: 'main' | 'detail';
  role: string;
  aspectRatio: '1:1' | '3:4';
  prompt: string;
};

export type CustomAiSuitePreset = {
  id: string;
  name: string;
  desc: string;
  visualTone: string;
  coverUrl?: string;
  sourceLabel?: string;
  slots: CustomAiSuiteSlot[];
  createdAt: string;
};

export const CUSTOM_SUITE_PRESETS_STORAGE_KEY = 'goods_workspace_custom_ai_suite_presets_v1';

export function loadCustomAiSuitePresets(
  storage?: Pick<Storage, 'getItem'>,
): CustomAiSuitePreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return [];
  try {
    const raw = store.getItem(CUSTOM_SUITE_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is CustomAiSuitePreset =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          Array.isArray(item.slots) &&
          item.slots.length > 0,
      )
      .slice(0, 30);
  } catch {
    return [];
  }
}

export function saveCustomAiSuitePreset(
  input: Omit<CustomAiSuitePreset, 'id' | 'createdAt'>,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): CustomAiSuitePreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const name = String(input.name || '')
    .trim()
    .slice(0, 40);
  if (!name) throw new Error('套图模板名称不能为空');
  if (!input.slots?.length) throw new Error('套图模板至少包含 1 个分镜');
  const existing = loadCustomAiSuitePresets(store);
  const nextItem: CustomAiSuitePreset = {
    id: `suite_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    desc: String(input.desc || '')
      .trim()
      .slice(0, 90),
    visualTone: String(input.visualTone || '')
      .trim()
      .slice(0, 60),
    ...(input.coverUrl ? { coverUrl: input.coverUrl } : {}),
    ...(input.sourceLabel ? { sourceLabel: input.sourceLabel } : {}),
    slots: input.slots,
    createdAt: new Date().toISOString(),
  };
  const next = [nextItem, ...existing.filter((s) => s.name !== name)].slice(0, 30);
  store?.setItem(CUSTOM_SUITE_PRESETS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function deleteCustomAiSuitePreset(
  id: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): CustomAiSuitePreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const next = loadCustomAiSuitePresets(store).filter((s) => s.id !== id);
  store?.setItem(CUSTOM_SUITE_PRESETS_STORAGE_KEY, JSON.stringify(next));
  return next;
}
