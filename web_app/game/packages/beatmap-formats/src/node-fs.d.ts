// ponytail: no @types/node (T14 adds no deps) — script-context shim so the
// test's fixture loader typechecks. Upgrade path: replace with
// `"@types/node": "26.6.4"` devDep (already pinned in apps/web) when allowed.
declare module "node:fs" {
  export function readFileSync(path: string | URL, encoding: string): string;
}

// W4 T2: gen-pool.mjs + gen-pool.ts run in Node (not the browser bundle), so
// their node:* imports need shims here too. Minimal surface — only what
// these two files use.
declare module "node:fs/promises" {
  export function readFile(path: string | URL, encoding: string): Promise<string>;
  export function writeFile(path: string | URL, data: string, encoding: string): Promise<void>;
}
declare module "node:path" {
  export function join(...segments: string[]): string;
}
declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}

declare namespace NodeJS {
  interface ProcessEnv {
    [key: string]: string | undefined;
  }
}
declare const process: { env: NodeJS.ProcessEnv };
