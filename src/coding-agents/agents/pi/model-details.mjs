export function piModelDetails(model) {
  const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  return { id: model.provider + '/' + model.id, label: model.name || model.id,
    efforts: model.reasoning ? levels.filter((level) => {
      const mapped = model.thinkingLevelMap?.[level];
      return mapped !== null && (!['xhigh', 'max'].includes(level) || mapped !== undefined);
    }) : [] };
}

