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
    // Under set -e, a failed non-final command in an && list does not abort.
    'test -d "$3" && test -r "$3" && test -x "$3" || exit 1',
    'case "$(uname -m)" in',
    '  x86_64|aarch64) printf "%s-unknown-linux-gnu\\n" "$(uname -m)" ;;',
    '  *) exit 1 ;;',
    'esac',
    'LC_ALL=C getconf GNU_LIBC_VERSION 2>/dev/null || printf "unknown\\n"',
    'if [ -r /etc/os-release ] && command -v awk >/dev/null; then',
    '  awk -F= \'$1=="ID" || $1=="VERSION_ID" {gsub(/"/, "", $2); fields[$1]=$2} END {printf "%s:%s\\n", fields["ID"], fields["VERSION_ID"]}\' /etc/os-release',
    'else printf ":\\n"; fi',
    // Identity of the machine, for the device card: an address alone does not tell two
    // hosts behind the same jump box apart, and the account a blank user field resolved to
    // is exactly what people get wrong.
    'printf "%s\\n" "$(uname -n)"',
    'printf "%s\\n" "$(id -un)"',
    // A stable id for the machine, hashed here so the raw machine-id never leaves it:
    // systemd requires that value be treated as confidential and never used directly.
    'if [ -r /etc/machine-id ]; then',
    '  printf "%sone-work-remote-device" "$(cat /etc/machine-id)" | sha256sum | cut -c1-32',
    'else printf "\\n"; fi',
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

// `launch` deliberately detaches the Core with nohup so it survives the SSH session
// and a later connection can reuse it, which is what makes reconnecting fast. Nothing
// else ever stops it, though, so without this script every workspace a user ever opens
// leaves a Core running on that host for good -- still holding its database open and
// still running that project's cron jobs and idle scanner.
export const stop =
  environment +
  '\n' +
  [
    'binary=$(readlink -f "$release/dreamcore" 2>/dev/null || true)',
    'test -d "$root" || exit 0',
    'exec 9>"$root/launch.lock"',
    // Take the lock before reading the pid: a launch racing this would otherwise have
    // its freshly started Core killed by the pid we read a moment earlier.
    'flock -w 30 9',
    'test -s "$root/pid" || exit 0',
    'pid=$(cat "$root/pid")',
    'case "$pid" in "" | *[!0-9]*) rm -f -- "$root/pid" "$root/port"; exit 0 ;; esac',
    // Never signal a pid that is not this workspace's own Core: pids are reused, and the
    // recorded one may long since belong to something else on a long-lived host.
    'if [ -z "$binary" ] || [ "$(readlink "/proc/$pid/exe" 2>/dev/null)" != "$binary" ]; then',
    '  rm -f -- "$root/pid" "$root/port"',
    '  exit 0',
    'fi',
    'kill "$pid" 2>/dev/null || true',
    'tries=0',
    'while kill -0 "$pid" 2>/dev/null; do',
    '  tries=$((tries+1))',
    '  if [ "$tries" -ge 30 ]; then kill -9 "$pid" 2>/dev/null || true; break; fi',
    '  sleep 1',
    'done',
    'rm -f -- "$root/pid" "$root/port"',
  ].join('\n');

/**
 * Remove an installed release so the next connection downloads and verifies it again.
 *
 * Only the release is removed; `$root` keeps the workspace's data, so projects and their
 * conversations survive. The release directory is shared by every workspace on this host
 * that runs the same build — they each reinstall on their next launch, which is why this
 * must never run while one of them still has a Core up.
 */
export const uninstall =
  environment +
  '\n' +
  [
    'case "$version" in */*|.|..|"") exit 1 ;; esac',
    'test -d "$release" || exit 0',
    'exec 9>"$(dirname "$release")/.install.lock"',
    'flock -w 30 9',
    'rm -rf -- "$release"',
  ].join('\n');

export const launch =
  environment +
  '\n' +
  [
    'directory=$3',
    'app_version=$4',
    'health_version=$5',
    // The local Core is handed this by the launcher; the remote one is started by this
    // script and inherits nothing, so without it dreamcore keeps the trial-key endpoint
    // closed and the remote window only ever says the trial is unavailable.
    'trial_broker=${6-}',
    'test -d "$directory" && test -r "$directory" && test -x "$directory" || exit 1',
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
    // launch only ever records the pid it started itself, so a Core left running by a
    // previous desktop build (a version bump moved $release) is in no pid file: the new
    // Core it blocks hits the data directory's instance guard and yields
    // (BOOTSTRAP_PEER_ALREADY_RUNNING), and every connection then fails at start. Stop any
    // live release binary serving this workspace's data directory before starting.
    'stop_stale_peer() {',
    '  for cmdline in /proc/[0-9]*/cmdline; do',
    '    pid=${cmdline%/cmdline}; pid=${pid#/proc/}',
    '    [ "$pid" = "$$" ] && continue',
    '    case "$(readlink "/proc/$pid/exe" 2>/dev/null)" in',
    '      "$HOME/.local/share/one-work/remote-releases/"*) ;;',
    '      *) continue ;;',
    '    esac',
    '    tr "\\0" "\\n" < "$cmdline" 2>/dev/null | grep -Fxq -- "$root/data" || continue',
    '    kill "$pid" 2>/dev/null || continue',
    '    tries=0',
    '    while kill -0 "$pid" 2>/dev/null; do',
    '      tries=$((tries+1))',
    '      test "$tries" -lt 50 || { kill -9 "$pid" 2>/dev/null || true; break; }',
    '      sleep 0.1',
    '    done',
    '  done',
    '}',
    'if [ -s "$root/port" ]; then port=$(cat "$root/port"); fi',
    'if ! core_running; then',
    '  if [ -s "$root/pid" ] && kill -0 "$(cat "$root/pid")" 2>/dev/null &&',
    '     test "$(readlink "/proc/$(cat "$root/pid")/exe" 2>/dev/null)" = "$binary"; then exit 1; fi',
    '  stop_stale_peer',
    '  port=""',
    '  if [ -n "$trial_broker" ]; then export DREAM_TRIAL_BROKER_URL="$trial_broker"; fi',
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
