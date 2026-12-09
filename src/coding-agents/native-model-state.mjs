import { getAgent } from './registry.mjs';
import { detectCodingAgentLogin, homeEnvironment } from './logins.mjs';
import { requestNativeModels, isTransientModelError } from './native-models.mjs';

// Read-only state for a native terminal. No model is selected and no prompt is sent.
export async function readNativeModelState({ home, id, agent, env = process.env }, {
  login = detectCodingAgentLogin, request = requestNativeModels
} = {}) {
  const descriptor = getAgent(agent);
  if (!descriptor) throw new Error('Unknown coding agent.');
  try {
    if (descriptor.login.optionalForNativeModels !== true
        && !(await login(agent, { env: homeEnvironment(env, home) })).loggedIn) {
      return { ok: true, current: null, modelState: 'authentication-required' };
    }
    return await request({ home, id, request: { action: 'status' } });
  } catch (error) {
    return { ok: true, current: null, modelState: isTransientModelError(error) ? 'loading' : 'unavailable' };
  }
}
