// Session mutations share the launch's private socket, but never model validation or catalog reads.
export function validControlRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.action === 'interrupt') return Object.keys(value).join(',') === 'action';
  return value.action === 'send' && Object.keys(value).sort().join(',') === 'action,text'
    && typeof value.text === 'string' && value.text.trim().length > 0 && Buffer.byteLength(value.text) <= 12000
    && !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value.text) && !value.text.trimStart().startsWith('/');
}

export async function controlSession(adapter, request) {
  if (!validControlRequest(request)) throw new Error('Invalid session control request.');
  if (typeof adapter.control !== 'function') return { supported: false };
  return adapter.control(request);
}
