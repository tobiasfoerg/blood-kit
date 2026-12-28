"""Offline contract tests. No Git writes, tags, or external services."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import bloods


class Releases(unittest.TestCase):
    def setUp(self):
        self.config = bloods.parse_registry(Path(bloods.REGISTRY).read_text())
        self.units = self.config["components"]
        self.tree = {}
        for name, unit in self.units.items():
            if unit.get("inherits"):
                version, log = bloods.files(name)
                self.tree[version] = "0.1.0\n"
                self.tree[log] = f"# {name}\n\n## 0.1.0\n\nInherited.\n"
            for path in unit["paths"]:
                self.tree[f"{path}/package.blood"] = (
                    'Package {\n    name: "sample"\n}\n'
                )

    def simulate(
        self, paths, message="fix: adjust layout", *, tags=None, shallow=False
    ):
        # Feed one first-parent change through the real proposal planner.
        refs = {bloods.BASELINE: bloods.BASELINE_COMMIT, **(tags or {})}

        def git(command, *args):
            if command == "rev-parse":
                if args[0] == "--is-shallow-repository":
                    return "true" if shallow else "false"
                return refs[args[1].split("/")[2].split("^")[0]]
            if command == "ls-tree":
                return args[-1] if args[-1] in self.tree else ""
            if command == "show":
                return (
                    message if args[0] == "-s" else self.tree[args[0].split(":", 1)[1]]
                )
            if command == "tag":
                return args[-1] if args[-1] in refs else ""
            if command == "log":
                return "version-commit"
            if command == "merge-base":
                return ""
            if command == "rev-list":
                return "123456789abcdef\n"
            if command == "diff":
                return "\0".join(paths) + "\0"
            raise AssertionError(command)

        with patch.object(bloods, "git", git):
            return bloods.plans(self.config, "HEAD")

    def test_every_registered_member(self):
        bloods.validate_members(self.units)
        for name, unit in self.units.items():
            with self.subTest(name=name), TemporaryDirectory() as tmp:
                plans = self.simulate([unit["paths"][0] + "/module.blood"])
                self.assertEqual(list(plans), [name])
                edits = plans[name]
                expected = "0.1.1" if unit.get("inherits") else "0.1.0"
                version, log = bloods.files(name)
                self.assertEqual(edits[version], expected + "\n")
                self.assertIn(f"## {expected}\n", edits[log])
                for member in unit["paths"]:
                    self.assertIn(
                        f'version: "{expected}"', edits[member + "/package.blood"]
                    )
                root = Path(tmp)
                bloods.write_proposal(root, edits)
                staged = {
                    str(p.relative_to(root)) for p in root.rglob("*") if p.is_file()
                }
                bloods.verify_update(
                    staged, plans, lambda path: (root / path).read_text()
                )
                for other in self.units.keys() - {name}:
                    self.assertTrue(staged.isdisjoint(bloods.files(other)))

    def test_helper_and_mixed(self):
        for path in [
            "apps/update-helper/main.blood",
            "pkg/updatehelper/process_mac.m",
            "pkg/macidentity/identity.blood",
            "pkg/macarchive/package.blood",
            "pkg/macprocess/module.blood",
        ]:
            self.assertEqual(list(self.simulate([path])), ["updater"])
        plans = self.simulate(
            ["pkg/glass/ui.blood", "pkg/updater/client.blood"], "feat!: new API"
        )
        self.assertEqual(set(plans), {"glass", "updater"})
        for name, edits in plans.items():
            self.assertEqual(edits[bloods.files(name)[0]], "0.2.0\n")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            bloods.verify_update(
                set(plans["glass"]) | set(plans["updater"]), plans, self.tree.get
            )
        with self.assertRaisesRegex(ValueError, "stale"):
            bloods.verify_update(set(plans["glass"]), plans, self.tree.get)

    def test_pending_component_does_not_block_another(self):
        v, log = bloods.files("glass")
        self.tree[v], self.tree[log] = "0.1.1\n", "# glass\n\n## 0.1.1\n"
        plans = self.simulate(["pkg/glass/control.blood", "pkg/updater/native.blood"])
        self.assertEqual(list(plans), ["updater"])

    def test_bad_history_stops_planning(self):
        with self.assertRaisesRegex(ValueError, "full history"):
            self.simulate([], shallow=True)
        with self.assertRaisesRegex(ValueError, "original shared release"):
            self.simulate([], tags={"v0.1.0": "another-ancestor"})
        with self.assertRaisesRegex(ValueError, "unexpected tag"):
            self.simulate([], tags={"glass-v0.1.0": "duplicate"})
        with self.assertRaisesRegex(ValueError, "already exists"):
            self.simulate(["pkg/glass/ui.blood"], tags={"glass-v0.1.1": "occupied"})

    def test_component_requires_its_version_commit(self):
        version, log = bloods.files("glass")
        self.tree[version], self.tree[log] = "0.1.1\n", "# glass\n\n## 0.1.1\n"
        for path in self.units["glass"]["paths"]:
            self.tree[path + "/package.blood"] = bloods.manifest(
                self.tree[path + "/package.blood"], "0.1.0", "0.1.1"
            )
        with self.assertRaisesRegex(ValueError, "version commit"):
            self.simulate([], tags={"glass-v0.1.1": "wrong-commit"})
        edits = self.simulate(
            ["pkg/glass/ui.blood"], tags={"glass-v0.1.1": "version-commit"}
        )
        self.assertEqual(edits["glass"][version], "0.1.2\n")

    def test_bootstrap_freezes_legacy_records(self):
        base = bloods.BASELINE_COMMIT
        paths = {bloods.REGISTRY}
        records = {"version.txt": "0.1.0\n"}
        initial = {n: unit for n, unit in self.units.items() if unit.get("inherits")}
        for name in initial:
            version, log = bloods.files(name)
            records[version] = "0.1.0\n"
            records[log] = (
                f"# {name}\n\n## 0.1.0\n\n"
                "Inherited from [the original v0.1.0 release](../../CHANGELOG.md).\n"
            )
            paths.update((version, log))

        def git(command, *args):
            if command in ("merge-base", "ls-tree", "status"):
                return ""
            if command in ("diff", "ls-files"):
                return "\0".join(paths) + "\0"
            raise AssertionError(command)

        with (
            patch.object(bloods, "git", git),
            patch.object(bloods, "read_at", lambda ref, path: records[path]),
            patch.object(
                bloods, "parse_registry", return_value={"components": initial}
            ),
        ):
            bloods.main(["check", base])
            for name in (
                "CHANGELOG.md",
                "version.txt",
                ".release-please-manifest.json",
            ):
                paths.add(name)
                with self.assertRaisesRegex(ValueError, "frozen"):
                    bloods.main(["check", base])
                paths.remove(name)
            records[bloods.files("updater")[0]] = "0.2.0\n"
            with self.assertRaisesRegex(ValueError, "unexpected bootstrap"):
                bloods.main(["check", base])

    def test_dirty_source_cannot_stage_or_validate_a_commit(self):
        def git(command, *args):
            if command == "ls-files":
                return "tests/updater_consumer/VECTORS.md\0"
            if command == "status":
                return " M pkg/updater/client.blood\n"
            raise AssertionError(command)

        with patch.object(bloods, "git", git):
            for args in (["stage", "unused"], ["check", bloods.BASELINE_COMMIT]):
                with self.assertRaisesRegex(ValueError, "clean checkout"):
                    bloods.main(args)

    def test_shared_and_transitive_review(self):
        for path in ["workspace.blood", "package.lock", ".github/workflows/checks.yml"]:
            self.assertEqual(
                bloods.classify(self.units, [path]), (set(), set(self.units))
            )
        self.assertEqual(self.simulate(["package.lock"]), {})
        # A fixed graph keeps hypothetical dependencies out of the actual registry.
        graph = {
            "core": {"paths": ["pkg/core"], "depends": []},
            "middle": {"paths": ["pkg/middle"], "depends": ["core"]},
            "leaf": {"paths": ["pkg/leaf"], "depends": ["middle"]},
            "unrelated": {"paths": ["pkg/unrelated"], "depends": []},
        }
        self.assertEqual(
            bloods.classify(graph, ["pkg/core/api.blood"]),
            ({"core"}, {"core", "middle", "leaf"}),
        )
        self.assertEqual(
            list(self.simulate(["pkg/glass/api.blood", "package.lock"])), ["glass"]
        )
        graph["core"]["depends"] = ["leaf"]
        with self.assertRaisesRegex(ValueError, "cyclic"):
            bloods.ownership(graph)

    def test_ownership_errors(self):
        graph = {"one": {"paths": ["pkg/one"], "depends": []}}
        with self.assertRaisesRegex(ValueError, "unowned.*pkg/forgotten"):
            bloods.classify(graph, ["pkg/forgotten/src.blood"])
        graph["two"] = {"paths": ["pkg/one"], "depends": []}
        with self.assertRaisesRegex(ValueError, "overlapping.*pkg/one"):
            bloods.ownership(graph)

    def test_duplicate_keys_at_every_level(self):
        unit = '{"paths":["pkg/one"],"depends":[]}'
        for data in [
            '{"baseline":"v0.1.0","components":{},"components":{}}',
            '{"baseline":"v0.1.0","components":{"one":'
            + unit
            + ',"one":'
            + unit
            + "}}",
            '{"baseline":"v0.1.0","components":{"one":{"paths":[],"paths":["pkg/one"],"depends":[]}}}',
        ]:
            with (
                self.subTest(data=data),
                self.assertRaisesRegex(ValueError, "duplicate registry key"),
            ):
                bloods.parse_registry(data)

    def test_invalid_registry(self):
        for data in ["", "{}", "null", "[]", '{"baseline":"v1","components":{}}']:
            with self.subTest(data=data), self.assertRaises(ValueError):
                bloods.parse_registry(data)
        for units in [
            {},
            [],
            None,
            {"one": None},
            {"one": {}},
            {"one": {"paths": [], "depends": []}},
            {"one": {"paths": "pkg/one", "depends": []}},
            {"one": {"paths": ["pkg/one"]}},
            {"one": {"paths": ["pkg/one"], "depends": ""}},
            {"one": {"paths": ["pkg/one"], "depends": {}}},
            {"one": {"paths": [None], "depends": []}},
            {"one": {"paths": ["pkg/one"], "depends": [[]]}},
            {"one": {"paths": ["pkg/one"], "depends": ["absent"]}},
            {"one": {"paths": ["pkg/one"], "depends": [], "inherits": 1}},
        ]:
            with self.subTest(units=units), self.assertRaises(ValueError):
                bloods.parse_registry(
                    json.dumps({"baseline": "v0.1.0", "components": units})
                )

    def test_version_policy(self):
        self.assertEqual(bloods.severity("chore(release): example-v0.1.1"), 0)
        self.assertEqual(
            bloods.severity("fix: example\n\nBREAKING CHANGE: remove field"), 3
        )
        self.assertEqual(bloods.advance("1.2.3", 3), "2.0.0")
        text = 'Package {\n    name: "example"\n    version: "0.2.0"\n}\n'
        self.assertIn('"0.2.1"', bloods.manifest(text, "0.2.0", "0.2.1"))
        with self.assertRaisesRegex(ValueError, "expected package version"):
            bloods.manifest(text, "0.1.0", "0.2.0")


if __name__ == "__main__":
    unittest.main(verbosity=2)
