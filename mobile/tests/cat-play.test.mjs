import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/themes/cat/play.ts', import.meta.url), 'utf8')
const js = ts.transpile(source, { module: ts.ModuleKind.ESNext })
const { stroke, approach, rollBall } = await import('data:text/javascript,' + encodeURIComponent(js))

test('strokes ignore jitter and distinguish slow petting from two quick turns', () => {
  const move = stroke(100, 0)
  assert.equal(move(104, 25), undefined)
  assert.equal(move(120, 200), 'purr')
  assert.equal(move(100, 430), 'purr')
  assert.equal(move(120, 700), 'purr')
  assert.equal(move(100, 830), 'purr')
  assert.equal(move(120, 930), 'roll')
})

test('yarn loses momentum consistently across refresh rates and bounces inward', () => {
  const step = rollBall(80, 400, .02, 380)
  const twice = rollBall(step.x, step.velocity, .02, 380)
  assert.ok(Math.abs(twice.x - rollBall(80, 400, .04, 380).x) < 1e-6)
  assert.ok(rollBall(378, 400, .03, 380).velocity < 0)
  assert.ok(rollBall(11, -400, .03, 380).velocity > 0)
})

test('cat can catch yarn at either edge without crossing the target', () => {
  for (const ball of [10, 110, 246, 380]) {
    let x = 171
    for (let i = 0; i < 150; i++) x = approach(x, ball, 1 / 60, 342)
    assert.equal(Math.abs(x + 24 - ball), 19)
    assert.ok(x >= 0 && x <= 342)
  }
})
