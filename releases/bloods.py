"""Source-only component proposals. Run from the repository root with full history."""

import json
import re
import subprocess
import sys
from pathlib import Path


REGISTRY = "releases/components.json"
BASELINE = "v0.1.0"
BASELINE_COMMIT = "a2f8071a95277f6ac1980466dde940b630911c05"
VERSION = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", *args]).decode()


def files(name):
    return f"releases/{name}/version.txt", f"releases/{name}/CHANGELOG.md"


def parse_registry(text):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, f"duplicate registry key: {key}")
            result[key] = value
        return result

    config = json.loads(text, object_pairs_hook=unique)
    require(
        isinstance(config, dict) and set(config) == {"baseline", "components"},
        "expected baseline and components",
    )
    require(config["baseline"] == BASELINE, "invalid baseline")
    ownership(config["components"])
    return config


def ownership(units):
    require(isinstance(units, dict) and units, "expected a nonempty component registry")
    owners = {}
    for name, unit in units.items():
        require(re.fullmatch(r"[a-z][a-z0-9-]*", name), f"invalid component: {name}")
        require(
            isinstance(unit, dict)
            and set(unit) <= {"paths", "depends", "inherits"}
            and isinstance(unit.get("paths"), list)
            and unit["paths"]
            and all(isinstance(p, str) for p in unit["paths"])
            and isinstance(unit.get("depends"), list)
            and all(isinstance(dep, str) for dep in unit["depends"])
            and len(unit["depends"]) == len(set(unit["depends"]))
            and isinstance(unit.get("inherits", False), bool),
            f"invalid entry: {name}",
        )
        for path in unit["paths"]:
            require(
                path not in owners,
                f"overlapping ownership: {path} ({owners.get(path)}, {name})",
            )
            require(
                re.fullmatch(r"(pkg|apps|tests)/[a-zA-Z0-9_.-]+", path)
                and path.split("/")[1] not in (".", ".."),
                f"expected one whole workspace member: {path}",
            )
            owners[path] = name
        require(set(unit["depends"]) <= units.keys(), f"unknown dependency of {name}")
    todo = set(units)
    while todo:
        ready = {n for n in todo if todo.isdisjoint(units[n]["depends"])}
        require(ready, f"cyclic dependencies: {sorted(todo)}")
        todo -= ready
    return owners


def manifest(text, current, new):
    """Require the standard top-level name/version fields; never rewrite a Dep."""
    header = re.search(r'^Package \{\n    name: "[^"\n]+"\n', text, re.M)
    require(header, "expected Package followed by a name on its own line")
    field = re.findall(r'(?m)^    version: "([^"]+)"\n', text)
    require(
        len(field) == len(re.findall(r"\bversion\s*:", text)) <= 1,
        "ambiguous package version",
    )
    if field:
        require(
            field == [current], f"expected package version {current}, found {field}"
        )
        return text.replace(f'    version: "{current}"', f'    version: "{new}"', 1)
    require(
        current in ("0.0.0", "0.1.0"), f"missing explicit package version {current}"
    )
    return text[: header.end()] + f'    version: "{new}"\n' + text[header.end() :]


def validate_members(units):
    for member, name in ownership(units).items():
        path = Path(member, "package.blood")
        require(
            path.is_file() and not path.is_symlink(),
            f"missing workspace member: {member}",
        )
        version_file = Path(files(name)[0])
        version = version_file.read_text().strip() if version_file.exists() else "0.0.0"
        manifest(path.read_text(), version, version)


def classify(units, paths):
    """Direct owners get notes. Dependents and shared inputs require review."""
    owners = ownership(units)
    direct, review = set(), set()
    for path in paths:
        parts = path.split("/")
        member = "/".join(parts[:2])
        if member in owners:
            direct.add(owners[member])
        elif parts[0] in ("pkg", "apps") or (parts[0] == "tests" and len(parts) > 2):
            raise ValueError(f"unowned workspace path: {path}")
        elif parts[0] == "releases" and len(parts) > 2:
            require(
                parts[1] in units and path in files(parts[1]),
                f"unknown release path: {path}",
            )
            review.add(parts[1])
        else:
            review.update(units)
    review.update(direct)
    while True:
        extra = {n for n in units if review.intersection(units[n]["depends"])} - review
        if not extra:
            return direct, review
        review.update(extra)


