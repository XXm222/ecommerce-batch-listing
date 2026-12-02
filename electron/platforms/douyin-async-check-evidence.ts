import type { BackendCheck } from '../../src/types';

export type DouyinAsyncCheckEvidence = {
  source: 'site-network-observation';
  origin: string;
  path: string;
  method: string;
  httpStatus: number | null;
  businessCode: number | null;
  observedAt: string;
  requestId: string | null;
  tabId: number | null;
  platformShopId: string | null;
  leafId: string | null;
  formRevision: string | null;
  formChangedAt?: string | null;
  message?: string | null;
};

export type DouyinAsyncCheckExpected = {
  origin: string;
  path: string;
  method: string;
  tabId: number;
  platformShopId: string;
  leafId: string;
  formRevision: string;
  formRevisionAt: string;
};

export type DouyinAsyncCheckVerdict =
  | { status: 'passed'; evidence: DouyinAsyncCheckEvidence; checkedAt: string }
  | { status: 'failed'; evidence: DouyinAsyncCheckEvidence; checkedAt: string }
  | { status: 'unavailable'; reason: string };

function dateMs(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function samePath(actual: string, expected: string): boolean {
  return actual.split('?')[0] === expected.split('?')[0];
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * 只判定调用方已经可靠采集的 asyncCheck 请求/响应证据。
 * 该函数不接触 BrowserBridge、页面、网络、任务数据库或保存流程。
 */
export function judgeDouyinAsyncCheckEvidence(
  evidence: DouyinAsyncCheckEvidence | null | undefined,
  expected: DouyinAsyncCheckExpected,
): DouyinAsyncCheckVerdict {
  if (!expected || typeof expected !== 'object'
    || !nonEmpty(expected.origin) || !nonEmpty(expected.path) || !nonEmpty(expected.method)
    || !Number.isInteger(expected.tabId) || expected.tabId < 0
    || !nonEmpty(expected.platformShopId) || !nonEmpty(expected.leafId)
    || !nonEmpty(expected.formRevision) || dateMs(expected.formRevisionAt) === null)
    return { status: 'unavailable', reason: '当前表单检查上下文不完整或不可验证' };
  if (!evidence || typeof evidence !== 'object') return { status: 'unavailable', reason: '没有当前表单的站点检查响应证据' };
  if (evidence.source !== 'site-network-observation') return { status: 'unavailable', reason: '检查证据来源不可信' };
  if (!nonEmpty(evidence.origin) || evidence.origin !== expected.origin) return { status: 'unavailable', reason: '检查响应来自其他站点' };
  if (!nonEmpty(evidence.path) || !samePath(evidence.path, expected.path)) return { status: 'unavailable', reason: '检查响应不是预期接口' };
  if (!nonEmpty(evidence.method) || evidence.method.toUpperCase() !== expected.method.toUpperCase()) return { status: 'unavailable', reason: '检查响应方法不匹配' };
  if (!nonEmpty(evidence.requestId)) return { status: 'unavailable', reason: '检查请求与响应未可靠配对' };
  if (!Number.isInteger(evidence.tabId) || evidence.tabId !== expected.tabId) return { status: 'unavailable', reason: '检查响应来自其他标签页' };
  if (!nonEmpty(evidence.platformShopId) || evidence.platformShopId !== expected.platformShopId) return { status: 'unavailable', reason: '检查响应对应其他店铺' };
  if (!nonEmpty(evidence.leafId) || evidence.leafId !== expected.leafId) return { status: 'unavailable', reason: '检查响应对应其他类目' };
  if (!nonEmpty(evidence.formRevision) || evidence.formRevision !== expected.formRevision) return { status: 'unavailable', reason: '检查响应未绑定当前表单版本' };

  const observedAt = dateMs(evidence.observedAt);
  const revisionAt = dateMs(expected.formRevisionAt);
  if (observedAt === null || revisionAt === null) return { status: 'unavailable', reason: '检查时间不可验证' };
  if (observedAt < revisionAt) return { status: 'unavailable', reason: '检查响应早于当前表单版本' };
  if (evidence.formChangedAt) {
    const changedAt = dateMs(evidence.formChangedAt);
    if (changedAt === null || changedAt > observedAt) return { status: 'unavailable', reason: '表单已在检查后变化' };
  }
  if (evidence.httpStatus !== 200) return { status: 'unavailable', reason: '检查接口未返回 HTTP 200' };
  if (typeof evidence.businessCode !== 'number' || !Number.isFinite(evidence.businessCode)) return { status: 'unavailable', reason: '检查响应缺少数字业务状态码' };

  const checkedAt = evidence.observedAt;
  return evidence.businessCode === 0
    ? { status: 'passed', evidence, checkedAt }
    : { status: 'failed', evidence, checkedAt };
}

/**
 * 把已经判定过的证据投影为任务展示契约。
 * 不读取、不写入 Task；不带出 URL、请求编号、店铺、类目、表单版本或站点原文。
 */
export function asyncCheckVerdictToBackendCheck(
  verdict: unknown,
): BackendCheck {
  const fixed = {
    key: 'douyin_async_check',
    label: '抖店站点填写检查',
    stage: 'pre_save' as const,
  };
  if (!verdict || typeof verdict !== 'object') {
    return { ...fixed, status: 'not_checked', message: '站点 asyncCheck 证据不可用，未确认检查结果' };
  }
  const state = (verdict as { status?: unknown }).status;
  const checkedAt = (verdict as { checkedAt?: unknown }).checkedAt;
  const verifiedTime = typeof checkedAt === 'string' && dateMs(checkedAt) !== null;
  if (state === 'passed' && verifiedTime) {
    return { ...fixed, status: 'passed', checkedAt, message: '已收到匹配当前表单的站点 asyncCheck 成功证据；不代表草稿已保存或发布审核通过' };
  }
  if (state === 'failed' && verifiedTime) {
    return { ...fixed, status: 'failed', checkedAt, message: '已收到匹配当前表单的站点 asyncCheck 失败证据' };
  }
  return { ...fixed, status: 'not_checked', message: '站点 asyncCheck 证据不可用，未确认检查结果' };
}
