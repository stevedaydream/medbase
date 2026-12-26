// Count deliberate strokes, ignoring small reversals from finger jitter.
export function stroke(x: number, time: number) {
  let direction = 0, turns = 0, started = time
  return (next: number, now: number) => {
    const dx = next - x
    if (Math.abs(dx) < 12) return
    const sign = Math.sign(dx)
    if (now - started > 620) {
      turns = 0
      direction = 0
      started = now
    }
    if (direction && sign !== direction) turns++
    direction = sign
    x = next
    return turns >= 2 ? 'roll' : 'purr'
  }
}

export function rollBall(x: number, velocity: number, dt: number, right: number) {
  const decay = Math.exp(-5 * dt)
  const next = x + velocity * (1 - decay) / 5
  const bounce = next < 10 || next > right
  return {
    x: Math.max(10, Math.min(right, next)),
    velocity: velocity * decay * (bounce ? -.55 : 1),
  }
}

// Stay one paw's reach away even when the ball rolls up against the edge.
export function approach(left: number, ball: number, dt: number, limit: number) {
  const gap = ball - (left + 24)
  const distance = Math.max(0, Math.abs(gap) - 19)
  const speed = Math.min(330, 80 + distance * 2)
  const next = left + Math.sign(gap) * Math.min(distance, speed * dt)
  return Math.min(limit, Math.max(0, next))
}
