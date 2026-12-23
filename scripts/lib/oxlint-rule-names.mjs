const PREFIX = { eslint: '', typescript: '@typescript-eslint/' };

/** Oxlint prints `plugin(rule)`; eslint-ratchet.json keys its ceilings by the ESLint name. */
export function ratchetRule(code) {
  const [, plugin, rule] = /^([\w-]+)\(([\w-]+)\)$/.exec(code ?? '') ?? [];
  if (!rule) return '(fatal)';
  if (plugin === 'houzs' && rule === 'no-restricted-syntax') return rule;
  return `${PREFIX[plugin] ?? `${plugin}/`}${rule}`;
}

/** The name an eslint-disable comment needs, given a ceiling key: Oxlint matches a plugin rule only by its full name. */
export function disableName(key) {
  return key === 'no-restricted-syntax' ? 'houzs/no-restricted-syntax' : key;
}
