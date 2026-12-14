import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { VIBE_MODELS_SCRIPT, parseVibeModels } from '../../../src/coding-agents/agents/vibe/runner.mjs';

// Execute the actual discovery script against offline Python modules, without an installed agent or credentials.
const fixture = `
import json, os, sys, types, urllib.request
settings = json.loads(sys.argv[1])
def module(name, **values):
    value = types.ModuleType(name)
    value.__dict__.update(values)
    sys.modules[name] = value

local_model = types.SimpleNamespace(alias="local", name="local")
account_model = types.SimpleNamespace(alias="account", name="account", display_name="Account model",
                                     thinking="high", thinking_levels=["low", "high"])
provider = types.SimpleNamespace(name="mistral", api_key_env_var="MISTRAL_API_KEY", api_base="https://invalid.test/v1/")
config = types.SimpleNamespace(**settings["flags"], providers=[provider], available_models=lambda: {"local": local_model})
orchestrator = types.SimpleNamespace(config=config)
async def build():
    return orchestrator
async def apply(orchestrator, catalog):
    assert catalog == {"ok": True}
    orchestrator.config = types.SimpleNamespace(available_models=lambda: {"account": account_model})
def load_key():
    if settings.get("key", True):
        os.environ["MISTRAL_API_KEY"] = "fixture-key"
    else:
        os.environ.pop("MISTRAL_API_KEY", None)
class Response:
    def __enter__(self):
        return self
    def __exit__(self, *args):
        pass
    def read(self, limit):
        return b'{"ok": true}'
def fetch(request, timeout):
    print("FETCH")
    assert request.full_url == "https://invalid.test/v1/model-catalog?surface=vibe-code"
    assert request.get_header("Authorization") == "Bearer fixture-key"
    if settings.get("failure"):
        raise OSError("offline fixture")
    return Response()
urllib.request.urlopen = fetch
module("vibe.core.config.harness_files._harness_manager", init_harness_files_manager=lambda *args: None)
module("vibe.core.config.default_orchestrator", build_default_orchestrator=build)
module("vibe.core.config.layers.model_catalog", apply_model_catalog=apply)
module("vibe.core.config.vibe_schema", load_dotenv_values=load_key)
module("vibe.core.model_catalog.models", parse_model_catalog_response=lambda data: data)
if settings.get("native"):
    credential = object()
    def select(config_arg):
        assert config_arg is config
        return types.SimpleNamespace(provider=provider, credentials=credential) if settings.get("login", True) else None
    async def native_fetch(api_base, credentials):
        print("FETCH")
        assert api_base == provider.api_base
        assert credentials is credential
        if settings.get("failure"):
            raise OSError("private credential detail must not be printed")
        return None if settings.get("empty") else {"ok": True}
    module("vibe.core.platform_auth._mistral", mistral_credentials=select)
    module("vibe.core.model_catalog.client", fetch_model_catalog=native_fetch)
    def forbid_legacy(*args, **kwargs):
        raise AssertionError("native credentials must not use the legacy API-key request")
    urllib.request.urlopen = forbid_legacy
`;

for (const [label, settings, expectedSource, fetched] of [
  ['Vibe 3.2 catalog flag', { flags: { enable_model_catalog: true } }, 'account', true],
  ['legacy catalog flag', { flags: { experimental_enable_model_catalog: true } }, 'account', true],
  ['current flag overrides legacy flag', {
    flags: { enable_model_catalog: false, experimental_enable_model_catalog: true }
  }, 'local', false],
  ['disabled legacy catalog', { flags: { experimental_enable_model_catalog: false } }, 'local', false],
  ['absent catalog setting', { flags: {} }, 'local', false],
  ['missing login', { flags: { enable_model_catalog: true }, key: false }, 'local', false],
  ['unavailable catalog', { flags: { enable_model_catalog: true }, failure: true }, 'local: OSError', true],
  ['native OIDC without an API key', { flags: { enable_model_catalog: true }, native: true, key: false }, 'account', true],
  ['native API key', { flags: { enable_model_catalog: true }, native: true }, 'account', true],
  ['native missing login', { flags: { enable_model_catalog: true }, native: true, login: false }, 'local', false],
  ['native unavailable catalog', { flags: { enable_model_catalog: true }, native: true, empty: true }, 'local', true],
  ['native failure never retries with a legacy key', {
    flags: { enable_model_catalog: true }, native: true, failure: true
  }, 'local: OSError', true]
]) {
  test(`Vibe model discovery handles ${label}`, () => {
    const stdout = execFileSync('python3', ['-I', '-c', fixture + VIBE_MODELS_SCRIPT, JSON.stringify(settings)], {
      encoding: 'utf8', timeout: 5000
    });
    const listing = JSON.parse(stdout.split('\n').find((line) => line.startsWith('@@ALA_VIBE_MODELS@@'))
      .slice('@@ALA_VIBE_MODELS@@'.length));
    assert.equal(listing.source, expectedSource);
    assert.equal(stdout.includes('FETCH\n'), fetched);
    assert.equal(stdout.includes('private credential'), false);
    assert.deepEqual(parseVibeModels(stdout), expectedSource === 'account'
      ? [{ id: 'account', label: 'Account model', efforts: ['low', 'high'], defaultEffort: 'high' }]
      : [{ id: 'local', label: 'local', efforts: [] }]);
  });
}
