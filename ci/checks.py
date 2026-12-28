"""Sequential checks for a clean checkout. No release or signing operations."""

import os
import re
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory


FULL = ("apps/", "tests/")
EXAMPLES = (
    "apps/glass-showcase/",
    "apps/glass-starter/",
    "apps/update-helper/",
    "tests/",
)
EXAMPLE_FILES = {
    "apps/glass-showcase/main.blood",
    "apps/glass-showcase/interaction_tests.blood",
    "apps/glass-starter/desktop.blood",
    "apps/glass-starter/main.blood",
    "apps/glass-starter/smoke.blood",
    "pkg/glass/README.md",
}


def git(*args):
    return subprocess.check_output(["git", *args]).decode().rstrip("\n")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def app_directories():
    return {str(p) + "/" for p in Path("apps").iterdir() if p.is_dir()}


def app_targets(event, base):
    # Only the second, optimized pass can be narrowed. Never filter the
    # workspace, packages, native fixtures, helper or external consumers.
    if event != "pull_request":
        return FULL
    try:
        diff = git("diff", "--no-renames", "--name-status", "-z", base, "HEAD")
        entries = diff.split("\0")
        if not diff or entries.pop() or len(entries) % 2:
            return FULL
        if (
            any(s != "M" for s in entries[::2])
            or not set(entries[1::2]) <= EXAMPLE_FILES
        ):
            return FULL
        if app_directories() == set(EXAMPLES[:-1]) | {"apps/settings-mock/"}:
            return EXAMPLES
    except (OSError, UnicodeError, subprocess.CalledProcessError):
        pass
    return FULL


