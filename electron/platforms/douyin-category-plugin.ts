import type { Product, Sku } from '../../src/types';
import type { DouyinProfile } from './douyin-profile';
import { deriveTireAttributes, sizeBucketFromSpec } from './douyin-parse';

/**
 * 品类插件只包含可复用、可测试的行业规则。
 * 它不能直接宣称平台能力；最终属性、服务模板和选项仍须由实时 schema 校验。
 */
export type DouyinCategoryPluginId = 'generic' | 'tire';

export type DouyinCategoryPluginInput = {
  product: Pick<Product, 'title' | 'skus'>;
  profile: DouyinProfile;
};

export type DouyinCategoryPlugin = {
  id: DouyinCategoryPluginId;
  /** 只推导文本中可以确定的商品级属性，调用方让人工值覆盖它。 */
  deriveAttributes(input: DouyinCategoryPluginInput): Record<string, string>;
  /** 可选：为当前 SKU 推导服务模板属性，如轮胎到店安装尺寸档。 */
  deriveServiceProps?(sku: Pick<Sku, 'spec' | 'options'>): Record<string, string>;
};

const genericPlugin: DouyinCategoryPlugin = {
  id: 'generic',
  deriveAttributes: () => ({}),
};

const tirePlugin: DouyinCategoryPlugin = {
  id: 'tire',
  deriveAttributes: ({ product, profile }) => deriveTireAttributes(product, profile),
  deriveServiceProps: (sku): Record<string, string> => {
    const source = String(sku.options?.[0]?.value || sku.spec || '');
    const bucket = sizeBucketFromSpec(source);
    return bucket ? { rimSizeBucket: bucket } : {};
  },
};

const plugins: Record<DouyinCategoryPluginId, DouyinCategoryPlugin> = {
  generic: genericPlugin,
  tire: tirePlugin,
};

/** 仅接受静态内置插件，绝不从 profile 加载任意 JS。 */
export function getDouyinCategoryPlugin(id: unknown): DouyinCategoryPlugin {
  return id === 'tire' ? tirePlugin : genericPlugin;
}

export function listDouyinCategoryPlugins(): DouyinCategoryPluginId[] {
  return Object.keys(plugins) as DouyinCategoryPluginId[];
}
