"""Retry only a GitHub-hosted Mac allocation failure on the current main push."""

import os
import subprocess

from verified import JOBS, api, completed_verify_push

MAX_ATTEMPTS = 5
NO_RUNNER = "The job was not acquired by Runner of type hosted even after multiple attempts"


def unassigned_mac(number, attempt, commit):
    result = api(f"actions/runs/{number}/jobs?filter=latest")
    jobs = result["jobs"]
    if result["total_count"] != len(jobs) or len(jobs) != len(JOBS) or {job["name"] for job in jobs} != JOBS:
        return None
    for job in jobs:
        if (job["run_id"] != number or job["run_attempt"] != attempt or job["head_sha"] != commit
                or job["status"] != "completed" or (job["name"] != "macos" and job["conclusion"] != "success")):
            return None

    mac = next(job for job in jobs if job["name"] == "macos")
    if (mac["conclusion"] != "cancelled" or mac["runner_id"] != 0 or mac["runner_name"] != ""
            or mac["steps"] != [] or mac["labels"] != ["macos-15"]):
        return None

    # A manual cancellation can also leave zero steps. Require GitHub's precise failure annotation.
    annotations = api(f"check-runs/{mac['id']}/annotations?per_page=100")
    failures = [item["message"] for item in annotations if item["annotation_level"] == "failure"]
    return mac["id"] if len(annotations) < 100 and failures == [NO_RUNNER] else None


def retry(number, attempt, commit):
    if not 1 <= attempt < MAX_ATTEMPTS:
        print("Mac retry limit reached")
        return
    job = unassigned_mac(number, attempt, commit)
    if job is None:
        print("Verify did not fail solely because GitHub could not assign a Mac")
        return

    # Recheck the live attempt and branch just before the single job-specific POST.
    run = api(f"actions/runs/{number}")
    if (not completed_verify_push(run, commit) or run["id"] != number or run["run_attempt"] != attempt
            or run["conclusion"] != "failure" or api("git/ref/heads/main")["object"]["sha"] != commit):
        print("Verify run or main branch changed")
        return
    print(f"Retrying macos job {job} on {commit} (attempt {attempt + 1} of {MAX_ATTEMPTS})", flush=True)
    path = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/jobs/{job}/rerun"
    subprocess.run(["gh", "api", "--method", "POST", path], check=True, timeout=30)


if __name__ == "__main__":
    retry(int(os.environ["VERIFY_RUN_ID"]), int(os.environ["VERIFY_ATTEMPT"]), os.environ["GITHUB_SHA"])
