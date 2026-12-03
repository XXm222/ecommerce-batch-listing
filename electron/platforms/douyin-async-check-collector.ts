/**
 * 抖店 asyncCheck 响应的离线采集契约（默认关闭）。
 *
 * ⚠ 未接线：本模块目前没有生产调用方（只有 tests/douyin-async-check-collector.test.cjs），
 * 保存放行路径不引用它。接上它必须先在真店采到一次「站点校验」的完整请求/响应，
 * 并把 tab / shop / leaf / formRevision 绑定关系验证过，否则会变成「看起来过了其实没过」。
 *
 * 这一层只做两件事：校验调用方喂进来的响应形状，以及确认它属于「同一个标签页 / 同一个店铺 /
 * 同一个叶子类目 / 同一个表单版本」。它不读取页面、不抓请求、不碰 BrowserBridge、不写任务库，
 * 更不会被保存放行路径引用——调用方必须显式采集并显式调用 toEvidence，才能拿到一份
 * 可以交给 judgeDouyinAsyncCheckEvidence 的候选证据。
 */

import type { DouyinAsyncCheckEvidence } from './douyin-async-check-evidence';

/** 采集契约：只描述观测到的响应归属与最小结果，不携带 cookie、请求头、站点原文或 URL 全文。 */
export type DouyinAsyncCheckResponseObservation = {
  tabId: number | null;
  origin: string | null;
  path: string | null;
  method: string | null;
  requestId: string | null;
  shopId: string | null;
  leafId: string | null;
  formRevision: string | null;
  observedAt: string | null;
  httpStatus: number | null;
  bodyCode: number | null;
};

/** 调用方声明的「当前表单」上下文；采集结果必须与它逐项一致。 */
export type DouyinAsyncCheckCollectorExpected = {
  tabId: number;
  shopId: string;
  leafId: string;
  formRevision: string;
  /** 当前表单版本的产生时间；更早的响应一律视为过期。 */
  formRevisionAt: string;
  /** 可选：调用方当前时间，用来拒绝落在未来的时间戳。 */
  now?: string;
};

/** 通过采集的响应已经补齐关键字段，下游不必再做非空断言。 */
export type DouyinAsyncCheckCollectedObservation = {
  tabId: number;
  origin: string;
  path: string;
  method: string;
  requestId: string;
  shopId: string;
  leafId: string;
  formRevision: string;
  observedAt: string;
  httpStatus: number;
  bodyCode: number;
};

export type DouyinAsyncCheckCollectorResult =
  // 注意：`collected` 只表示「这条响应形状收集成功」，**不代表站点校验通过**。
  // 通过/失败要交给 judgeDouyinAsyncCheckEvidence 判定，别拿这个状态去放行保存。
  | { status: 'collected'; observation: DouyinAsyncCheckCollectedObservation }
  | { status: 'unavailable'; reasonCodes: string[]; reason: string };

const REASONS: Record<string, string> = {
  invalid_expected_context: '当前表单检查上下文不完整或不可验证',
  malformed_observation: '采集到的 asyncCheck 响应结构不完整',
  invalid_route: '采集到的 asyncCheck 响应缺少站点或接口信息',
  tab_mismatch: '采集到的 asyncCheck 响应来自其他标签页',
  shop_mismatch: '采集到的 asyncCheck 响应对应其他店铺',
  leaf_mismatch: '采集到的 asyncCheck 响应对应其他类目',
  form_revision_mismatch: '采集到的 asyncCheck 响应未绑定当前表单版本',
  missing_request_id: '采集到的 asyncCheck 请求与响应未可靠配对',
  invalid_observed_at: '采集到的 asyncCheck 响应时间不可验证',
  stale_observation: '采集到的 asyncCheck 响应早于当前表单版本',
  future_observation: '采集到的 asyncCheck 响应时间晚于当前时间',
  http_not_ok: '采集到的 asyncCheck 响应不是 HTTP 200',
  invalid_body_code: '采集到的 asyncCheck 响应缺少数字业务状态码',
};