def severity(message):
    heading = message.splitlines()[0]
    match = re.match(r"^([a-z]+)(?:\([^)]*\))?(!)?: .+", heading)
    if not match:
        return 0
    if match[2] or re.search(r"^BREAKING[ -]CHANGE: .+", message, re.M):
        return 3
    return {"fix": 1, "perf": 1, "feat": 2}.get(match[1], 0)


def advance(version, level):
    require(re.fullmatch(VERSION, version), f"invalid version: {version}")
    major, minor, patch = map(int, version.split("."))
    if level == 3 and major:
        return f"{major + 1}.0.0"
    if level >= 2 or version == "0.0.0":
        return f"{major}.{minor + 1}.0"
    return f"{major}.{minor}.{patch + 1}"


def proposal(name, version, log, changes, members, read):
    level = max((severity(msg) for _, msg in changes), default=0)
    if not level:
        return {}
    new = advance(version, level)
    title = f"# {name}\n"
    notes = "".join(
        f"- {msg.splitlines()[0]} ({sha[:12]})\n"
        for sha, msg in changes
        if severity(msg)
    )
    vfile, changelog = files(name)
    edits = {
        vfile: new + "\n",
        changelog: f"{title}\n## {new}\n\n{notes}" + log[len(title) :],
    }
    for member in members:
        path = f"{member}/package.blood"
        edits[path] = manifest(read(path), version, new)
    return edits


def changes_since(units, start, end):
    changes = {name: [] for name in units}
    for sha in git("rev-list", "--first-parent", f"{start}..{end}").splitlines():
        paths = changed(sha + "^1", sha)
        direct, review = classify(units, paths)
        message = git("show", "-s", "--format=%B", sha)
        if review - direct and severity(message):
            print(
                f"Review shared/dependency change {sha[:12]}: {sorted(review - direct)}",
                file=sys.stderr,
            )
        for name in direct:
            changes[name].append((sha, message))
    return changes


def changed(base, head):
    return set(
        git("diff", "--no-renames", "--name-only", "-z", base, head).split("\0")
    ) - {""}


def read_at(ref, path):
    if not git("ls-tree", "--name-only", ref, "--", path):
        return ""
    return git("show", f"{ref}:{path}")


def plans(config, ref):
    units, baseline = config["components"], config["baseline"]
    require(
        git("rev-parse", "--is-shallow-repository").strip() == "false",
        "fetch full history and tags",
    )
    # A moved but still ancestral tag would silently shorten both histories.
    require(
        git("rev-parse", "--verify", f"refs/tags/{baseline}^{{commit}}").strip()
        == BASELINE_COMMIT,
        f"{baseline} does not point to the original shared release",
    )
    git("merge-base", "--is-ancestor", BASELINE_COMMIT, ref)
    result, windows = {}, {}
    for name, unit in units.items():
        vfile, changelog = files(name)
        version = read_at(ref, vfile).strip()
        log = read_at(ref, changelog)
        if not version and not log and not unit.get("inherits"):
            version, log = "0.0.0", f"# {name}\n"
        elif not version and not log and not read_at(ref, REGISTRY):
            # Preview the split before the first component files land.
            version, log = baseline[1:], f"# {name}\n"
        else:
            require(
                re.fullmatch(VERSION, version)
                and version != "0.0.0"
                and log.startswith(f"# {name}\n\n## {version}\n"),
                f"{name}: version and changelog disagree",
            )
        start = BASELINE_COMMIT
        if version == "0.0.0" or (unit.get("inherits") and "v" + version == baseline):
            require(
                not git("tag", "--list", f"{name}-v{version}").strip(),
                f"{name}: unexpected tag for inherited or unreleased version",
            )
        else:
            tag = f"{name}-v{version}"
            if not git("tag", "--list", tag).strip():
                print(f"{name}: pending separate approval for {tag}", file=sys.stderr)
                continue
            start = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").strip()
            git("merge-base", "--is-ancestor", start, ref)
            require(
                start
                == git(
                    "log", "-1", "--first-parent", "--format=%H", ref, "--", vfile
                ).strip(),
                f"{tag} does not point to the version commit",
            )
        if start not in windows:
            windows[start] = changes_since(units, start, ref)
        edits = proposal(
            name,
            version,
            log,
            windows[start][name],
            unit["paths"],
            lambda path: read_at(ref, path),
        )
        if edits:
            new = edits[vfile].strip()
            require(
                not git("tag", "--list", f"{name}-v{new}").strip(),
                f"{name}: tag already exists",
            )
            result[name] = edits
    return result


