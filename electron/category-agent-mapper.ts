import type { CategoryPropertySpec, Product } from '../src/types';

export type CategoryAttributeMappingResult = {
  mappings: Record<string, string>;
  unresolved: { name: string; reason: string }[];
  usedAi: boolean;
};

export type AttributeMapperModelClient = {
  complete: (
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
  ) => Promise<{ message: { content?: string | null } }>;
};

/** 收集商品当前已填写的所有属性键值对（含主字段：品牌/材质/适用人群/是否可折叠）。 */
export function collectProductAttributeMap(
  product: Pick<Product, 'brand' | 'material' | 'audience' | 'foldable' | 'attributes'>,
): Map<string, string> {
  const map = new Map<string, string>();
  const add = (k: string, v?: string) => {
    const ck = String(k || '').trim();
    const cv = String(v || '').trim();
    if (ck && cv && !map.has(ck)) map.set(ck, cv);
  };
  if (product.brand && product.brand !== '无品牌') add('品牌', product.brand);
  if (product.material) add('材质', product.material);
  if (product.audience) add('适用人群', product.audience);
  if (product.foldable) add('是否可折叠', product.foldable);
  for (const attr of product.attributes || []) {
    add(attr.name, attr.value);
  }
  return map;
}

/**
 * 确定性校验：找出商品缺失的必填类目属性，或填写值不在合法枚举选项内的属性。
 * 纯规则校验，零模型调用。
 */
export function findMissingOrInvalidAttributes(
  product: Pick<Product, 'brand' | 'material' | 'audience' | 'foldable' | 'attributes'>,
  specs: CategoryPropertySpec[],
): CategoryPropertySpec[] {
  const filled = collectProductAttributeMap(product);
  const missing: CategoryPropertySpec[] = [];
  for (const spec of specs) {
    if (!spec.required) continue;
    const current = filled.get(spec.name);
    if (!current) {
      missing.push(spec);
      continue;
    }
    if (spec.controlType !== 'text' && spec.options.length > 0) {
      if (spec.controlType === 'multi') {
        const tokens = current
          .split(/[,，、;；/|]+/)
          .map((t) => t.trim())
          .filter(Boolean);
        const allValid = tokens.length > 0 && tokens.every((t) => spec.options.includes(t));
        if (!allValid) missing.push(spec);
      } else if (!spec.options.includes(current)) {
        missing.push(spec);
      }
    }
  }
  return missing;
}

/** 从本地类目适配档案缓存中补齐缺失的必填属性（0 Token 复用）。 */
export function applyCachedCategoryDefaults(
  product: Product,
  specs: CategoryPropertySpec[],
  defaultValues: Record<string, string>,
): { product: Product; applied: Record<string, string> } {
  const missing = findMissingOrInvalidAttributes(product, specs);
  if (!missing.length || !defaultValues) return { product, applied: {} };

  const applied: Record<string, string> = {};
  for (const spec of missing) {
    const cached = String(defaultValues[spec.name] || '').trim();
    if (!cached) continue;
    if (validateValueAgainstSpec(cached, spec)) {
      applied[spec.name] = cached;
    }
  }
  if (!Object.keys(applied).length) return { product, applied: {} };
  return { product: mergeMappedAttributes(product, applied, specs), applied };
}

/** 强校验：确认某个候选值严格符合该类目属性的合法枚举/格式约束，杜绝大模型幻觉值。 */
export function validateValueAgainstSpec(value: string, spec: CategoryPropertySpec): boolean {
  const clean = String(value || '').trim();
  if (!clean) return false;
  if (spec.controlType === 'text' || spec.options.length === 0) {
    return clean.length <= 120;
  }
  if (spec.controlType === 'multi') {
    const tokens = clean
      .split(/[,，、;；/|]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!tokens.length) return false;
    if (spec.maxChoose && tokens.length > spec.maxChoose) return false;
    return tokens.every((t) => spec.options.includes(t));
  }
  return spec.options.includes(clean);
}

/** 将通过校验的属性映射合并进商品副本（不修改原对象）。 */
export function mergeMappedAttributes(
  product: Product,
  mappings: Record<string, string>,
  specs: CategoryPropertySpec[],
): Product {
  const entries = Object.entries(mappings).filter(([, v]) => Boolean(String(v || '').trim()));
  if (!entries.length) return product;
  const specByName = new Map(specs.map((s) => [s.name, s]));
  const next = structuredClone(product);
  const existing = [...(next.attributes || [])];
  for (const [name, value] of entries) {
    const cleanVal = String(value).trim();
    const spec = specByName.get(name);
    const idx = existing.findIndex((a) => a.name.trim() === name);
    if (idx >= 0) {
      existing[idx] = {
        ...existing[idx],
        value: cleanVal,
        required: Boolean(spec?.required ?? existing[idx].required),
      };
    } else {
      existing.push({ name, value: cleanVal, required: Boolean(spec?.required) });
    }
  }
  next.attributes = existing;
  return next;
}

