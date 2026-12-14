// V3 advertises model and effort choices in session configOptions. Never guess per-model effort levels.
const choices = option => (option?.options || []).flatMap(row => Array.isArray(row.options) ? row.options : [row]);
export function modelState(connection, sessionId, initial = {}) {
  let options = initial.configOptions || [];
  const option = id => options.find(row => row.id === id);
  const current = () => option('model')?.currentValue ?? null;
  const effort = () => option('effortLevel')?.currentValue ?? null;
  const list = () => choices(option('model')).filter(row => typeof row.value === 'string').map(row => ({
    id: row.value, label: row.name || row.value,
    efforts: row.value === current() ? choices(option('effortLevel')).map(level => level.value) : [],
  }));
  const setOption = async (id, value) => {
    // The initial model catalog can arrive after session/new; native selection is authoritative.
    if (id !== 'model' && !choices(option(id)).some(row => row.value === value)) {
      throw new Error(`Kiro does not advertise ${id}: ${value}`);
    }
    const result = await connection.request('session/set_config_option', { sessionId, configId: id, value });
    if (!Array.isArray(result?.configOptions)) throw new Error('Kiro did not confirm the configuration change.');
    options = result.configOptions;
    if (option(id)?.currentValue !== value) throw new Error(`Kiro did not apply the requested ${id}.`);
  };
  return {
    list, current, effort,
    update(record) {
      if (record.method === 'session/update' && record.params?.sessionId === sessionId
          && record.params.update?.sessionUpdate === 'config_option_update') options = record.params.update.configOptions || [];
    },
    async set(model, level) {
      if (model !== current()) await setOption('model', model);
      if (level !== undefined && level !== null) await setOption('effortLevel', level);
      else if (level === null) throw new Error('Kiro cannot reset effort without an advertised native default.');
    },
  };
}