def report(line):
    print(line, flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            print(line, file=summary)


@contextmanager
def suite(label):
    start = time.monotonic()
    result = "passed"
    print(f"::group::{label}", flush=True)
    try:
        yield
    except subprocess.CalledProcessError as error:
        result = f"failed (exit {error.returncode})"
        raise
    except Exception as error:
        result = f"failed ({type(error).__name__})"
        raise
    finally:
        print("::endgroup::", flush=True)
        report(f"| {label} | {time.monotonic() - start:.2f} | {result} |")


def run(label, *args):
    with suite(label):
        subprocess.run(args, check=True)


def frozen(label, *args):
    run(label, "blood", "--frozen", *args)


def clean(sha):
    require(re.fullmatch("[0-9a-f]{40}", sha), "expected a full SHA")
    require(not git("rev-parse", "--show-prefix"), "run from the checkout root")
    require(git("rev-parse", "--verify", "HEAD") == sha, "wrong checkout SHA")
    require(
        not git(
            "status", "--porcelain", "--ignored", "-uall", "--ignore-submodules=none"
        ),
        "use a fresh checkout with no staged, unstaged, untracked or ignored files",
    )


def release_base(component, version, sha):
    require(re.fullmatch("[a-z][a-z0-9-]*", component), "invalid component")
    require(re.fullmatch("[0-9]+[.][0-9]+[.][0-9]+", version), "invalid version")
    require(git("rev-parse", "--abbrev-ref", "HEAD") == "HEAD", "detach the candidate")
    require(
        git("remote", "get-url", "origin").removesuffix(".git")
        in (
            "https://github.com/tobiasfoerg/bloods",
            "git@github.com:tobiasfoerg/bloods",
        ),
        "use a fresh clone from the Bloods repository",
    )
    require(
        sha
        in git("rev-list", "--first-parent", "refs/remotes/origin/main").splitlines(),
        "candidate must be on the first-parent history of origin/main",
    )
    base = git("rev-parse", "--verify", "HEAD^1")
    require(
        git("ls-tree", "--name-only", base, "--", "releases/components.json"),
        "the initial split cannot be released",
    )
    record = f"releases/{component}/version.txt"
    require(
        record
        in git("diff", "--no-renames", "--name-only", "-z", base, sha).split("\0")
        and Path(record).read_text() == version + "\n",
        "candidate must record the requested component version",
    )
    return base


def verify(event, sha, base, out, candidate=None):
    report("## Bloods verification\n\n| Suite | Seconds | Result |\n|---|---:|---|")
    with suite("Checkout"):
        clean(sha)
        revision = event
        if event == "release":
            require(candidate, "use the release command with a component and version")
            component, version = candidate
            base = release_base(component, version, sha)
            revision = f"{component}-v{version}"
        else:
            require(event in ("push", "pull_request", "schedule"), "unknown event")
        if event != "schedule":
            require(
                re.fullmatch("[0-9a-f]{40}", base) and base != "0" * 40, "invalid base"
            )
    run("CI policy", "python3", "-B", "ci/test_checks.py")
    run("Planner tests", "python3", "-B", "releases/test_bloods.py")
    planner = ("python3", "-B", "releases/bloods.py")
    if event != "schedule":
        run("Ownership and proposal diff", *planner, "check", base)
    run("History and tag checks", *planner, "preview")
    targets = app_targets(event, base)
    coverage = "examples" if targets == EXAMPLES else "all apps"
    report(f"| {revision} · {coverage} | — | `{sha}` |")

    with suite("Blood 0.0.25 in root and members"):
        members = [
            p
            for root in ("pkg", "apps", "tests")
            for p in Path(root).iterdir()
            if p.is_dir()
        ]
        for directory in [Path("."), *sorted(members)]:
            active = subprocess.check_output(["blood", "--version"], cwd=directory)
            require(
                active.startswith(b"blood 0.0.25 "),
                f"wrong Blood version in {directory}",
            )
    run("Dependencies", "blood", "pkg", "fetch")
    with suite("Unchanged checkout after fetch"):
        clean(sha)
    frozen("Frozen lock", "pkg", "lock")
    frozen("Type check", "check")
    frozen("Lint", "lint")
    frozen("Entire workspace", "test", "--slowest", "5")
    native = ("--engine", "native", "--release", "--slowest", "5")
    frozen("Native packages", "test", "pkg/", *native)
    frozen("Native apps and fixtures", "test", *targets, *native)
    if event != "pull_request":
        frozen("Glass seeds 0–99", "test", "pkg/glass/", "--seeds", "0:100", *native)
    frozen("Helper build", "build", "update_helper.main", "-o", out / "BloodUpdater")
    frozen("Mock build", "build", "settings_mock.main", "-o", out / "SettingsMock")
    frozen("Starter smoke", "run", "glass_starter.main", "--", "--smoke")
    frozen("Showcase smoke", "run", "glass_showcase.main", "--", "--smoke")
    state = out / "state"
    state.mkdir(mode=0o700)
    frozen("Unsigned updater", "run", "consumer.main", "--", state)
    run("Git consumers, grants and helper isolation", "sh", "tests/git-consumers.sh")
    run("Lock integrity", "git", "diff", "--exit-code", "HEAD", "--", "package.lock")
    with suite("Final source and SHA"):
        clean(sha)


def main(args):
    os.environ["BLOOD_TOOLCHAIN_AUTO"] = "0"
    os.environ.pop("BLOOD_PKG_ALLOW_LOCAL", None)
    with TemporaryDirectory(prefix="bloods-checks-") as tmp:
        out = Path(tmp).resolve()
        if args == ["ci"]:
            verify(
                os.environ["GITHUB_EVENT_NAME"],
                os.environ["GITHUB_SHA"],
                os.environ.get("BASE", ""),
                out,
            )
        elif len(args) == 4 and args[0] == "release":
            require(
                Path.cwd() not in out.parents,
                "use a temp directory outside the checkout",
            )
            for override in (
                "BLOOD_DB",
                "BLOOD_OBJ_CACHE",
                "BLOOD_STD_STORE",
                "BLOOD_TOOLCHAIN",
                "BLOOD_DAEMON",
            ):
                os.environ.pop(override, None)
            os.environ["BLOOD_CACHE_DIR"] = str(out / "cache")
            os.environ["BLOOD_PKG_CACHE"] = str(out / "cache/v1/pkgs")
            os.environ["BLOOD_NO_VERDICT_CACHE"] = "1"
            verify("release", args[3], "", out, args[1:3])
        else:
            raise ValueError("use ci or release COMPONENT VERSION FULL_SHA")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except subprocess.CalledProcessError as failure:
        sys.exit(
            failure.returncode if failure.returncode > 0 else 128 - failure.returncode
        )
    except (ValueError, KeyError, OSError) as failure:
        sys.exit(f"verification failed: {failure}")
