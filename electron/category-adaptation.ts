import { randomUUID } from 'node:crypto';
import type { Store } from './store';
import type { CategoryAdaptationProfile, CategoryPropertySpec, PlatformId } from '../src/types';

export const CATEGORY_ADAPTATION_SETTING_ID = 'category_adaptation_profiles';
const MAX_PROFILES = 200;

function normalizeKey(platform: PlatformId, shopId: string, categoryPath: string): string {
  const cleanCat = String(categoryPath || '')
    .replace(/\s*[>/｜|→]\s*/g, ' > ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return `${platform}::${String(shopId || '').trim()}::${cleanCat}`;
}

export function sanitizePropertySpecs(specs: CategoryPropertySpec[]): CategoryPropertySpec[] {
  const seen = new Set<string>();
  const out: CategoryPropertySpec[] = [];
  for (const item of specs || []) {
    const name = String(item?.name || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const controlType: CategoryPropertySpec['controlType'] =
      item.controlType === 'multi' ? 'multi' : item.controlType === 'single' ? 'single' : 'text';
    const options = Array.isArray(item.options)
      ? Array.from(
          new Set(
            item.options
              .map((o) =>
                String(o || '')
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 80),
              )
              .filter(Boolean),
          ),
        ).slice(0, 80)
      : [];
    out.push({
      name,
      required: Boolean(item.required),
      controlType,
      options,
      ...(item.unit ? { unit: String(item.unit).trim().slice(0, 20) } : {}),
      ...(typeof item.maxChoose === 'number' &&
      Number.isFinite(item.maxChoose) &&
      item.maxChoose > 0
        ? { maxChoose: Math.min(20, Math.round(item.maxChoose)) }
        : {}),
    });
  }
  return out.slice(0, 60);
}

export class CategoryAdaptationStore {
  constructor(private store: Store) {}

  private readAll(): CategoryAdaptationProfile[] {
    const row = this.store.setting<{ profiles?: CategoryAdaptationProfile[] }>(
      CATEGORY_ADAPTATION_SETTING_ID,
    );
    if (!row?.value?.profiles || !Array.isArray(row.value.profiles)) return [];
    return row.value.profiles.filter((p): p is CategoryAdaptationProfile =>
      Boolean(p && typeof p === 'object' && p.id && p.platform && p.categoryPath),
    );
  }

  private writeAll(profiles: CategoryAdaptationProfile[]): void {
    this.store.saveSetting(
      CATEGORY_ADAPTATION_SETTING_ID,
      { profiles: profiles.slice(0, MAX_PROFILES) },
      '',
    );
  }

  list(filter?: { platform?: PlatformId; shopId?: string }): CategoryAdaptationProfile[] {
    return this.readAll()
      .filter((p) => {
        if (filter?.platform && p.platform !== filter.platform) return false;
        if (filter?.shopId && p.shopId !== filter.shopId) return false;
        return true;
      })
      .sort((a, b) => String(b.verifiedAt || '').localeCompare(String(a.verifiedAt || '')));
  }

  find(
    platform: PlatformId,
    shopId: string,
    categoryPath: string,
  ): CategoryAdaptationProfile | undefined {
    const all = this.readAll();
    const exactKey = normalizeKey(platform, shopId, categoryPath);
    const exact = all.find((p) => normalizeKey(p.platform, p.shopId, p.categoryPath) === exactKey);
    if (exact) return exact;
    // 若同平台其他店铺已适配同一类目，可作为类目规则回退参考（不复用店铺私有运费模板）
    const catOnly = String(categoryPath || '')
      .replace(/\s*[>/｜|→]\s*/g, ' > ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    return all.find(
      (p) =>
        p.platform === platform &&
        String(p.categoryPath || '')
          .replace(/\s*[>/｜|→]\s*/g, ' > ')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase() === catOnly,
    );
  }

  upsert(
    input: Omit<CategoryAdaptationProfile, 'id' | 'verifiedAt'> & {
      id?: string;
      verifiedAt?: string;
    },
  ): CategoryAdaptationProfile {
    const all = this.readAll();
    const key = normalizeKey(input.platform, input.shopId, input.categoryPath);
    const existingIdx = all.findIndex(
      (p) =>
        (input.id && p.id === input.id) ||
        normalizeKey(p.platform, p.shopId, p.categoryPath) === key,
    );
    const now = input.verifiedAt || new Date().toISOString();
    const cleanDefaults: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.defaultValues || {})) {
      const ck = String(k || '').trim();
      const cv = String(v || '').trim();
      if (ck && cv) cleanDefaults[ck] = cv.slice(0, 120);
    }
    const profile: CategoryAdaptationProfile = {
      id: existingIdx >= 0 ? all[existingIdx].id : input.id || `cat_${randomUUID().slice(0, 8)}`,
      platform: input.platform,
      shopId: String(input.shopId || '').trim(),
      shopName: String(input.shopName || '')
        .trim()
        .slice(0, 80),
      categoryPath: String(input.categoryPath || '')
        .trim()
        .slice(0, 200),
      ...(typeof input.catId === 'number' && Number.isFinite(input.catId)
        ? { catId: input.catId }
        : {}),
      freightTemplates: Array.from(
        new Set((input.freightTemplates || []).map((s) => String(s || '').trim()).filter(Boolean)),
      ).slice(0, 30),
      shippingDefault: String(input.shippingDefault || '48小时内发货')
        .trim()
        .slice(0, 40),
      properties: sanitizePropertySpecs(input.properties || []),
      defaultValues:
        existingIdx >= 0
          ? { ...(all[existingIdx].defaultValues || {}), ...cleanDefaults }
          : cleanDefaults,
      verifiedAt: now,
      source: input.source || 'probe',
    };

    const next = [...all];
    if (existingIdx >= 0) next[existingIdx] = profile;
    else next.unshift(profile);
    this.writeAll(next);
    return profile;
  }

  remove(id: string): CategoryAdaptationProfile[] {
    const next = this.readAll().filter((p) => p.id !== id);
    this.writeAll(next);
    return next;
  }
}