/**
 * 调用大模型在类目合法选项白名单内语义补齐缺失的必填属性。
 * 强制做二次白名单校验：任何不在 spec.options 内的幻觉值都会被丢弃并归入 unresolved。
 */
export async function mapCategoryAttributesWithAgent(input: {
  product: Pick<
    Product,
    'title' | 'category' | 'brand' | 'material' | 'audience' | 'foldable' | 'skus' | 'attributes'
  >;
  categoryPath: string;
  missingSpecs: CategoryPropertySpec[];
  modelClient: AttributeMapperModelClient;
}): Promise<CategoryAttributeMappingResult> {
  if (!input.missingSpecs.length) {
    return { mappings: {}, unresolved: [], usedAi: false };
  }

  const productSummary = {
    title: String(input.product.title || '').slice(0, 120),
    category: input.categoryPath || input.product.category || '',
    brand: input.product.brand || '',
    material: input.product.material || '',
    audience: input.product.audience || '',
    skus: (input.product.skus || []).slice(0, 8).map((s) => s.spec),
    existingAttributes: (input.product.attributes || []).slice(0, 20),
  };

  const schemaBrief = input.missingSpecs.slice(0, 20).map((s) => ({
    name: s.name,
    controlType: s.controlType,
    ...(s.unit ? { unit: s.unit } : {}),
    ...(s.maxChoose ? { maxChoose: s.maxChoose } : {}),
    ...(s.options.length ? { allowedOptions: s.options.slice(0, 50) } : {}),
  }));

  const systemPrompt = `你是严谨的电商商品类目属性映射助手。请根据商品信息，为缺失的必填类目属性选择最准确的合规值。
严格规则：
1. 如果某属性提供了 allowedOptions，返回值必须【一字不差】取自 allowedOptions（多选可用中文逗号「、」分隔，不超过 maxChoose 个）；绝不能自造不在列表中的选项。
2. 实在无法从商品信息合理推断的属性，不要胡编，放到 unresolved 数组里并说明原因。
3. 严禁输出 Markdown 解释，只输出一个合法 JSON 对象：
{
  "mappings": { "属性名": "合规值" },
  "unresolved": [{ "name": "属性名", "reason": "无法推断的原因" }]
}`;

  const reply = await input.modelClient.complete([
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: JSON.stringify({ product: productSummary, missingRequiredProperties: schemaBrief }),
    },
  ]);

  const raw = String(reply?.message?.content || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return {
      mappings: {},
      unresolved: input.missingSpecs.map((s) => ({ name: s.name, reason: '模型返回格式异常' })),
      usedAi: true,
    };
  }

  let parsed: { mappings?: Record<string, unknown>; unresolved?: unknown[] };
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1)) as {
      mappings?: Record<string, unknown>;
      unresolved?: unknown[];
    };
  } catch {
    return {
      mappings: {},
      unresolved: input.missingSpecs.map((s) => ({ name: s.name, reason: '模型 JSON 解析失败' })),
      usedAi: true,
    };
  }

  const mappings: Record<string, string> = {};
  const unresolved: { name: string; reason: string }[] = [];
  const rawMappings = parsed.mappings && typeof parsed.mappings === 'object' ? parsed.mappings : {};
  const rawUnresolved = new Map<string, string>();
  if (Array.isArray(parsed.unresolved)) {
    for (const item of parsed.unresolved) {
      if (item && typeof item === 'object' && 'name' in item) {
        const rec = item as { name?: unknown; reason?: unknown };
        const n = String(rec.name || '').trim();
        if (n) rawUnresolved.set(n, String(rec.reason || '信息不足').trim());
      }
    }
  }

  for (const spec of input.missingSpecs) {
    const proposed = rawMappings[spec.name];
    const cleanVal = proposed == null ? '' : String(proposed).trim();
    if (cleanVal && validateValueAgainstSpec(cleanVal, spec)) {
      mappings[spec.name] = cleanVal;
    } else if (cleanVal) {
      unresolved.push({
        name: spec.name,
        reason: `模型推荐值「${cleanVal}」不在后台合法选项内，已安全拦截`,
      });
    } else {
      unresolved.push({
        name: spec.name,
        reason: rawUnresolved.get(spec.name) || '商品资料未包含该必填属性信息',
      });
    }
  }

  return { mappings, unresolved, usedAi: true };
}
