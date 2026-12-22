const PREFIX = { eslint: '', typescript: '@typescript-eslint/', react: 'react-hooks/' };

/** Oxlint prints `plugin(rule)`; eslint-ratchet.json keys its ceilings by the ESLint name. */
export function ratchetRule(code) {
  const [, plugin, rule] = /^([\w-]+)\(([\w-]+)\)$/.exec(code ?? '') ?? [];
  if (!rule) return '(fatal)';
  if (plugin === 'houzs' && rule === 'no-restricted-syntax') return rule;
  return `${PREFIX[plugin] ?? `${plugin}/`}${rule}`;
}
