import { randomUUID } from 'node:crypto';

// Model requests share the existing native process. Their replies never reach its terminal client.
export function modelRpc(send) {
  const prefix = `ala-model-${randomUUID()}-`, pending = new Map();
  let serial = 0;
  return {
    request(method, params) {
      const id = prefix + ++serial;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Object.assign(new Error('Native model request timed out.'), { code: 'ETIMEDOUT' }));
        }, 12000);
        pending.set(id, { resolve, reject, timer });
        send({ jsonrpc: '2.0', id, method, params });
      });
    },
    receive(record) {
      if (typeof record.id !== 'string' || !record.id.startsWith(prefix)) return false;
      const entry = pending.get(record.id);
      if (entry) {
        pending.delete(record.id); clearTimeout(entry.timer);
        if (record.error) entry.reject(new Error('The native agent refused the model request.'));
        else entry.resolve(record.result);
      }
      return true;
    },
    close() {
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Native session closed.')); }
      pending.clear();
    }
  };
}
