// shell/events: the inbound map and sheet events as channels with any number of subscribers (docs/architecture/app-shell.md#inbound-map-
// and-sheet-events). Phase 1 step 1.8: the renderer host's and the sheet controller's single-slot hooks (`adapter.onPlaceTap`,
// `ctl.onFrame`, …) are each assigned once, by `bindSlots`, to a channel's emitter, and bootstrap.ts subscribes where it used to assign the
// slot. Every slot keeps its arguments and its timing; the typed `ShellEvent` union and routing to the mounted screen first come with
// the features in Phase 2.
//
// Delivery is synchronous, in subscription order, and an exception propagates to the emitter as a slot's did (a later subscriber then
// does not run). The emitter copies the subscribers first, so one that subscribes or unsubscribes during an emit changes the next emit.

/** An event any number of subscribers hear. */
export class Channel<A extends unknown[]> {
  private readonly fns = new Set<(...args: A) => void>();
  /** Subscribe; returns the unsubscribe. The same function twice is one subscription. */
  on(fn: (...args: A) => void): () => void {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }
  emit(...args: A): void {
    for (const fn of [...this.fns]) fn(...args);
  }
  get size(): number {
    return this.fns.size;
  }
}

/** An event one subscriber may claim: they are asked in subscription order until one returns true. With none, nobody claims it. */
export class ClaimChannel<A extends unknown[]> {
  private readonly fns = new Set<(...args: A) => boolean>();
  on(fn: (...args: A) => boolean): () => void {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }
  claim(...args: A): boolean {
    for (const fn of [...this.fns]) if (fn(...args)) return true;
    return false;
  }
  get size(): number {
    return this.fns.size;
  }
}

/** The channel a slot of type `F` feeds: a slot that answers true or false is claimed, any other is heard. */
export type ChannelFor<F> = [F] extends [((...args: infer A) => boolean) | null]
  ? ClaimChannel<A>
  : [F] extends [((...args: infer A) => unknown) | null]
    ? Channel<A>
    : never;

/**
 * Point each named slot of `target` at its channel, once: `slots` maps a slot name to the channel that slot now feeds. A slot that is
 * reassigned later stops feeding its channel, so bootstrap.ts's lint forbids assigning `adapter.on*` and `ctl.on*` anywhere else.
 */
export function bindSlots<T extends object>(target: T, slots: { [K in keyof T]?: ChannelFor<T[K]> }): void {
  for (const [name, channel] of Object.entries(slots) as [string, Channel<unknown[]> | ClaimChannel<unknown[]>][]) {
    if (!(name in target)) throw new Error(`events: no slot '${name}' to bind`);
    (target as Record<string, unknown>)[name] =
      channel instanceof ClaimChannel ? (...args: unknown[]) => channel.claim(...args) : (...args: unknown[]) => channel.emit(...args);
  }
}
