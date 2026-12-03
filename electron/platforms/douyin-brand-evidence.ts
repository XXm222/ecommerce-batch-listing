/**
 * 品牌候选采集的离线证据校验。
 *
 * ⚠ 未接线：本模块目前没有生产调用方（只有 tests/douyin-brand-evidence.test.cjs）。
 * 真正生效的品牌门在 douyin-api-draft.ts 的 resolveBrand（候选为空/多候选一律停手），
 * 以及 profile 的 attributes.brandValueId 显式兜底。此处保持「永不写 profile」的保守语义，
 * 接进主流程前必须先在真实 3C 店铺拿到可验证的品牌业务 ID。
 *
 * 这层不读取页面、不请求平台、不写入 profile，更不会把 DOM 属性或名称猜成业务 ID。
 * 即使结构完整，当前 profile 契约也没有品牌 ID 映射字段，因此永远不会允许写入 profile。
 */

export type DouyinBrandEvidence = {
  version: 1;
  internalShopId: string;
  platformShopId: string;
  leafId: string;
  observedAt: string;
  targetLabel: string;
  visibleLabels: string[];
  candidate: { label: string; businessId: string | null };
  source: { kind: 'visible_probe' | 'platform_response_observation'; field: string | null };
};

export type DouyinBrandEvidenceExpected = {
  internalShopId: string;
  boundPlatformShopId: string;
  leafId: string;
  targetLabel: string;
  now: string;
  maxAgeMs: number;
};

export type DouyinBrandEvidenceVerdict = {
  evidenceStatus: 'invalid' | 'incomplete' | 'structurally_valid';
  canWriteProfile: false;
  reasonCodes: string[];
  evidence?: DouyinBrandEvidence;
};

const MAX_TEXT = 240;
const FORBIDDEN_KEYS = /token|cookie|authorization|header|har|request|response|url|body/i;
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const plainKeys = (value: Record<string, unknown>, expected: string[]) =>
  Object.keys(value).every((key) => expected.includes(key));
const text = (value: unknown) => typeof value === 'string' && clean(value).length > 0 && clean(value).length <= MAX_TEXT;

/**
 * 只验证记录结构与调用方给出的上下文是否一致。
 * 纯函数无法证明所谓平台响应真实，也不能授权 profile 写入，所以 canWriteProfile 恒为 false。
 */
export function judgeDouyinBrandEvidence(
  input: unknown,
  expected: DouyinBrandEvidenceExpected,
): DouyinBrandEvidenceVerdict {
  const invalid = (...reasonCodes: string[]): DouyinBrandEvidenceVerdict => ({
    evidenceStatus: 'invalid', canWriteProfile: false, reasonCodes,
  });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('malformed_input');
  const raw = input as Record<string, unknown>;
  if (!plainKeys(raw, ['version', 'internalShopId', 'platformShopId', 'leafId', 'observedAt', 'targetLabel', 'visibleLabels', 'candidate', 'source']))
    return invalid('unknown_or_sensitive_field');
  if (Object.keys(raw).some((key) => FORBIDDEN_KEYS.test(key))) return invalid('forbidden_sensitive_field');
  if (raw.version !== 1 || !text(raw.internalShopId) || !text(raw.platformShopId) || !text(raw.leafId) || !text(raw.targetLabel))
    return invalid('invalid_identity_fields');
  if (!Array.isArray(raw.visibleLabels) || !raw.visibleLabels.length || raw.visibleLabels.some((label) => !text(label)))
    return invalid('invalid_visible_labels');
  if (!raw.candidate || typeof raw.candidate !== 'object' || Array.isArray(raw.candidate)) return invalid('invalid_candidate');
  if (!raw.source || typeof raw.source !== 'object' || Array.isArray(raw.source)) return invalid('invalid_source');
  const candidate = raw.candidate as Record<string, unknown>;
  const source = raw.source as Record<string, unknown>;
  if (!plainKeys(candidate, ['label', 'businessId']) || !plainKeys(source, ['kind', 'field']))
    return invalid('unknown_candidate_or_source_field');
  if (!text(candidate.label) || !(typeof candidate.businessId === 'string' || candidate.businessId === null))
    return invalid('invalid_candidate_fields');
  if (!(source.kind === 'visible_probe' || source.kind === 'platform_response_observation') || !(typeof source.field === 'string' || source.field === null))
    return invalid('invalid_source_fields');

  if (clean(raw.internalShopId) !== clean(expected.internalShopId)) return invalid('internal_shop_mismatch');
  if (clean(raw.platformShopId) !== clean(expected.boundPlatformShopId)) return invalid('platform_shop_mismatch');
  if (clean(raw.leafId) !== clean(expected.leafId)) return invalid('leaf_mismatch');
  if (clean(raw.targetLabel) !== clean(expected.targetLabel)) return invalid('target_label_mismatch');
  const observedAt = Date.parse(String(raw.observedAt));
  const now = Date.parse(expected.now);
  if (!Number.isFinite(observedAt) || !Number.isFinite(now) || observedAt > now || now - observedAt > expected.maxAgeMs)
    return invalid('invalid_or_expired_time');

  const visibleLabels = raw.visibleLabels.map((label) => clean(label));
  const label = clean(candidate.label);
  if (visibleLabels.filter((item) => item === label).length !== 1) return invalid('candidate_not_uniquely_visible');
  const normalized: DouyinBrandEvidence = {
    version: 1,
    internalShopId: clean(raw.internalShopId),
    platformShopId: clean(raw.platformShopId),
    leafId: clean(raw.leafId),
    observedAt: new Date(observedAt).toISOString(),
    targetLabel: clean(raw.targetLabel),
    visibleLabels,
    candidate: { label, businessId: candidate.businessId === null ? null : clean(candidate.businessId) || null },
    source: { kind: source.kind, field: source.field === null ? null : clean(source.field) || null },
  };
  if (normalized.source.kind === 'visible_probe' || !normalized.candidate.businessId || !normalized.source.field)
    return { evidenceStatus: 'incomplete', canWriteProfile: false, reasonCodes: ['unverified_or_missing_business_id'], evidence: normalized };
  return {
    evidenceStatus: 'structurally_valid',
    canWriteProfile: false,
    reasonCodes: ['unsupported_profile_target'],
    evidence: normalized,
  };
}
