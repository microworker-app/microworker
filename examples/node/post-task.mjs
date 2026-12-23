// Post a task, then follow its proofs. Node 18+.
//   npm install https://microworker.app/api-docs/sdk/microworker-1.0.0.tgz
//   MW_KEY=mwk_… node post-task.mjs            (a dry run: nothing is created or charged)
//   MW_KEY=mwk_… node post-task.mjs --live     (creates the task and pays for it from your balance)
import { Microworker, MicroworkerError } from 'microworker';

const mw = new Microworker({ apiKey: process.env.MW_KEY });
const live = process.argv.includes('--live');

const task = {
  title: 'Screenshot our home page',
  instructions: '1. Open https://example.com\n2. Screenshot it',
  proofs: [{ type: 'screenshot', note: 'Our home page' }],
  reward_minor: 5, // cents per worker
  slots_total: 20, // how many workers
  fund: true // create and pay in one call
};

try {
  const check = await mw.createTask({ ...task, dry_run: true });
  console.log(`It would cost $${(check.charge_minor / 100).toFixed(2)} (review: ${check.review}).`);
  if (!live) process.exit(0);

  const created = await mw.createTask(task);
  console.log(`Task #${created.id} is live: https://microworker.app/tasks/${created.id}`);
  for await (const proof of mw.iterateSubmissions({ task_id: created.id })) {
    console.log(proof.id, proof.status, proof.check_status);
  }
} catch (e) {
  if (e instanceof MicroworkerError) console.error(e.code, e.message, e.requestId);
  else throw e;
}
