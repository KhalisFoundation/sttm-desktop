/** A tiny event emitter for the local network host. */
export class Emitter {
  constructor() {
    this.listeners = new Map();
  }

  on(event, listener) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  emit(event, ...args) {
    [...(this.listeners.get(event) ?? [])].forEach((listener) => {
      try {
        listener(...args);
      } catch (error) {
        // One app handler throwing mustn't stop the others or the connection.
        queueMicrotask(() => {
          throw error;
        });
      }
    });
  }

  removeAllListeners() {
    this.listeners.clear();
  }
}
