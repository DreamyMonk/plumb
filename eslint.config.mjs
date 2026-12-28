import js from "@eslint/js";
import hooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

/** Each part may import only itself and the shared code, so the layers can't tangle. */
const only = (files, patterns) => ({
  files,
  rules: { "no-restricted-imports": ["error", { patterns: patterns.map(([group, message]) => ({ group, message })) }] },
});

export default tseslint.config(
  { ignores: ["out", "dist", "node_modules", "src/renderer/public"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-control-regex": "off", // Cleaning rules look for control characters on purpose.
      "no-undef": "off", // TypeScript checks this.
    },
  },
  { files: ["src/renderer/**/*.{ts,tsx}"], plugins: { "react-hooks": hooks }, rules: { "react-hooks/rules-of-hooks": "error", "react-hooks/exhaustive-deps": "warn" } },
  only(["src/shared/**"], [[["electron", "node:*", "@engine/*", "@main/*", "@/*", "react"], "Shared code must run anywhere."]]),
  only(["src/renderer/**"], [[["electron", "node:*", "@engine/*", "@main/*"], "Screens reach the computer only through window.plumb and /api."]]),
  only(["src/engine/**"], [[["electron", "@main/*", "@/*", "react"], "The engine is plain Node and knows nothing about windows."]]),
  only(["src/main/**", "src/preload/**"], [[["@engine/*", "@/*", "react"], "Talk to the engine over its pipe."]]),
);