def verify_update(paths, expected, read):
    matches = [edits for edits in expected.values() if set(edits) == paths]
    require(
        len(matches) == 1,
        "release PR must contain exactly one component's proposed files",
    )
    for path, content in matches[0].items():
        require(read(path) == content, f"stale or unexpected release content: {path}")


def write_proposal(root, edits):
    for path, text in edits.items():
        dest = root / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text)


def main(args):
    config = parse_registry(Path(REGISTRY).read_text())
    units = config["components"]
    validate_members(units)
    paths = git("ls-files", "--cached", "--others", "--exclude-standard", "-z")
    classify(units, paths.rstrip("\0").split("\0"))
    command, *args = args or ["preview"]
    if command in ("check", "stage"):
        require(
            not git("status", "--porcelain"), "use a clean checkout with full history"
        )
    if command == "check":
        (base,) = args
        require(re.fullmatch(r"[a-f0-9]{40}", base), "expected a full base commit")
        git("merge-base", "--is-ancestor", base, "HEAD")
        paths = changed(base, "HEAD")
        direct, review = classify(units, paths)
        print("Owners:", sorted(direct), "Review:", sorted(review))
        require(
            paths.isdisjoint(
                {"version.txt", "CHANGELOG.md", ".release-please-manifest.json"}
            ),
            "legacy release metadata is frozen",
        )
        if not git("ls-tree", "--name-only", base, "--", REGISTRY):
            require(
                BASELINE == "v" + read_at(base, "version.txt").strip()
                and set(units) == {"glass", "updater"}
                and all(unit.get("inherits") for unit in units.values()),
                "wrong inherited version",
            )
            for name in units:
                ver, log = files(name)
                require(
                    read_at("HEAD", ver) == BASELINE[1:] + "\n"
                    and read_at("HEAD", log)
                    == (
                        f"# {name}\n\n## {BASELINE[1:]}\n\n"
                        f"Inherited from [the original {BASELINE} release](../../CHANGELOG.md).\n"
                    ),
                    f"unexpected bootstrap version: {name}",
                )
        elif any(p.startswith("releases/") and p.count("/") >= 2 for p in paths):
            verify_update(paths, plans(config, base), lambda p: read_at("HEAD", p))
        else:
            old = parse_registry(read_at(base, REGISTRY))
            require(
                ownership(old["components"]).items() <= ownership(units).items(),
                "moving or removing existing ownership requires a migration",
            )
            for name, unit in units.items():
                require(
                    unit.get("inherits", False)
                    == old["components"].get(name, {}).get("inherits", False),
                    f"inheritance is reserved for the original split: {name}",
                )
        return
    expected = plans(config, "HEAD")
    require(
        command in ("preview", "stage"),
        "use preview, stage NEW_DIRECTORY or check BASE",
    )
    if command == "stage":
        (directory,) = args
        root = Path(directory)
        root.mkdir()
    for name, edits in expected.items():
        ver, log = files(name)
        print(name, edits[ver].strip())
        if command == "stage":
            write_proposal(root / name, edits)
        else:
            print(edits[log].split("\n## ", 2)[1])


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f"release: {error}")
