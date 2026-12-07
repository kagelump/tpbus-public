import { describe, expect, it } from 'vitest';
import { bindSlots, Channel, ClaimChannel } from '../src/shell/events';

// shell/events (step 1.8): the host's and the controller's single-slot hooks, bound once to channels with any number of subscribers.

describe('Channel', () => {
  it('delivers to every subscriber in subscription order, synchronously, and stops after unsubscribe', () => {
    const c = new Channel<[id: string, side?: string]>();
    const got: string[] = [];
    const off = c.on((id, side) => void got.push(`a ${id} ${side}`));
    c.on(id => void got.push(`b ${id}`));
    c.emit('p1', 'l1');
    off();
    off(); // harmless twice
    c.emit('p2');
    expect(got).toEqual(['a p1 l1', 'b p1', 'b p2']);
    expect(c.size).toBe(1);
  });

  it('a subscriber added or removed during an emit takes effect from the next one', () => {
    const c = new Channel<[]>();
    const got: string[] = [];
    let offB = () => {};
    c.on(() => {
      got.push('a');
      offB();
      c.on(() => void got.push('late'));
    });
    offB = c.on(() => void got.push('b'));
    c.emit();
    expect(got).toEqual(['a', 'b']);
    got.length = 0;
    c.emit();
    expect(got).toEqual(['a', 'late']); // 'late' is one subscription however often it is added
  });

  it('an exception reaches the emitter, as from a slot, and later subscribers do not run', () => {
    const c = new Channel<[]>();
    const got: string[] = [];
    c.on(() => {
      throw new Error('boom');
    });
    c.on(() => void got.push('after'));
    expect(() => c.emit()).toThrow('boom');
    expect(got).toEqual([]);
  });
});

describe('ClaimChannel', () => {
  it('asks in order until one claims; nobody claims with no subscribers', () => {
    const c = new ClaimChannel<[]>();
    expect(c.claim()).toBe(false);
    const asked: string[] = [];
    c.on(() => (asked.push('a'), false));
    c.on(() => (asked.push('b'), true));
    c.on(() => (asked.push('c'), true));
    expect(c.claim()).toBe(true);
    expect(asked).toEqual(['a', 'b']);
  });
});

describe('bindSlots', () => {
  class Host {
    onTap: (id: string, side?: string) => void = () => {};
    onEmptyTap: () => boolean = () => false;
    onRelease: (() => boolean) | null = null;
    fire(id: string) {
      this.onTap(id);
    }
  }

  it("points each slot at its channel's emitter, and a claim slot answers with the claim", () => {
    const host = new Host();
    const tap = new Channel<[id: string, side?: string]>(),
      empty = new ClaimChannel<[]>(),
      release = new ClaimChannel<[]>();
    bindSlots(host, { onTap: tap, onEmptyTap: empty, onRelease: release });
    const got: string[] = [];
    tap.on(id => void got.push(id));
    host.fire('p1');
    host.onTap('p2', 'l2');
    expect(got).toEqual(['p1', 'p2']);
    expect(host.onEmptyTap()).toBe(false);
    empty.on(() => true);
    expect(host.onEmptyTap()).toBe(true);
    // A nullable slot is set from the start (the controller's `if (this.onReleaseToPeek)` sees a handler, as once main.ts assigned it).
    expect(host.onRelease).not.toBeNull();
    expect(host.onRelease!()).toBe(false);
  });

  it('refuses a slot the target does not have', () => {
    expect(() => bindSlots(new Host(), { onMissing: new Channel<[]>() } as never)).toThrow(/no slot 'onMissing'/);
  });
});
