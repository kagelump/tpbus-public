// FakePresence: visibility and connectivity a test switches by hand. Each switch notifies only on a change.
import type { Cancel, Presence, PresenceEvent } from '../ports';

export class FakePresence implements Presence {
  private subs = new Set<(e: PresenceEvent) => void>();
  constructor(
    private isHidden = false,
    private isOnline = true,
  ) {}
  hidden() {
    return this.isHidden;
  }
  online() {
    return this.isOnline;
  }
  subscribe(fn: (e: PresenceEvent) => void): Cancel {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  }
  /** Listeners now subscribed (a leak check). */
  listeners(): number {
    return this.subs.size;
  }
  private emit(e: PresenceEvent) {
    for (const fn of [...this.subs]) fn(e);
  }
  hide() {
    if (this.isHidden) return;
    this.isHidden = true;
    this.emit('hidden');
  }
  show() {
    if (!this.isHidden) return;
    this.isHidden = false;
    this.emit('visible');
  }
  goOffline() {
    if (!this.isOnline) return;
    this.isOnline = false;
    this.emit('offline');
  }
  goOnline() {
    if (this.isOnline) return;
    this.isOnline = true;
    this.emit('online');
  }
}
