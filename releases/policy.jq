# Input is the registry's components object unless otherwise indicated.
def require($ok; $why): if $ok then . else error($why) end;

def acyclic:
  if length == 0 then .
  else keys as $remaining
    | with_entries(select(any(.value.depends[]; . as $d | $remaining | index($d))))
    | require(length < ($remaining|length); "cyclic dependencies")
    | acyclic
  end;

# Map a family member back to its previous Git path. This is also the
# identity used to compare registries across a move, never a package copy.
def previous:
  if . == "pkg/glass/glass" then "pkg/glass"
  elif startswith("pkg/glass/examples/") then sub("^pkg/glass/examples/";"apps/")
  elif startswith("pkg/glass/tests/") then ltrimstr("pkg/glass/")
  elif startswith("pkg/updater/apps/") or startswith("pkg/updater/tests/") then ltrimstr("pkg/")
  elif startswith("pkg/updater/") then "updater/pkg/"+ltrimstr("pkg/updater/")
  elif startswith("pkg/web/") then "pkg/"+ltrimstr("pkg/web/")
  elif startswith("pkg/worker/examples/") then "workers/"+ltrimstr("pkg/worker/")
  elif startswith("pkg/worker/") then "workers/pkg/"+ltrimstr("pkg/worker/")
  else . end;

def valid_member($owner):
  if startswith("pkg/glass/") then $owner=="glass" and test("\\Apkg/glass/(glass|(examples|tests)/[a-z][a-z0-9_-]*)\\z")
  elif startswith("pkg/updater/") then $owner=="updater" and test("\\Apkg/updater/(updater|updatehelper|macarchive|macidentity|macprocess|apps/update-helper|tests/updater_consumer)\\z")
  elif startswith("pkg/web/") then ($owner=="router" or $owner=="web_sys") and .=="pkg/web/"+$owner
  elif startswith("pkg/worker/") then $owner=="workers" and test("\\Apkg/worker/(worker|worker_build|examples/[a-z][a-z0-9_-]*)\\z")
  elif startswith("workers/") then $owner=="workers" and test("\\Aworkers/(pkg|examples)/[a-z][a-z0-9_-]*\\z")
  elif $owner=="workers" or .=="pkg/worker" or .=="pkg/updater" or .=="pkg/web" then false
  else (startswith("updater/")|not or $owner=="updater") and
    test("\\A(updater/)?(pkg|apps|tests)/(?!\\.{1,2}\\z)[A-Za-z0-9_.-]+\\z") end;

def registry:
  require(keys == ["baseline","components"] and .baseline == "v0.1.0"; "invalid baseline or registry")
  | .components
  | require(type == "object" and length > 0; "empty registry")
  | keys as $names
  | require(all(to_entries[];
      .key as $owner |
      (.key | test("\\A[a-z][a-z0-9_-]*\\z")) and
      (.value |
        (keys - ["paths","depends","inherits"] == []) and
        (if has("inherits") then (.inherits|type == "boolean") else true end) and
        (.paths | type == "array" and length > 0 and
          all(.[]; valid_member($owner)) and
          (map(.==previous)|unique|length)==1) and
        (.depends | type == "array" and length == (unique|length) and (. - $names == []))
      )); "invalid component or dependency")
  | require([.[].paths[]] | length == (unique|length); "overlapping ownership")
  | require([.[].paths[]|previous] | length == (unique|length); "duplicate historical member")
  | require((has("router")|not) or .router.depends==["web_sys"]; "router must review web_sys")
  | require((has("workers")|not) or (.workers.depends|sort)==["router","web_sys"];
      "workers must review router and web_sys")
  | require(all(to_entries[] | select(.key=="glass" or .key=="updater" or .key=="web_sys");
      .value.depends==[]); "independent component has release dependencies")
  | . as $units | acyclic | $units;

def retired: ["pkg/updater","pkg/updatehelper","pkg/macarchive","pkg/macidentity",
              "pkg/macprocess","apps/update-helper","tests/updater_consumer"];

# Diffs include deleted paths, and the planner reads history before the move.
def members:
  [to_entries[] | .key as $name | .value.paths[] | {key:.,value:$name}] | from_entries;

def owners:
  members | . + (with_entries(.key |= previous))
  | reduce retired[] as $path (.;
      if .["updater/"+$path]=="updater" then
        require(has($path)|not; "duplicate legacy Updater path")
        | .[$path]="updater"
      else . end);

def expand($units):
  . as $seen
  | (. + [$units|to_entries[]|select(any(.value.depends[]; . as $d | $seen | index($d)))|.key] | unique)
  | if . == $seen then . else expand($units) end;

