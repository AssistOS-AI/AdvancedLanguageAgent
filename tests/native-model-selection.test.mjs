import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelController } from '../src/coding-agents/native-models.mjs';
import { createCodingAgentService } from '../src/coding-agents/service.mjs';
import { AGENT_NAMES } from '../src/coding-agents/registry.mjs';
import { modelState as kiroModels } from '../src/coding-agents/agents/kiro/models.mjs';
import { modelState as devinModels } from '../src/coding-agents/agents/devin/models.mjs';

const config = current => [{ id: 'model', currentValue: current, options: [{ value: current }] }];

for (const [agent, create] of [['kiro', kiroModels], ['devin', devinModels]]) {
  test(`${agent} selects through ACP with missing or stale model options`, async () => {
    for (const initial of [{}, { configOptions: [] }, { configOptions: config('old') }]) {
      const calls = [];
      const models = create({ request: async (method, params) => {
        calls.push({ method, params });
        return { configOptions: config('new') };
      } }, 'session', initial);
      await models.set('new');
      assert.equal(models.current(), 'new');
      assert.deepEqual(calls, [{ method: 'session/set_config_option',
        params: { sessionId: 'session', configId: 'model', value: 'new' } }]);
    }
  });

  test(`${agent} preserves native selection errors and requires confirmation`, async () => {
    const nativeError = new Error('Native model selection refused');
    const models = create({ request: async () => { throw nativeError; } }, 'session');
    await assert.rejects(models.set('unknown'), error => error === nativeError);
    assert.equal(models.current(), null);
    for (const response of [{}, { configOptions: [] }, { configOptions: config('different') }]) {
      await assert.rejects(create({ request: async () => response }, 'session').set('requested'), /did not/);
    }
  });
}

test('Kiro validates effort against the selected model response', async () => {
  const calls = [];
  const models = kiroModels({ request: async (_method, params) => {
    calls.push(params);
    return { configOptions: [...config('new'), { id: 'effortLevel', currentValue: params.configId === 'effortLevel'
      ? params.value : 'low', options: [{ value: 'low' }, { value: 'high' }] }] };
  } }, 'session');
  await models.set('new', 'high');
  assert.equal(models.effort(), 'high');
  await assert.rejects(models.set('new', 'unsupported'), /does not advertise effortLevel/);
  assert.deepEqual(calls.map(row => row.configId), ['model', 'effortLevel']);
});

test('common live selection does not read the catalog or reject a model missing from cached results', async () => {
  let reads = 0;
  const calls = [];
  const dispatch = modelController({ list: () => { reads++; return []; },
    set: async (...args) => { calls.push(args); } });
  await dispatch({ action: 'set', model: 'native-alias' });
  assert.equal(reads, 0);
  await dispatch({ action: 'list', query: '', offset: 0 });
  await dispatch({ action: 'set', model: 'another-alias', effort: null });
  assert.equal(reads, 1);
  assert.deepEqual(calls, [['native-alias', undefined], ['another-alias', null]]);
});

test('catalog failures do not block model-only selection, but effort still needs native metadata', async () => {
  const failure = new Error('Catalog unavailable');
  let selected;
  const dispatch = modelController({ list: () => { throw failure; }, set: async id => { selected = id; } });
  await dispatch({ action: 'set', model: 'native-alias' });
  assert.equal(selected, 'native-alias');
  await assert.rejects(dispatch({ action: 'set', model: 'other', effort: 'high' }), error => error === failure);
  assert.equal(selected, 'native-alias');
});

for (const name of AGENT_NAMES) test(`${name} execution forwards configured models without a catalog query`, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'ala-model-selection-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const calls = [];
  const service = createCodingAgentService({ workspace,
    agents: [{ name, available: true, binary: `/fake/${name}` }], models: { [name]: 'native-alias' },
    modelListers: { [name]: () => assert.fail('Model-only execution must not query the catalog') },
    runners: { [name]: async input => { calls.push(input.model); return { outputText: 'done' }; } } });
  t.after(() => service.close());
  await service.execute('first', { agent: name });
  service.setModel(name, null);
  await service.execute('second', { agent: name });
  assert.deepEqual(calls, ['native-alias', null]);
});
