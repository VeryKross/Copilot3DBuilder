"""JSON-lines worker: one request per stdin line, one response per stdout line."""
import json
import os
import sys
import traceback


def main():
    # Keep the protocol on a private handle so prints from FreeCAD or a design can't corrupt it.
    channel = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)
    sys.stdin.reconfigure(encoding="utf-8")

    import build
    import guide
    import handoff
    import memory
    import verify

    def convert(**args):
        import variables          # swaps modules while it works, so only a worker of its own is asked for this
        return variables.convert(**args)

    ops = {"build": build.build, "check": build.check, "export": build.export, "parts": build.list_parts, "stress": build.stress_test, "guide": guide.write, "hand_over": handoff.hand_over,
           "variables": convert, "try_sizes": verify.try_sizes}
    channel.write(json.dumps({"ready": True}) + "\n")
    channel.flush()

    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        res = {"id": req["id"]}
        try:
            res["result"] = ops[req["op"]](**req["args"])
        except Exception as exc:
            res["error"] = f"{type(exc).__name__}: {exc}"
            res["trace"] = traceback.format_exc()
            res["memory"] = memory.short(exc)
        channel.write(json.dumps(res) + "\n")
        channel.flush()
