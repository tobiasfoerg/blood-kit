"""Offline policy tests. Run from the repository root with python3 -B."""

import os
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import checks


SHA, BASE = "a" * 40, "b" * 40
GUIDE = "M\0pkg/glass/README.md\0"
WORKFLOW = Path(".github/workflows/checks.yml").read_text()
APPS = {
    "apps/glass-starter/",
    "apps/glass-showcase/",
    "apps/update-helper/",
    "apps/settings-mock/",
}


class Workflow(unittest.TestCase):
    def test_only_new_pr_events_can_share_a_group(self):
        # Pin the predicate and both keys to the workflow before modeling them.
        predicate = (
            "github.event_name == 'pull_request' && github.event.pull_request.number > 0 "
            "&& github.run_attempt == '1'"
        )
        block = WORKFLOW.split("\nconcurrency:\n")[1].split("\n\n")[0]
        self.assertEqual(
            " ".join(block.split()),
            "group: >- ${{ github.workflow }}-${{ "
            + predicate
            + " && format('pr-{0}', github.event.pull_request.number) || "
            "format('run-{0}-{1}', github.run_id, github.run_attempt) }} "
            "cancel-in-progress: ${{ " + predicate + " }}",
        )

        def group(event, run, number=0, attempt=1, workflow="Bloods checks"):
            supersede = event == "pull_request" and number > 0 and attempt == 1
            key = f"pr-{number}" if supersede else f"run-{run}-{attempt}"
            return (workflow, key), supersede

        pr = group("pull_request", 1, 7)
        self.assertTrue(pr[1])
        self.assertEqual(pr, group("pull_request", 2, 7))
        self.assertNotEqual(pr[0], group("pull_request", 3, 8)[0])
        self.assertNotEqual(pr[0], group("pull_request", 4, 7, workflow="Other")[0])
        # Distinct keys protect pending jobs as well as running ones.
        separate = [group("pull_request", 1, 7, 2), group("pull_request", 5)]
        for i, event in enumerate(("push", "schedule", "release", "workflow_dispatch")):
            separate.extend(group(event, 10 + i * 3 + j, 7) for j in range(3))
        separate.append(group("push", 10, 7, 2))
        self.assertFalse(any(cancel for key, cancel in separate))
        self.assertEqual(len({key for key, _ in separate + [pr]}), len(separate) + 1)

    def test_read_only_required_check(self):
        for text in (
            "name: Bloods checks\n",
            "push:\n    branches: [main]",
            "pull_request:\n    branches: [main]",
            "schedule:\n    - cron:",
            "jobs:\n  bloods:",
            "permissions:\n  contents: read",
            "ref: ${{ github.sha }}",
            "fetch-depth: 0",
            "persist-credentials: false",
            "github.event.pull_request.base.sha || github.event.before",
            "run: python3 -B ci/checks.py ci",
            "if: failure()",
            "GITHUB_STEP_SUMMARY",
        ):
            self.assertIn(text, WORKFLOW)
        for text in (
            "pull_request_target",
            "secrets.",
            ": write",
            "continue-on-error",
            "paths:",
            "paths-ignore:",
            "tags:",
            "workflow_run",
        ):
            self.assertNotIn(text, WORKFLOW)
        self.assertRegex(WORKFLOW, r"actions/checkout@[a-f0-9]{40}\s")
        self.assertIn("shasum -a 256 -c -", WORKFLOW)


