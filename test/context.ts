import type { ConfigRecord, PluginContext } from "@windline/sdk";

export function configHandle(initial: ConfigRecord = {}) {
  let values = structuredClone(initial);
  const listeners = new Set<(next: ConfigRecord, previous: ConfigRecord) => void | Promise<void>>();
  const invalidationListeners = new Set<(plugin: string) => void>();
  let invalidations = 0;
  const handle = {
    get: () => values,
    onChange(listener: (next: ConfigRecord, previous: ConfigRecord) => void | Promise<void>) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onInvalidate(listener: (plugin: string) => void) {
      invalidationListeners.add(listener);
      return () => invalidationListeners.delete(listener);
    },
    invalidate() {
      invalidations++;
      for (const listener of invalidationListeners) listener("windline-search-parallel");
    },
    async set(next: ConfigRecord) {
      const previous = values;
      values = structuredClone(next);
      await Promise.all([...listeners].map((listener) => listener(values, previous)));
    },
    invalidations: () => invalidations,
  };
  return handle as typeof handle & PluginContext["config"];
}
