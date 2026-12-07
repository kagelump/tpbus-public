import { parseInstallationId } from '../core/installation-identity';

/** The ID last linked to a report, and IDs whose links the support Worker has not yet confirmed withdrawn. */
const linkKey = 'tpbus.feedback-link.v1';
const maxPending = 8;

type LinkStorage = Pick<Storage, 'getItem' | 'setItem'>;
interface Links {
  shared?: string;
  withdraw: string[];
}

export interface FeedbackLinkDeps {
  storage: LinkStorage | null;
  /** Whether a report may be linked to its installation now: the shared switch and this build's gate (sharing.ts). */
  allowed(): boolean;
  current(): string | undefined;
  /** Removes every link to this ID at the support Worker. Rejects when that is not confirmed. */
  revoke(installationId: string): Promise<void>;
}

/**
 * Links a report to the app's installation ID only while the person shares usage and diagnostics (#432, #439).
 * Switching sharing off (`changed`), or resetting the installation ID, withdraws every earlier link; an unconfirmed
 * withdrawal is retried on the next launch or change.
 */
export function createFeedbackLink({ storage, allowed, current, revoke }: FeedbackLinkDeps) {
  const read = (key: string): string | null | undefined => {
    try {
      return storage ? storage.getItem(key) : undefined;
    } catch {
      return undefined;
    }
  };
  const write = (key: string, value: string) => {
    try {
      storage?.setItem(key, value);
    } catch {
      // Kept in memory for this run; an unsaved grant is lost, which only fails closed.
    }
  };
  const links: Links = (() => {
    try {
      const value = JSON.parse(read(linkKey) ?? '{}') as Record<string, unknown>;
      const shared = parseInstallationId(value.shared);
      const withdraw = Array.isArray(value.withdraw) ? value.withdraw.flatMap(id => parseInstallationId(id) ?? []) : [];
      return { ...(shared ? { shared } : {}), withdraw: withdraw.slice(-maxPending) };
    } catch {
      return { withdraw: [] };
    }
  })();
  const save = () => write(linkKey, JSON.stringify(links));

  let flushing: Promise<void> | undefined;
  async function drain() {
    try {
      for (let id = links.withdraw[0]; id; id = links.withdraw[0]) {
        await revoke(id);
        links.withdraw = links.withdraw.filter(other => other !== id);
        save();
      }
    } catch {
      // Retried on the next launch or change.
    }
  }
  /** One drain at a time; a call during a drain waits for it and then drains anything added since. */
  function flush(): Promise<void> {
    const next = Promise.resolve(flushing).then(drain);
    flushing = next;
    void next.then(() => {
      if (flushing === next) flushing = undefined;
    });
    return next;
  }
  function withdraw(id: string | undefined) {
    if (!id) return;
    if (links.shared === id) delete links.shared;
    if (!links.withdraw.includes(id)) links.withdraw = [...links.withdraw, id].slice(-maxPending);
    save();
  }

  return {
    /** The sharing choice changed: once linking is no longer allowed, the earlier link is withdrawn. */
    changed() {
      if (!allowed()) withdraw(links.shared);
      return flush();
    },
    /** The ID to send with this report, or undefined. */
    attach(): string | undefined {
      return allowed() ? current() : undefined;
    },
    /** After a report carrying the ID is saved: remember it, or withdraw it if sharing changed while it was sending. */
    sent(id: string) {
      if (allowed() && current() === id) {
        if (links.shared !== id) withdraw(links.shared);
        links.shared = id;
        save();
      } else withdraw(id);
      return flush();
    },
    /** The installation ID was reset: the old one stops linking. */
    reset() {
      withdraw(links.shared);
      return flush();
    },
    /** Retry withdrawals that were not confirmed. */
    resume: flush,
  };
}
export type FeedbackLink = ReturnType<typeof createFeedbackLink>;