class Selection(unittest.TestCase):
    def test_examples_only(self):
        self.assertEqual(
            set(checks.EXAMPLES), (APPS - {"apps/settings-mock/"}) | {"tests/"}
        )
        for path in checks.EXAMPLE_FILES:
            with (
                self.subTest(path=path),
                patch.object(checks, "app_directories", return_value=APPS),
                patch.object(checks, "git", return_value=GUIDE + f"M\0{path}\0") as git,
            ):
                self.assertEqual(
                    checks.app_targets("pull_request", BASE), checks.EXAMPLES
                )
                git.assert_called_once_with(
                    "diff", "--no-renames", "--name-status", "-z", BASE, "HEAD"
                )
        with (
            patch.object(checks, "git", return_value=GUIDE),
            patch.object(checks, "app_directories", return_value=APPS | {"apps/new/"}),
        ):
            self.assertEqual(checks.app_targets("pull_request", BASE), checks.FULL)

    def test_mixed_sensitive_and_uncertain_are_full(self):
        for path in (
            "package.lock",
            "workspace.blood",
            "pkg/glass/macos.blood",
            "pkg/updater/client.blood",
            "apps/glass-starter/package.blood",
            "apps/settings-mock/main.blood",
            "apps/update-helper/main.blood",
            "tests/git-consumers.sh",
            "tests/glass_subscription/fixture_mac.m",
            "releases/components.json",
            ".github/workflows/checks.yml",
            "ci/checks.py",
            "pkg/glass/README.md\nother",
        ):
            with (
                self.subTest(path=path),
                patch.object(checks, "git", return_value=GUIDE + f"M\0{path}\0"),
            ):
                self.assertEqual(checks.app_targets("pull_request", BASE), checks.FULL)
        for diff in (
            "",
            "M\0",
            GUIDE[:-1],
            "D" + GUIDE[1:],
            "A" + GUIDE[1:],
            "R100\0old\0new\0",
        ):
            with (
                self.subTest(diff=diff),
                patch.object(checks, "git", return_value=diff),
            ):
                self.assertEqual(checks.app_targets("pull_request", BASE), checks.FULL)
        for error in (subprocess.CalledProcessError(1, "git"), UnicodeError()):
            with patch.object(checks, "git", side_effect=error):
                self.assertEqual(checks.app_targets("pull_request", BASE), checks.FULL)


