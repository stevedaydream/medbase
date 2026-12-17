import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL('../src/themes/cat/' + name, import.meta.url))
const { sprites, sweep } = JSON.parse(read('assets/loading/loading.json'))

test('sprite dimensions, timing and animation indexes match the PNGs', () => {
  for (const {file, width, height, frameMs} of Object.values(sprites)) {
    const png = read('assets/loading/' + file)
    assert.equal(png.readUInt32BE(16), width * frameMs.length, file)
    assert.equal(png.readUInt32BE(20), height, file)
    assert.ok(frameMs.every(ms => ms > 0), file)
  }
  assert.equal(sweep.segments[0].from, 0)
  for (const {clip} of sweep.segments) {
    assert.ok(sprites.cat.clips[clip].every(i => i >= 0 && i < sprites.cat.frameMs.length))
  }
  assert.equal(sprites.push.width, sprites.cat.width)
  assert.equal(sprites.push.height, sprites.cat.height)
  assert.ok(read('assets/hollow.svg').length > 0)
})

function luminance(hex) {
  const channels = (hex.length === 3 ? hex.replace(/./g, '$&$&') : hex).match(/../g)
  return channels.reduce((sum, channel, i) => {
    const v = parseInt(channel, 16) / 255
    return sum + [0.2126,0.7152,0.0722][i] * (v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
  }, 0)
}
for (const tone of ['light','dark']) {
  test(tone + ' text, semantic colors and filled controls have at least 4.5:1 contrast', () => {
    const css = read('theme.css').toString()
    const rules = css.split('}').find(block => block.includes('color-scheme:' + tone))
    const values = Object.fromEntries([...rules.matchAll(/--([\w-]+):\s*#([\da-f]+);/gi)].map(m => [m[1],luminance(m[2])]))
    function check(a,b) {
      const ratio = (Math.max(values[a],values[b])+.05)/(Math.min(values[a],values[b])+.05)
      assert.ok(ratio >= 4.5, a + ' / ' + b + ' = ' + ratio)
    }
    const paint = ['cat-accent','color-success','color-warning','color-danger']
    for (const a of paint) check(a,'on-paint')
    for (const a of [...paint,'color-fg','color-fg-secondary','color-muted']) {
      for (const b of ['color-surface','color-elevated','color-sunken','color-raised']) check(a,b)
    }
  })
}
