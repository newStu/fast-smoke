'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { classifyZeroMatches, describeFound, describePending, describeSuspect } = require('../dist/src/lib/dryRun.cjs')

test('classifyZeroMatches：in-flight → loading；刚完成（settledQuiet 内）→ loading', () => {
  assert.equal(classifyZeroMatches({ inFlight: 1, lastCompletedAt: null, settledQuiet: 2000, earlierZeroMatch: false, now: 10000 }), 'loading')
  assert.equal(classifyZeroMatches({ inFlight: 0, lastCompletedAt: 9000, settledQuiet: 2000, earlierZeroMatch: true, now: 10000 }), 'loading')
  // 边界：恰好等于 settledQuiet 仍算 loading（<=）
  assert.equal(classifyZeroMatches({ inFlight: 0, lastCompletedAt: 8000, settledQuiet: 2000, earlierZeroMatch: false, now: 10000 }), 'loading')
})

test('classifyZeroMatches：网络静默 + 更早派发 0 matches → cascade', () => {
  assert.equal(classifyZeroMatches({ inFlight: 0, lastCompletedAt: 7000, settledQuiet: 2000, earlierZeroMatch: true, now: 10000 }), 'cascade')
  assert.equal(classifyZeroMatches({ inFlight: 0, lastCompletedAt: null, settledQuiet: 2000, earlierZeroMatch: true, now: 10000 }), 'cascade')
})

test('classifyZeroMatches：网络静默 + 更早派发全命中 → suspect', () => {
  assert.equal(classifyZeroMatches({ inFlight: 0, lastCompletedAt: 7000, settledQuiet: 2000, earlierZeroMatch: false, now: 10000 }), 'suspect')
  assert.equal(classifyZeroMatches({ inFlight: 0, lastCompletedAt: null, settledQuiet: 2000, earlierZeroMatch: false, now: 10000 }), 'suspect')
})

test('dry-run detail 文案：found visible/hidden / pending / suspect', () => {
  assert.equal(describeFound('click', 1, 1), 'would click: found 1 (visible)')
  assert.equal(describeFound('click', 2, 0), 'would click: found 2 (hidden)')
  assert.equal(describePending('loading', 'click', '#a'), 'pending (loading): click 0 matches for #a')
  assert.equal(describePending('cascade', 'input', '#b'), 'pending (cascade): input 0 matches for #b')
  assert.equal(describeSuspect('click', '#c'), 'would click: 0 matches (suspect) for #c')
})
