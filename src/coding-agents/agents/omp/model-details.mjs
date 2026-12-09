export function ompModelDetails(model) {
  const id = typeof model?.selector === 'string' && model.selector ? model.selector : `${model?.provider}/${model?.id}`;
  return {
    id,
    label: typeof model?.name === 'string' && model.name ? model.name : String(model?.id || id),
    efforts: model?.reasoning && Array.isArray(model.thinking?.efforts || model.thinking)
      ? (model.thinking?.efforts || model.thinking).filter((level) => typeof level === 'string' && /^[A-Za-z0-9_-]+$/u.test(level)) : []
  };
}

