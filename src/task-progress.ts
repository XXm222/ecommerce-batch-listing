import type { Task, TaskStep } from './types';

export const executionSteps: { step: TaskStep; label: string }[] = [
  { step: 'connect', label: '连接浏览器' },
  { step: 'login', label: '登录并核对店铺' },
  { step: 'resources', label: '检查商品图片' },
  { step: 'form', label: '打开商品填写页' },
  { step: 'basic', label: '填写基本资料' },
  { step: 'skus', label: '填写规格、价格和库存' },
  { step: 'services', label: '设置发货和售后' },
  { step: 'images', label: '上传商品图片' },
  { step: 'pre_save', label: '核对填写结果' },
  { step: 'save', label: '保存后台草稿' },
  { step: 'saved_fields', label: '核对已保存资料' },
  { step: 'draft_list', label: '确认草稿箱结果' },
];

export const taskIsActive = (task: Task) =>
  task.status === 'running' || task.agentDiagnosis?.status === 'running';
export const taskIsHistory = (task: Task) => task.status !== 'prepared' && !taskIsActive(task);
export const taskStatusLabel = (task: Task) =>
  task.agentDiagnosis?.status === 'running'
    ? '正在处理页面异常'
    : (
        {
          prepared: '等待执行',
          running: '正在执行',
          awaiting_user: '需要处理',
          succeeded: '草稿已保存',
          failed: '执行失败',
          uncertain: '保存结果待核对',
        } as const
      )[task.status];

export function batchProgress(all: Task[], ids: string[]) {
  const byId = new Map(all.map((task) => [task.id, task]));
  const tasks = [...new Set(ids)].flatMap((id) => {
    const task = byId.get(id);
    return task && !task.clearedAt ? [task] : [];
  });
  const active = tasks.find(taskIsActive);
  const blocked = tasks.find((task) => !['succeeded', 'prepared', 'running'].includes(task.status));
  const current =
    active || blocked || tasks.find((task) => task.status === 'prepared') || tasks.at(-1);
  const completed = tasks.filter((task) => task.status === 'succeeded').length;
  return {
    tasks,
    current,
    active,
    completed,
    finished: tasks.length > 0 && completed === tasks.length,
  };
}

export function continuationIds(tasks: Task[], current: Task): string[] {
  const index = tasks.findIndex((task) => task.id === current.id);
  if (index < 0 || current.status === 'succeeded' || taskIsActive(current) || current.clearedAt)
    return [];
  return [
    current,
    ...tasks
      .slice(index + 1)
      .filter(
        (task) => task.status === 'prepared' && task.shopId === current.shopId && !task.clearedAt,
      ),
  ].map((task) => task.id);
}

export function stepProgress(task: Task, step: TaskStep) {
  // 老记录的 timing 只有 name、没有 step（适配器省略了第三个参数），按名字兜底，历史任务也能显示。
  const timing = task.timings
    ?.filter((item) => item.step === step || (!item.step && item.name === step))
    .at(-1);
  return timing || null;
}

/** 阶段名 → 人话。没登记的名字直接用原文，绝不编造没执行过的步骤。 */
const STEP_LABEL: Record<string, string> = {
  connect: '连接浏览器',
  login: '登录并核对店铺',
  resources: '读取类目与店铺能力',
  form: '拉取商品填写规则',
  basic: '组装商品资料',
  skus: '组装规格、价格与库存',
  services: '解析服务与到店安装',
  images: '上传商品图片',
  pre_save: '保存前校验',
  save: '保存后台草稿',
  saved_fields: '核对已保存资料',
  draft_list: '确认草稿箱结果',
};

export type TimelineState = 'running' | 'done' | 'failed' | 'interrupted';
export type TimelineItem = {
  /** 阶段名（接口模式是 resources/form/… ，页面模式同 TaskStep）。 */
  key: string;
  label: string;
  state: TimelineState;
  attempt: number;
  startedAt: string;
  durationMs?: number;
};

/**
 * 按真实执行顺序回放：只列确实跑过的阶段，重试的话同一阶段用最后一次的结果覆盖。
 * 这样进度就不会跳着亮——没跑过的步骤根本不会出现。
 */
export function executionTimeline(task: Task): TimelineItem[] {
  const order: string[] = [];
  const byKey = new Map<string, TimelineItem>();
  for (const timing of task.timings || []) {
    const key = String(timing.step || timing.name || '').trim();
    if (!key) continue;
    if (!byKey.has(key)) order.push(key);
    byKey.set(key, {
      key,
      label: STEP_LABEL[key] || key,
      state: timing.status,
      attempt: timing.attempt || 1,
      startedAt: timing.startedAt,
      durationMs: timing.durationMs,
    });
  }
  return order.map((key) => byKey.get(key)!);
}
