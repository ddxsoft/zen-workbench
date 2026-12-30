import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'postcss';

const root = '.zen-workbench-root';
const within = `:is(${root}, ${root} *)`;

const scopeUtilities: Plugin = {
  postcssPlugin: 'zen-workbench-scope',
  Once(sheet) {
    // @property registers globally. Use Tailwind's local fallback values instead.
    sheet.walkAtRules('property', (rule) => { rule.remove(); });
    sheet.walkAtRules('layer', (layer) => {
      if (layer.params === 'properties') {
        layer.walkAtRules('supports', (rule) => {
          if (rule.nodes) rule.replaceWith(...rule.nodes);
        });
      }
      // Keep the host's layer order untouched.
      if (layer.nodes) layer.replaceWith(...layer.nodes);
    });
    sheet.walkRules((rule) => {
      let parent = rule.parent;
      while (parent?.type === 'atrule') {
        if (parent.name.endsWith('keyframes')) return;
        parent = parent.parent;
      }
      if (parent?.type === 'rule') return; // Nested selectors already inherit the outer scope.
      const selectors = rule.selectors.map((selector) => {
        if (selector === ':root' || selector === ':host') return root;
        return selector === '*' ? within : within + selector;
      });
      rule.selectors = [...new Set(selectors)];
    });
  },
};

export default defineConfig({
  plugins: [tailwindcss()],
  css: { postcss: { plugins: [scopeUtilities] } },
  build: {
    emptyOutDir: false,
    rollupOptions: {
      input: 'src/styles.css',
      output: { assetFileNames: 'styles.css' },
    },
  },
});
