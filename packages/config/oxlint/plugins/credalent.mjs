// Credalent's own lint rules, loaded by oxlint as a JS plugin (web.json `jsPlugins`).

// shortcut: matches by name, not type (oxlint has no type information), so a value copied to another variable first
// is missed; switch to a type-aware rule when oxlint gains one.
const METRIC = /(?:metric|actual|baseline|projection)$/i;

const nameOf = (node) =>
  node.type === 'Identifier' ? node.name : node.type === 'MemberExpression' && !node.computed ? node.property.name : '';

/**
 * AGENTS.md 1.7, AIV-P2-024: a metric's figure is rendered only with its basis, through `formatMetric` and the
 * value-basis marker from `@credalent/ui` (`StatTile`, `ValueBasis`), so a number never shows without saying whether it
 * was observed, a baseline or a projection. Reports `metric.value` (or `.actual.value`, `.baseline.value`,
 * `.projection.value`) read anywhere inside a JSX expression.
 */
const metricValueWithBasis = {
  meta: {
    type: 'problem',
    messages: {
      bare: 'Render a metric with formatMetric and the value-basis marker from @credalent/ui, never its value alone (AGENTS.md 1.7).',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.computed || node.property.name !== 'value' || !METRIC.test(nameOf(node.object))) return;
        for (let up = node.parent; up; up = up.parent)
          if (up.type === 'JSXExpressionContainer') return context.report({ node, messageId: 'bare' });
      },
    };
  },
};

export default { meta: { name: 'credalent' }, rules: { 'metric-value-with-basis': metricValueWithBasis } };
