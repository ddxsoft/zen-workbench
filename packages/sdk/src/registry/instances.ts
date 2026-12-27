import type { WorkbenchCredentials } from '../transport/types.js';

export interface AgentInstanceEntry {
  id: string;
  label: string;
  credentials: WorkbenchCredentials;
}

/**
 * Capability-gated registry of local/external workbench instances.
 * UI hides cross-port switching when `transport.supportsCrossPortInstances === false`.
 */
export class AgentInstanceRegistry {
  readonly #instances = new Map<string, AgentInstanceEntry>();
  #activeId: string | null = null;

  register(entry: AgentInstanceEntry): void {
    this.#instances.set(entry.id, {
      ...entry,
      credentials: { ...entry.credentials },
    });
    if (this.#activeId === null) {
      this.#activeId = entry.id;
    }
  }

  unregister(id: string): void {
    this.#instances.delete(id);
    if (this.#activeId === id) {
      this.#activeId = this.#instances.keys().next().value ?? null;
    }
  }

  list(): AgentInstanceEntry[] {
    return Array.from(this.#instances.values()).map((item) => ({
      ...item,
      credentials: { ...item.credentials },
    }));
  }

  getActive(): AgentInstanceEntry | null {
    if (!this.#activeId) return null;
    const found = this.#instances.get(this.#activeId);
    return found ? { ...found, credentials: { ...found.credentials } } : null;
  }

  setActive(id: string): AgentInstanceEntry {
    const found = this.#instances.get(id);
    if (!found) {
      throw new Error(`Unknown workbench instance: ${id}`);
    }
    this.#activeId = id;
    return { ...found, credentials: { ...found.credentials } };
  }
}