class Verification(unittest.TestCase):
    def exercise(self, event, fail=None):
        self.rows, self.commands = [], []

        def command(args, *, check):
            self.assertTrue(check)
            self.commands.append(args)
            if fail and fail in args:
                raise subprocess.CalledProcessError(37, args)

        # Don't run a child workflow or append the simulated results to CI.
        with (
            TemporaryDirectory() as tmp,
            patch("builtins.print"),
            patch.object(checks, "report", self.rows.append),
            patch.object(checks, "clean") as clean,
            patch.object(checks, "release_base", return_value=BASE),
            patch.object(checks, "git", return_value=GUIDE),
            patch.object(checks, "app_directories", return_value=APPS),
            patch.object(
                subprocess, "check_output", return_value=b"blood 0.0.25 (test)"
            ),
            patch.object(subprocess, "run", command),
        ):
            checks.verify(
                event,
                SHA,
                BASE if event in ("pull_request", "push") else "",
                Path(tmp),
                ("updater", "0.2.0"),
            )
            self.assertEqual([call.args for call in clean.call_args_list], [(SHA,)] * 3)

    def test_tiers_keep_mandatory_checks(self):
        for event in ("pull_request", "push", "schedule", "release"):
            with self.subTest(event=event):
                self.exercise(event)
                commands = self.commands
                planner = ("python3", "-B", "releases/bloods.py")
                self.assertIn(("python3", "-B", "releases/test_bloods.py"), commands)
                self.assertIn((*planner, "preview"), commands)
                self.assertEqual(
                    (*planner, "check", BASE) in commands, event != "schedule"
                )
                self.assertIn(("blood", "pkg", "fetch"), commands)
                blood = ("blood", "--frozen")
                self.assertIn((*blood, "pkg", "lock"), commands)
                self.assertIn((*blood, "check"), commands)
                self.assertIn((*blood, "lint"), commands)
                self.assertIn((*blood, "test", "--slowest", "5"), commands)
                native = ("--engine", "native", "--release", "--slowest", "5")
                self.assertIn((*blood, "test", "pkg/", *native), commands)
                apps = (
                    checks.EXAMPLES if event == "pull_request" else ("apps/", "tests/")
                )
                self.assertIn((*blood, "test", *apps, *native), commands)
                self.assertEqual(
                    any("--seeds" in c for c in commands), event != "pull_request"
                )
                for entry in (
                    "update_helper.main",
                    "settings_mock.main",
                    "glass_starter.main",
                    "glass_showcase.main",
                    "consumer.main",
                ):
                    self.assertTrue(
                        any(c[:2] == blood and entry in c for c in commands)
                    )
                self.assertIn(("sh", "tests/git-consumers.sh"), commands)
                self.assertEqual(
                    commands[-1],
                    ("git", "diff", "--exit-code", "HEAD", "--", "package.lock"),
                )
                self.assertTrue(any(SHA in row for row in self.rows))
                if event == "release":
                    self.assertTrue(
                        any("updater-v0.2.0 · all apps" in row for row in self.rows)
                    )

    def test_a_missing_diff_base_cannot_bypass_the_planner(self):
        with (
            patch("builtins.print"),
            patch.object(checks, "report"),
            patch.object(checks, "clean"),
            patch.object(checks, "run") as run,
        ):
            for event, base in (
                ("push", "0" * 40),
                ("pull_request", ""),
                ("push", "main"),
            ):
                with self.assertRaisesRegex(ValueError, "invalid base"):
                    checks.verify(event, SHA, base, None)
            run.assert_not_called()

    def test_failure_is_timed_and_stops_the_run(self):
        for fail in (
            "releases/bloods.py",
            "lock",
            "lint",
            "pkg/",
            "--seeds",
            "tests/git-consumers.sh",
            "package.lock",
        ):
            with (
                self.subTest(fail=fail),
                self.assertRaises(subprocess.CalledProcessError) as caught,
            ):
                self.exercise("push", fail)
            self.assertEqual(caught.exception.returncode, 37)
            self.assertIn(fail, self.commands[-1])
            self.assertRegex(self.rows[-1], r"\| \d+\.\d\d \| failed \(exit 37\) \|$")

    def test_clean_at_requested_sha(self):
        for status in (" M file", "M  file", "?? new", "!! target/old"):
            with (
                patch.object(checks, "git", side_effect=["", SHA, status]),
                self.assertRaisesRegex(ValueError, "fresh checkout"),
            ):
                checks.clean(SHA)
        with (
            patch.object(checks, "git", side_effect=["", BASE]),
            self.assertRaisesRegex(ValueError, "wrong checkout"),
        ):
            checks.clean(SHA)
        with self.assertRaisesRegex(ValueError, "full SHA"):
            checks.clean("abc")

    def test_only_a_detached_component_proposal_on_main(self):
        responses = [
            "HEAD",
            "https://github.com/tobiasfoerg/bloods.git",
            SHA,
            BASE,
            "releases/components.json",
            "releases/updater/version.txt\0",
        ]
        with patch.object(Path, "read_text", return_value="0.2.0\n"):
            with patch.object(checks, "git", side_effect=responses) as git:
                self.assertEqual(checks.release_base("updater", "0.2.0", SHA), BASE)
                git.assert_any_call(
                    "rev-list", "--first-parent", "refs/remotes/origin/main"
                )
            for i, bad in (
                (0, "main"),
                (1, "fork"),
                (2, BASE),
                (4, ""),
                (5, "releases/glass/version.txt\0"),
            ):
                answers = responses.copy()
                answers[i] = bad
                with (
                    patch.object(checks, "git", side_effect=answers),
                    self.assertRaises(ValueError),
                ):
                    checks.release_base("updater", "0.2.0", SHA)
            with (
                patch.object(checks, "git", side_effect=responses),
                self.assertRaises(ValueError),
            ):
                checks.release_base("updater", "0.2.1", SHA)

    def test_release_ignores_pr_context_and_shared_caches(self):
        with (
            patch.dict(
                os.environ,
                GITHUB_EVENT_NAME="pull_request",
                BLOOD_DB="old",
                BLOOD_PKG_ALLOW_LOCAL="1",
            ),
            patch.object(checks, "verify") as verify,
        ):
            checks.main(["release", "updater", "0.2.0", SHA])
            event, sha, base, out, candidate = verify.call_args.args
            self.assertEqual(
                (event, sha, base, candidate),
                ("release", SHA, "", ["updater", "0.2.0"]),
            )
            self.assertEqual(os.environ["BLOOD_CACHE_DIR"], str(out / "cache"))
            self.assertEqual(os.environ["BLOOD_NO_VERDICT_CACHE"], "1")
            self.assertNotIn("BLOOD_DB", os.environ)
            self.assertNotIn("BLOOD_PKG_ALLOW_LOCAL", os.environ)


if __name__ == "__main__":
    unittest.main(verbosity=2)
