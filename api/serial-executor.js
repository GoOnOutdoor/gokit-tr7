export function createKeyedSerialExecutor() {
  const tails = new Map();
  return {
    async run(key, operation) {
      const previous = tails.get(key) || Promise.resolve();
      let release;
      const slot = new Promise((resolve) => {
        release = resolve;
      });
      const tail = previous.catch(() => {}).then(() => slot);
      tails.set(key, tail);
      await previous.catch(() => {});
      try {
        return await operation();
      } finally {
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}
