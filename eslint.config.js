import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

/** 定义适用于 SDK 的类型感知质量规则 */
export default defineConfig(
  globalIgnores(["dist/**", ".standards/**"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
      prettier,
    ],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/prefer-nullish-coalescing": [
        "error",
        { ignorePrimitives: { string: true }, ignoreTernaryTests: true },
      ],
      "@typescript-eslint/prefer-optional-chain": "error",
      "@typescript-eslint/no-unnecessary-condition": [
        "error",
        { allowConstantLoopConditions: "always" },
      ],
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
    },
  },
  {
    // 封闭契约的别名在保持现有公共形态的同时，还具备可扩展的接口
    files: [
      "src/api.ts",
      "src/browser-sessions.ts",
      "src/internal/authorisation-error.ts",
      "src/internal/contracts.ts",
      "src/internal/id-token-verifier.ts",
      "src/internal/impersonation-access.ts",
      "src/internal/issuer.ts",
      "src/internal/login-request.ts",
      "src/internal/native-login.ts",
      "src/internal/refresh-manager.ts",
      "src/internal/request-error.ts",
      "src/internal/transaction-manager.ts",
      "src/platform.ts",
      "src/transactions.ts",
    ],
    rules: { "@typescript-eslint/consistent-type-definitions": "off" },
  },
);
