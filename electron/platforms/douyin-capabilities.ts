import type { DyField, DySchema } from './douyin-api-draft';
import type { DouyinProfile } from './douyin-profile';

export type DouyinCapabilityState = 'supported' | 'unsupported' | 'unknown';

export type DouyinAttributeCapability = {
  id: string;
  name: string;
  required: boolean | 'unknown';
  options: Array<{ id: string; name: string }>;
};

/**
 * 一次执行的 schema 投影。
 * 不持久化 schema.context，避免把 token/n_token 写入店铺配置或任务日志。
 */
export type DouyinCapabilities = {
  shopId: string;
  leafId: string;
  observedAt: string;
  nodes: Record<string, DouyinCapabilityState>;
  attributes: DouyinAttributeCapability[];
  sku: { supported: DouyinCapabilityState; maxDimensions?: number };
  installation: DouyinCapabilityState;
  diagnostics: string[];
};

function field(model: Record<string, DyField>, key: string): DyField | undefined {
  return model[key];
}

function state(value: unknown): DouyinCapabilityState {
  return value ? 'supported' : 'unsupported';
}

/** 从已确认店铺 + 叶子 schema 构建能力矩阵，不猜未在 schema 中表达的能力。 */
export function buildDouyinCapabilities(input: {
  shopId: string;
  leafId: string;
  schema: DySchema;
  profile: DouyinProfile;
  installationTemplatesKnown?: boolean;
}): DouyinCapabilities {
  const model = input.schema.model || {};
  const diagnostics: string[] = [];
  const propItems = Array.isArray(field(model, 'category_properties')?.items)
    ? (field(model, 'category_properties')?.items as DyField[])
    : [];
  if (!propItems.length) diagnostics.push('schema 未声明 category_properties.items，类目属性能力未知');

  const attributes = propItems.map((item) => ({
    id: String(item.id ?? item.property_id ?? ''),
    name: String(item.label ?? item.property_name ?? ''),
    required: typeof item.required === 'boolean' ? item.required : 'unknown' as const,
    options: Array.isArray(item.options)
      ? item.options.map((opt) => ({ id: String(opt.value_id), name: String(opt.value_name) }))
      : [],
  }));

  const nodes: Record<string, DouyinCapabilityState> = {};
  for (const key of [
    'title',
    'pic',
    'description',
    'main_image_three_to_four',
    'white_background_pic',
    'spec_detail',
    'sku_detail',
    'freight_id',
    'after_sale',
    'privilege_service',
    'category_properties',
    'category_properties_measure_form',
  ]) nodes[key] = state(field(model, key));

  const installation = input.installationTemplatesKnown
    ? 'supported'
    : field(model, 'privilege_service')
      ? 'unknown'
      : 'unsupported';
  if (installation === 'unknown') diagnostics.push('权益节点存在，但尚未查询当前店铺的到店安装模板');

  return {
    shopId: input.shopId,
    leafId: input.leafId,
    observedAt: new Date().toISOString(),
    nodes,
    attributes,
    sku: {
      supported: state(field(model, 'sku_detail') && field(model, 'spec_detail')),
      maxDimensions: input.profile.sku.maxDims,
    },
    installation,
    diagnostics,
  };
}
