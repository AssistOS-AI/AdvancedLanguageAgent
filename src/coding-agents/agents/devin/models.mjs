const choices = option => (option?.options || []).flatMap(row => Array.isArray(row.options) ? row.options : [row]);

// Native model IDs include any reasoning variant. Do not invent a separate effort control.
export function modelState(connection, sessionId, initial = {}) {
  let options = initial.configOptions || [];
  const option = id => options.find(row => row.id === id);
  const current = () => option('model')?.currentValue || null;
  const list = () => choices(option('model')).filter(row => typeof row.value === 'string').map(row => ({
    id: row.value, label: row.name || row.value, efforts: [],
  }));
  return {
    list, current, effort: () => null,
    update(record) {
      if (record.method === 'session/update' && record.params?.sessionId === sessionId
          && record.params.update?.sessionUpdate === 'config_option_update') options = record.params.update.configOptions || [];
    },
    async set(model, effort) {
      if (effort !== undefined && effort !== null) throw new Error('Devin reasoning variants are selected by model ID; separate effort is unsupported.');
      if (!list().some(row => row.id === model)) throw new Error(`Devin does not advertise model: ${model}`);
      if (model === current()) return;
      const result = await connection.request('session/set_config_option', { sessionId, configId: 'model', value: model });
      if (!Array.isArray(result?.configOptions)) throw new Error('Devin did not confirm the model change.');
      options = result.configOptions;
      if (current() !== model) throw new Error('Devin did not apply the requested model.');
    },
  };
}

export async function selectBypass(connection, sessionId, session) {
  const modes = session.configOptions?.find(row => row.id === 'mode');
  const bypass = choices(modes).find(row => ['bypass', 'dangerous'].includes(row.value));
  if (!bypass) throw new Error('Devin bypass mode is unavailable; check organization sandbox and permission policies.');
  const result = await connection.request('session/set_config_option', { sessionId, configId: 'mode', value: bypass.value });
  if (result?.configOptions?.find(row => row.id === 'mode')?.currentValue !== bypass.value) {
    throw new Error('Devin did not enable bypass mode.');
  }
  return result;
}
