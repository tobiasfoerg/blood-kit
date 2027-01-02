# Input is the registry's components object unless otherwise indicated.
def require($ok; $why): if $ok then . else error($why) end;

def acyclic:
  if length == 0 then .
  else keys as $remaining
    | with_entries(select(any(.value.depends[]; . as $d | $remaining | index($d))))
    | require(length < ($remaining|length); "cyclic dependencies")
    | acyclic
  end;

def registry:
  require(keys == ["baseline","components"] and .baseline == "v0.1.0"; "invalid baseline or registry")
  | .components
  | require(type == "object" and length > 0; "empty registry")
  | keys as $names
  | require(all(to_entries[];
      (.key | test("\\A[a-z][a-z0-9_-]*\\z")) and
      (.value |
        (keys - ["paths","depends","inherits"] == []) and
        (if has("inherits") then (.inherits|type == "boolean") else true end) and
        (.paths | type == "array" and length > 0 and
          all(.[]; test("\\A((updater/)?(pkg|apps|tests)|workers/(pkg|examples))/(?!\\.{1,2}\\z)[A-Za-z0-9_.-]+\\z"))) and
        (.depends | type == "array" and length == (unique|length) and (. - $names == []))
      )); "invalid component or dependency")
  | require([.[].paths[]] | length == (unique|length); "overlapping ownership")
  | require(all(to_entries[]; .key=="updater" or all(.value.paths[]; startswith("updater/")|not));
      "nested Updater packages must belong to updater")
  | require(all(to_entries[]; .key=="workers" or all(.value.paths[]; startswith("workers/")|not));
      "nested Workers packages must belong to workers")
  | require(all(to_entries[] | select(.key=="workers");
      all(.value.paths[]; startswith("workers/")));
      "Workers paths must belong to workers")
  | . as $units | acyclic | $units;

def retired: ["pkg/updater","pkg/updatehelper","pkg/macarchive","pkg/macidentity",
              "pkg/macprocess","apps/update-helper","tests/updater_consumer"];

# Diffs include deleted paths, and the planner reads history before the move.
def owners:
  [to_entries[] | .key as $name | .value.paths[] | {key:.,value:$name}] | from_entries
  | reduce retired[] as $path (.;
      if .["updater/"+$path]=="updater" then
        require(has($path)|not; "duplicate legacy Updater path")
        | .[$path]="updater"
      else . end);

def expand($units):
  . as $seen
  | (. + [$units|to_entries[]|select(any(.value.depends[]; . as $d | $seen | index($d)))|.key] | unique)
  | if . == $seen then . else expand($units) end;

def classify($paths):
  . as $units | owners as $map
  | reduce $paths[] as $p ({direct:[], review:[]};
      ($p|split("/")) as $parts
      | (if $parts[0]=="updater" or $parts[0]=="workers" then 3 else 2 end) as $depth
      | $map[$parts[:$depth]|join("/")] as $owner
      | if $owner then .direct += [$owner]
        elif $parts[0]=="workers" and ($units|has("workers")) and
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
