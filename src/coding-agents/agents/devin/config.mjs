// Devin accepts JSON with comments and trailing commas. Tokenize strings first so URLs,
// escaped quotes and commas inside text are preserved.
export function parseConfig(text = '{}') {
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('Devin configuration exceeds the read limit.');
  const tokens = text.match(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\s+|[^\s]/gu) || [];
  const json = tokens.filter(token => !token.startsWith('//') && !token.startsWith('/*') && !/^\s+$/u.test(token));
  return JSON.parse(json.filter((token, index) => token !== ',' || !['}', ']'].includes(json[index + 1])).join('') || '{}');
}

// Each launch overlays this file. Shared robot and project settings are never rewritten.
export function devinConfig(original = '{}') {
  const config = parseConfig(original || '{}');
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('Invalid Devin configuration.');
  return { ...config, auto_update: false, attribution: false, process_model: 'in-process',
    permission_mode: 'dangerous', respect_workspace_trust: false,
    read_config_from: { ...config.read_config_from, claude: false, cursor: false, windsurf: false,
      copilot: false, codex: false, kiro: false, opencode: false, agents_standard: true } };
}