def classify_paths($paths; $live):
  . as $units | (if $live then members else owners end) as $map
  | reduce $paths[] as $p ({direct:[], review:[]};
      ($p|split("/")) as $parts
      | $parts[:2] as $family
      | if $live and $parts[-1]=="package.blood" then
          require(($map|has($parts[:-1]|join("/"))) or
                  ($p=="workers/bench/pilot/package.blood" and ($map|has("workers/pkg/worker"))) or
                  ($p=="pkg/worker/bench/pilot/package.blood" and ($map|has("pkg/worker/worker")));
                  "unregistered manifest: \($p)")
        else . end
      | ($map[$parts[:4]|join("/")] // $map[$parts[:3]|join("/")] // $map[$family|join("/")]) as $owner
      | if $p=="pkg/CHANGELOG.md" then .review += ["glass","updater"]
        elif $parts[0]=="pkg" and ($parts[1]=="updater" or $parts[1]=="glass") and $parts[2]=="releases" then
          require(($parts|length)==4 and ($parts[3]=="version.txt" or $parts[3]=="CHANGELOG.md");
            "unknown family release path: \($p)")
          | .review += [$parts[1]]
        elif $owner then .direct += [$owner]
        elif $family==["pkg","worker"] and ($map|has("pkg/worker/worker")) and
             (["tests","bench","fixtures","tools","docs"]|index($parts[2])!=null or ($parts|length)==3) then .direct += ["workers"]
        elif $family==["pkg","web"] and ($map|has("pkg/web/web_sys")) and
             (["tools","wpt","bench","README.md"]|index($parts[2])!=null) then .review += ["web_sys"]
        elif $parts[0]=="pkg" and ($parts[1]=="updater" or $parts[1]=="glass") and
             $parts[2]=="README.md" and ($parts|length)==3 then .direct += [$parts[1]]
        elif $parts[0]=="workers" and ($map|has("workers/pkg/worker")) and
             $parts[1]!="pkg" and $parts[1]!="examples" then .direct += ["workers"]
        elif $parts[:2]==["updater","releases"] then
          require(($parts|length)==3 and ($parts[2]=="version.txt" or $parts[2]=="CHANGELOG.md");
            "unknown Updater release path: \($p)")
          | .review += ["updater"]
        elif $parts[0]=="pkg" or $parts[0]=="updater" or $parts[0]=="apps" or $parts[0]=="workers" or
             ($parts[0]=="tests" and ($parts|length)>2)
        then error("unowned workspace path: \($p)")
        elif $parts[0]=="releases" and ($parts|length)>2 then
          require(($units|has($parts[1])) and ($parts|length)==3 and
            ($parts[2]=="version.txt" or $parts[2]=="CHANGELOG.md"); "unknown release path: \($p)")
          | .review += [$parts[1]]
        else .review = ($units|keys) end)
  | .direct |= unique | .review = ((.direct+.review)|unique|expand($units));

def classify($paths): classify_paths($paths; false);

def severity:
  . as $msg | split("\n")[0]
  | if test("^[a-z]+(\\([^)]*\\))?!?: .+") then
      if test("^[a-z]+(\\([^)]*\\))?!: ") or ($msg|test("(\\A|\\n)BREAKING[ -]CHANGE: .+")) then 3
      elif test("^feat\\b") then 2 elif test("^(fix|perf)\\b") then 1 else 0 end
    else 0 end;

def version: test("\\A(0|[1-9][0-9]*)(\\.(0|[1-9][0-9]*)){2}\\z");

# Increment digits as text so large components cannot round through a double.
def inc:
  if . == "" then "1" elif endswith("9") then (.[0:-1]|inc)+"0"
  else .[0:-1]+(.[-1:]|tonumber+1|tostring) end;

def advance($level):
  require(version; "invalid version") | split(".") as [$a,$b,$c]
  | if $level==3 and $a!="0" then ($a|inc)+".0.0"
    elif $level>=2 or .=="0.0.0" then $a+"."+($b|inc)+".0"
    else $a+"."+$b+"."+($c|inc) end;

def manifest($old;$new):
  "(?:\\A|\\n)Package \\{\\n    name: \"[^\"\\n]+\"\\n" as $header
  | require(test($header); "expected package header")
  | [scan("(?:\\A|\\n)    version: \"([^\"]+)\"\\n") | .[0]] as $v
  | require(([scan("\\bversion\\s*:")]|length) == ($v|length) and ($v|length)<=1; "ambiguous package version")
  | if $v==[] then
      require($old=="0.0.0" or $old=="0.1.0"; "missing explicit package version")
      | sub("(?<header>"+$header+")"; "\(.header)    version: \"\($new)\"\n")
    else require($v==[$old]; "expected package version \($old)")
      | sub("(?<prefix>\\A|\\n)    version: \"[^\"]+\"\\n"; "\(.prefix)    version: \"\($new)\"\n") end;
