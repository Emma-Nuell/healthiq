# 0001. Node and TypeScript baseline

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner approved M1 as proposed
- Requirements — SYS-01, SUB-01

Keep the existing React/Vite app and Node 22 line. Use strict TypeScript for the active Express application. Node's built-in type stripping and watch mode run source files during development. `tsc` checks types and emits JavaScript for the start command. The frontend and backend keep separate package manifests and lockfiles.

Keeping checked JavaScript would let the backend transition in smaller steps and would defer a shared TypeScript baseline. A separate TypeScript runner would support more syntax at runtime and add a dependency. Source files use erasable TypeScript and explicit relative extensions, rewritten at build time. Verify the frontend and backend type checks, builds, and independent start commands. [Node.js TypeScript documentation](https://nodejs.org/download/release/latest-jod/docs/api/typescript.html), [TypeScript relative extension rewriting](https://www.typescriptlang.org/tsconfig/rewriteRelativeImportExtensions.html)
