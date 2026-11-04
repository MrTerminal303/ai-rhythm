// Platform-independent: passes the env var through spawn, not a shell prefix (cmd/PowerShell safe).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const r = spawnSync("pnpm", ["exec", "vitest", "run", "src/gen-pool.test.ts"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { ...process.env, UPDATE_POOL: "1" }, stdio: "inherit", shell: true,
});
process.exit(r.status ?? 1);