const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function dateMs(value: unknown): number | null {
  const text = clean(value);
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function unavailable(...reasonCodes: string[]): DouyinAsyncCheckCollectorResult {
  return {
    status: 'unavailable',
    reasonCodes,
    reason: REASONS[reasonCodes[0]] ?? '采集到的 asyncCheck 响应不可用',
  };
}

/**
 * 采集一条已观测到的 asyncCheck 响应。
 *
 * 通过条件：同标签页、同店铺、同叶子类目、同表单版本、有可配对的 requestId、
 * 时间可验证且不早于表单版本、HTTP 200、业务状态码为数字。
 * 任何一条不满足都返回 unavailable，调用方只能展示「未确认」，不能据此放行。
 */
export function collectDouyinAsyncCheckResponse(
  input: unknown,
  expected: DouyinAsyncCheckCollectorExpected,
): DouyinAsyncCheckCollectorResult {
  if (!expected || typeof expected !== 'object'
    || !Number.isInteger(expected.tabId) || expected.tabId < 0
    || !clean(expected.shopId) || !clean(expected.leafId) || !clean(expected.formRevision)
    || dateMs(expected.formRevisionAt) === null)
    return unavailable('invalid_expected_context');
  if (expected.now !== undefined && dateMs(expected.now) === null)
    return unavailable('invalid_expected_context');
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return unavailable('malformed_observation');

  const raw = input as Record<string, unknown>;
  if (!Number.isInteger(raw.tabId) || raw.tabId !== expected.tabId)
    return unavailable('tab_mismatch');
  if (clean(raw.shopId) !== clean(expected.shopId))
    return unavailable('shop_mismatch');
  if (clean(raw.leafId) !== clean(expected.leafId))
    return unavailable('leaf_mismatch');
  if (clean(raw.formRevision) !== clean(expected.formRevision))
    return unavailable('form_revision_mismatch');
  if (!clean(raw.requestId))
    return unavailable('missing_request_id');
  if (!clean(raw.origin) || !clean(raw.path) || !clean(raw.method))
    return unavailable('invalid_route');

  const observedAt = dateMs(raw.observedAt);
  const revisionAt = dateMs(expected.formRevisionAt);
  if (observedAt === null || revisionAt === null)
    return unavailable('invalid_observed_at');
  if (observedAt < revisionAt)
    return unavailable('stale_observation');
  const now = expected.now === undefined ? null : dateMs(expected.now);
  if (now !== null && observedAt > now)
    return unavailable('future_observation');

  if (raw.httpStatus !== 200)
    return unavailable('http_not_ok');
  if (typeof raw.bodyCode !== 'number' || !Number.isFinite(raw.bodyCode))
    return unavailable('invalid_body_code');

  return {
    status: 'collected',
    observation: {
      tabId: expected.tabId,
      origin: clean(raw.origin),
      path: clean(raw.path),
      method: clean(raw.method).toUpperCase(),
      requestId: clean(raw.requestId),
      shopId: clean(expected.shopId),
      leafId: clean(expected.leafId),
      formRevision: clean(expected.formRevision),
      observedAt: new Date(observedAt).toISOString(),
      httpStatus: 200,
      bodyCode: raw.bodyCode,
    },
  };
}

/**
 * 把采集结果转成 judgeDouyinAsyncCheckEvidence 的入参形状。
 *
 * 采集未通过时返回 null——交给判定函数只会得到 unavailable，不会被误投影成通过。
 * 这里只做字段改名（shopId → platformShopId、bodyCode → businessCode），不改判定规则。
 */
export function toEvidence(
  result: DouyinAsyncCheckCollectorResult | null | undefined,
): DouyinAsyncCheckEvidence | null {
  if (!result || typeof result !== 'object' || result.status !== 'collected') return null;
  const observation = result.observation;
  if (!observation || typeof observation !== 'object') return null;
  return {
    source: 'site-network-observation',
    origin: observation.origin,
    path: observation.path,
    method: observation.method,
    httpStatus: observation.httpStatus,
    businessCode: observation.bodyCode,
    observedAt: observation.observedAt,
    requestId: observation.requestId,
    tabId: observation.tabId,
    platformShopId: observation.shopId,
    leafId: observation.leafId,
    formRevision: observation.formRevision,
    message: null,
  };
}
