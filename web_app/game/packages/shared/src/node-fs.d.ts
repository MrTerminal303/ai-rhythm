// ponytail: no @types/node in @airhythm/shared — script-context shim so the
// T27 bots evidence writer typechecks. Same pattern as
// packages/chartgen/src/node-fs.d.ts (T17 precedent: add no dep for the test
// build). Upgrade path: replace with `"@types/node"` devDep when a later task
// allows.
declare module "node:fs" {
  export function writeFileSync(path: string, data: string): void;
  export function mkdirSync(path: string, options: { recursive: true }): void;
  export function existsSync(path: string): boolean;
}
declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}
declare module "node:path" {
  export function dirname(p: string): string;
  export function resolve(...segments: string[]): string;
  export function join(...segments: string[]): string;
}
