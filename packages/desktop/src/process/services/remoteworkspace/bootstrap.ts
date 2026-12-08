// The target account owns the versioned install and its private service data.
const environment = [
  'set -eu',
  'umask 077',
  'id=$1',
  'version=$2',
  'root="$HOME/.local/share/one-work/remote-workspaces/$id"',
  'release="$HOME/.local/share/one-work/remote-releases/$version"',
].join('\n');

export const probe =
  environment +
  '\n' +
  [
    'test "$(uname -s)" = Linux',
    'for tool in bash curl tar flock sha256sum nohup mktemp; do command -v "$tool" >/dev/null; done',
    'test -d "$3" && test -r "$3" && test -x "$3"',
    'case "$(uname -m)" in',
    '  x86_64|aarch64) printf "%s-unknown-linux-gnu\\n" "$(uname -m)" ;;',
    '  *) exit 1 ;;',
    'esac',
    'LC_ALL=C getconf GNU_LIBC_VERSION 2>/dev/null || printf "unknown\\n"',
    'if [ -r /etc/os-release ] && command -v awk >/dev/null; then',
    '  awk -F= \'$1=="ID" || $1=="VERSION_ID" {gsub(/"/, "", $2); fields[$1]=$2} END {printf "%s:%s\\n", fields["ID"], fields["VERSION_ID"]}\' /etc/os-release',
    'else printf ":\\n"; fi',
    'for candidate in "$release" "$release"-glibc-*; do',
    '  if [ -x "$candidate/dreamcore" ]; then printf "%s\\n" "${candidate##*/}"; fi',
    'done',
  ].join('\n');

export const install =
  environment +
  '\n' +
  [
    'parent=$(dirname "$release")',
    'mkdir -p "$parent"',
    'stage=$(mktemp -d "$parent/.install.XXXXXXXX")',
    'trap \'rm -rf -- "$stage"\' EXIT',
    'cat > "$stage/core.tar.gz"',
    'printf "%s  %s\\n" "$3" "$stage/core.tar.gz" | sha256sum -c >/dev/null',
    'tar -xzf "$stage/core.tar.gz" -C "$stage"',
    'rm -- "$stage/core.tar.gz"',
    'test -x "$stage/dreamcore"',
    '"$stage/dreamcore" --version >/dev/null',
    'exec 9>"$parent/.install.lock"',
    'flock -w 30 9',
    'if [ ! -x "$release/dreamcore" ]; then mv -T -- "$stage" "$release"; fi',
  ].join('\n');

export const launch =
  environment +
  '\n' +
  [
    'directory=$3',
    'app_version=$4',
    'health_version=$5',
    'test -d "$directory" && test -x "$directory"',
    'binary=$(readlink -f "$release/dreamcore")',
    'mkdir -p "$root/data"',
    'exec 9>"$root/launch.lock"',
    'flock -w 90 9',
    'port=""',
    'core_running() {',
    '  test -n "$port" && test -s "$root/pid" &&',
    '  test "$(readlink "/proc/$(cat "$root/pid")/exe" 2>/dev/null)" = "$binary" &&',
    '  curl -fsS --max-time 1 "http://127.0.0.1:$port/health" | grep -q "\\"version\\":\\"$health_version\\""',
    '}',
    'if [ -s "$root/port" ]; then port=$(cat "$root/port"); fi',
    'if ! core_running; then',
    '  if [ -s "$root/pid" ] && kill -0 "$(cat "$root/pid")" 2>/dev/null &&',
    '     test "$(readlink "/proc/$(cat "$root/pid")/exe" 2>/dev/null)" = "$binary"; then exit 1; fi',
    '  port=""',
    '  nohup "$binary" --host 127.0.0.1 --port 0 --data-dir "$root/data" \\',
    '    --work-dir "$directory" --app-version "$app_version" > "$root/start.log" 2>&1 < /dev/null 9>&- &',
    '  printf "%s\\n" "$!" > "$root/pid"',
    '  tries=0',
    '  while :; do',
    '    port=$(sed -n \'s/^DREAMCORE_LISTENING {"host":"127\\.0\\.0\\.1","port":\\([0-9][0-9]*\\)}$/\\1/p\' "$root/start.log" | tail -n 1)',
    '    if core_running; then break; fi',
    '    kill -0 "$(cat "$root/pid")" 2>/dev/null || exit 1',
    '    tries=$((tries+1))',
    '    test "$tries" -lt 90 || exit 1',
    '    sleep 1',
    '  done',
    '  printf "%s\\n" "$port" > "$root/port"',
    'fi',
    'if [ ! -s "$root/credential" ]; then',
    '  "$release/dreamcore" --data-dir "$root/data" resetpass > "$root/credential.tmp"',
    '  grep -q "^New password: " "$root/credential.tmp"',
    '  mv -- "$root/credential.tmp" "$root/credential"',
    'fi',
    'printf "%s\\n" "$port"',
    'grep -E "^(Password reset for user|New password): " "$root/credential"',
  ].join('\n');
