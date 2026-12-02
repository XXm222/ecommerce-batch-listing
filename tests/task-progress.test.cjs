const test = require('node:test');
const assert = require('node:assert/strict');
const {
  batchProgress,
  continuationIds,
  executionTimeline,
  stepProgress,
  taskIsHistory,
} = require('../dist-electron/src/task-progress');
const task = (id, status, extra = {}) => ({ id, shopId: 'shop', status, ...extra });

test('homepage progress excludes unrelated history and retains the requested batch order', () => {
  const all = [
    task('old-failure', 'awaiting_user'),
    task('second', 'prepared'),
    task('first', 'running'),
  ];
  const result = batchProgress(all, ['first', 'second']);
  assert.deepEqual(
    result.tasks.map((t) => t.id),
    ['first', 'second'],
  );
  assert.equal(result.current.id, 'first');
  assert.equal(result.completed, 0);
});

test('second product automatically becomes current after first draft succeeds', () => {
  const result = batchProgress(
    [task('first', 'succeeded'), task('second', 'running')],
    ['first', 'second'],
  );
  assert.equal(result.current.id, 'second');
  assert.equal(result.completed, 1);
  assert.equal(result.finished, false);
});

test('a stopped batch shows its failed product and continues only that product and its pending successors', () => {
  const all = [
    task('first', 'succeeded'),
    task('second', 'awaiting_user'),
    task('third', 'prepared'),
    task('other', 'prepared', { shopId: 'other' }),
  ];
  const result = batchProgress(
    all,
    all.map((t) => t.id),
  );
  assert.equal(result.current.id, 'second');
  assert.deepEqual(continuationIds(result.tasks, result.current), ['second', 'third']);
  assert.deepEqual(continuationIds(result.tasks, all[0]), []);
});

test('only confirmed draft success counts as saved; interrupted or uncertain saves remain pending', () => {
  for (const status of ['uncertain', 'failed', 'awaiting_user', 'prepared']) {
    const result = batchProgress([task('a', 'succeeded'), task('b', status)], ['a', 'b']);
    assert.equal(result.completed, 1);
    assert.equal(result.finished, false);
  }
});

test('latest step attempt and automatic diagnosis are shown without promoting an older completed step', () => {
  const t = task('a', 'awaiting_user', {
    agentDiagnosis: { status: 'running' },
    timings: [
      { step: 'skus', attempt: 1, status: 'done' },
      { step: 'skus', attempt: 2, status: 'failed' },
    ],
  });
  assert.equal(stepProgress(t, 'skus').status, 'failed');
  assert.equal(batchProgress([t], ['a']).active.id, 'a');
});

test('cleared and deleted records cannot become resumable homepage tasks', () => {
  const t = task('cleared', 'awaiting_user', { clearedAt: '2026-10-05T00:00:00Z' });
  assert.deepEqual(batchProgress([t], ['cleared', 'deleted', 'cleared']).tasks, []);
  assert.deepEqual(continuationIds([t], t), []);
});

test('history excludes queued, executing and automatically recovering tasks but retains stopped outcomes', () => {
  assert.equal(taskIsHistory(task('queued', 'prepared')), false);
  assert.equal(taskIsHistory(task('active', 'running')), false);
  assert.equal(
    taskIsHistory(task('recovering', 'awaiting_user', { agentDiagnosis: { status: 'running' } })),
    false,
  );
  for (const status of ['succeeded', 'failed', 'awaiting_user', 'uncertain'])
    assert.equal(taskIsHistory(task('ended', status)), true);
});

test('timeline replays only the stages that actually ran, in order', () => {
  const t = task('one', 'succeeded', {
    timings: [
      { name: 'resources', status: 'done', startedAt: '2026-12-01T10:00:00.000Z', durationMs: 900 },
      { name: 'form', status: 'done', startedAt: '2026-12-01T10:00:01.000Z', durationMs: 700 },
      { name: 'save', status: 'done', startedAt: '2026-12-01T10:00:02.000Z', durationMs: 28000 },
    ],
  });
  const items = executionTimeline(t);
  assert.deepEqual(items.map((i) => i.key), ['resources', 'form', 'save']);
  assert.deepEqual(items.map((i) => i.label), [
    '读取类目与店铺能力',
    '拉取商品填写规则',
    '保存后台草稿',
  ]);
  assert.equal(items[2].durationMs, 28000);
});

test('timeline keeps one row per stage and reflects the latest attempt', () => {
  const t = task('two', 'failed', {
    timings: [
      { name: 'save', step: 'save', status: 'failed', attempt: 1, startedAt: '2026-12-01T10:00:00.000Z' },
      { name: 'save', step: 'save', status: 'done', attempt: 2, startedAt: '2026-12-01T10:00:30.000Z', durationMs: 1200 },
    ],
  });
  const items = executionTimeline(t);
  assert.equal(items.length, 1);
  assert.equal(items[0].state, 'done');
  assert.equal(items[0].attempt, 2);
});

test('timeline is empty before the first stage starts', () => {
  assert.deepEqual(executionTimeline(task('three', 'prepared')), []);
});
