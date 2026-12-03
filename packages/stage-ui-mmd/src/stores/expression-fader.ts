interface Transition {
  fromWeight: number
  targetWeight: number
  transitionAt: number
  duration: number
}

/** Cosine-eased weights per catalog entry on an explicit clock; a release is retired once it reaches zero. */
export class ExpressionFader {
  private transitions = new Map<string, Transition>()
  fadeInSeconds = 1.5
  fadeOutSeconds = 2.5

  setTargets(targets: readonly { id: string, weight: number }[], now: number): void {
    const desired = new Map(targets.map(target => [target.id, target.weight]))
    for (const id of this.transitions.keys()) {
      if (!desired.has(id))
        this.setTarget(id, 0, now)
    }
    for (const [id, weight] of desired)
      this.setTarget(id, weight, now)
  }

  private setTarget(id: string, target: number, now: number): void {
    target = Number.isNaN(target) ? 0 : Math.max(0, Math.min(1, target))
    const previous = this.transitions.get(id)
    if (previous?.targetWeight === target || (!previous && target === 0))
      return
    const fromWeight = this.weightOf(id, now)
    this.transitions.set(id, { fromWeight, targetWeight: target, transitionAt: now, duration: target > fromWeight ? this.fadeInSeconds : this.fadeOutSeconds })
  }

  weightOf(id: string, now: number): number {
    const transition = this.transitions.get(id)
    if (!transition)
      return 0
    const u = transition.duration === 0 ? 1 : Math.min(1, Math.max(0, (now - transition.transitionAt) / transition.duration))
    const weight = transition.fromWeight + (transition.targetWeight - transition.fromWeight) * (1 - Math.cos(Math.PI * u)) / 2
    if (transition.targetWeight === 0 && weight === 0)
      this.transitions.delete(id)
    return weight
  }

  /** Samples every transition, including releases still fading out. */
  sample(now: number): Map<string, number> {
    const weights = new Map<string, number>()
    for (const id of this.transitions.keys())
      weights.set(id, this.weightOf(id, now))
    return weights
  }

  clear(): void {
    this.transitions.clear()
  }
}
