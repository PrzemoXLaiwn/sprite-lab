// Quadruped rig walk prototype. Does not call /api/animate.
//   npx tsx scripts/rig-walk-prototype.ts
//   npx tsx scripts/rig-walk-prototype.ts --fixture path.png --rig joints.json --out dir
import { main } from "../src/prototype/quadruped-rig/cli";

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
