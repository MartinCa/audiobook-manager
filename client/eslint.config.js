import config from "@martinrun/frontend-config/eslint";

// scripts/ holds standalone Node build scripts (e.g. generate-api-types.mjs) that aren't part
// of the app's tsconfig project graph, so typed-linting can't run against them.
export default [
  ...config({ ignores: ["scripts"] }),

  {
    // The backend refuses state-changing /api requests that arrive without the
    // `X-Requested-With` header (CrossSiteRequestGuardMiddleware), and `src/lib/api.ts` is the
    // single place that sets it. A component reaching for `fetch` directly therefore doesn't
    // just bypass error handling and the base URL — its writes are rejected outright, and the
    // failure looks like a server bug rather than a missing header. Nothing else enforces that,
    // so the rule does.
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message:
            "Call the API through src/lib/api.ts instead. It sets the X-Requested-With header the backend requires on writes, resolves the /api base URL, and turns problem+json into ApiError. If you genuinely need a non-JSON response, disable this rule on the line with a reason.",
        },
      ],
    },
  },

  {
    // The module that owns the one real `fetch` call.
    files: ["src/lib/api.ts"],
    rules: {
      "no-restricted-globals": "off",
    },
  },

  {
    // Vendored shadcn/ui primitives (see src/DESIGN.md section 3) are not hand-edited, and they
    // write `import * as React from "react"` even where only React's types are used. The rule
    // consistent-type-imports reports that, which would otherwise force edits to
    // files a `shadcn add` update overwrites.
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "off",
    },
  },
];
