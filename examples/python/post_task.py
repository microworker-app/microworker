"""Post a task, then follow its proofs. Python 3.9+.

    pip install microworker
    MW_KEY=mwk_… python post_task.py            # a dry run: nothing is created or charged
    MW_KEY=mwk_… python post_task.py --live     # creates the task and pays for it from your balance
"""
import os
import sys

from microworker import Microworker, MicroworkerError

mw = Microworker(os.environ["MW_KEY"])
task = {
    "title": "Screenshot our home page",
    "instructions": "1. Open https://example.com\n2. Screenshot it",
    "proofs": [{"type": "screenshot", "note": "Our home page"}],
    "reward_minor": 5,  # cents per worker
    "slots_total": 20,  # how many workers
    "fund": True,  # create and pay in one call
}

try:
    check = mw.create_task({**task, "dry_run": True})
    print(f"It would cost ${check['charge_minor'] / 100:.2f} (review: {check['review']}).")
    if "--live" not in sys.argv:
        sys.exit(0)
    created = mw.create_task(task)
    print(f"Task #{created['id']} is live: https://microworker.app/tasks/{created['id']}")
    for proof in mw.iterate_submissions(task_id=created["id"]):
        print(proof["id"], proof["status"], proof.get("check_status"))
except MicroworkerError as e:
    print(e.code, e.api_message, e.request_id, file=sys.stderr)
