"""A demo project card (efficiency plan, step T2): every part of the card protocol on
a counter kept in a JSON file next to this script.

Copy this file into a project's notes `scripts/` folder and add to its plugins.json:

    { "id": "demo", "label": "demo card",
      "card": { "status": ["python", "{data}/scripts/demo_card.py", "status"], "refresh": 10 },
      "actions": [
        { "id": "bump", "label": "bump",
          "preview": ["python", "{data}/scripts/demo_card.py", "bump", "--preview"],
          "run": ["python", "{data}/scripts/demo_card.py", "bump"] },
        { "id": "reset", "label": "reset", "run": ["python", "{data}/scripts/demo_card.py", "reset"] } ] }

- status: the counter, when it last changed, and a slow row with "--slow".
- bump --preview: the counter's before/after, refused once it reaches 5. Its plan is
  kept under WB_PREVIEW_ID; `state` is the file's hash.
- bump: runs the plan kept under WB_PREVIEW_ID, only while the file still has the
  hash the preview saw (WB_PREVIEW_STATE): a conditional write.
- Edit demo-state.json between a preview and its confirm to see the confirm refused.
"""

import hashlib
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "demo-state.json")
PLANS = os.path.join(HERE, ".demo-plans")
FULL = 5


def load():
    try:
        with open(STATE, "rb") as f:
            raw = f.read()
    except FileNotFoundError:
        raw = b'{"counter": 0, "changed": 0}'
    return json.loads(raw), hashlib.sha256(raw).hexdigest()[:16]


def save(data):
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, STATE)


def status(slow):
    if slow:
        time.sleep(120)
    data, _ = load()
    n = data["counter"]
    changed = time.strftime("%H:%M:%S", time.localtime(data["changed"])) if data["changed"] else "never"
    rows = [
        {"label": "counter", "value": n, "state": "warn" if n >= FULL else "ok"},
        {"label": "changed", "value": changed, "state": "info"},
        {"label": "checked", "value": time.strftime("%H:%M:%S"), "state": "info"},
    ]
    offer = ["reset"] if n >= FULL else ["bump", "reset"]
    print(json.dumps({"rows": rows, "offer": offer, "note": f"bump is refused at {FULL}"}))


def preview():
    data, digest = load()
    n = data["counter"]
    if n >= FULL:
        print(json.dumps({"refuse": f"the counter is full ({n})"}))
        return
    plan_id = os.environ.get("WB_PREVIEW_ID", "")
    if plan_id:
        os.makedirs(PLANS, exist_ok=True)
        with open(os.path.join(PLANS, plan_id + ".json"), "w", encoding="utf-8") as f:
            json.dump({"to": n + 1}, f)
    print(json.dumps({
        "changes": [{"label": "counter", "before": n, "after": n + 1}],
        "note": "written only if demo-state.json is unchanged",
        "state": digest,
    }))


def bump():
    plan_id = os.environ.get("WB_PREVIEW_ID")
    if not plan_id:
        sys.exit("no WB_PREVIEW_ID: bump runs only from a confirmed preview")
    with open(os.path.join(PLANS, plan_id + ".json"), encoding="utf-8") as f:
        plan = json.load(f)
    data, digest = load()
    if digest != os.environ.get("WB_PREVIEW_STATE"):
        sys.exit("demo-state.json changed since the preview; nothing written")
    save({"counter": plan["to"], "changed": time.time()})
    os.remove(os.path.join(PLANS, plan_id + ".json"))
    print(f"counter is now {plan['to']}")


def reset():
    save({"counter": 0, "changed": time.time()})
    print("counter is now 0")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "status":
        status("--slow" in sys.argv)
    elif cmd == "bump" and "--preview" in sys.argv:
        preview()
    elif cmd == "bump":
        bump()
    elif cmd == "reset":
        reset()
    else:
        sys.exit(f"unknown command {cmd}")
