#!/bin/sh
# Invoked only inside fresh user, mount, PID, and network namespaces.
set -eu
root=$1
node=$2
namespace=$3
mode=$4
parent_mount=$5
parent_pid=$6
parent_user=$7
# Fail closed if called directly in the host, including by a privileged caller.
set -- $(cat /proc/self/uid_map)
[ "$#" -eq 3 ] && [ "$1" = 0 ] && [ "$2" -gt 0 ] && [ "$3" = 1 ]
[ "$(stat -Lc '%i' /proc/self/ns/net)" != "$namespace" ]
[ "$(stat -Lc '%i' /proc/self/ns/mnt)" != "$parent_mount" ]
[ "$(stat -Lc '%i' /proc/self/ns/pid)" != "$parent_pid" ]
[ "$(stat -Lc '%i' /proc/self/ns/user)" != "$parent_user" ]
mount --make-rprivate /
mount --bind "$root" "$root"
for p in usr/lib usr/lib64; do
  mount --bind "/$p" "$root/$p"
  mount -o remount,bind,ro,nosuid,nodev "$root/$p"
done
for item in "$node:node" /usr/bin/setpriv:setpriv; do
  path=${item%:*}; name=${item##*:}
  mount --bind "$path" "$root/bin/$name"
  mount -o remount,bind,ro,nosuid,nodev "$root/bin/$name"
done
for file in null urandom random; do
  mount --bind "/dev/$file" "$root/dev/$file"
done
mount -t proc -o ro,nosuid,nodev,noexec proc "$root/proc"
for d in home config work tmp; do
  mount --bind "$root/$d" "$root/$d"
  mount -o remount,bind,rw,nosuid,nodev,noexec "$root/$d"
done
mount -o remount,bind,ro,nosuid,nodev "$root"
case "$mode" in
  preflight) set -- /opt/qoder/probe.cjs "$namespace" ;;
  initialize) set -- /opt/qoder/bundle/qodercli.js --acp --config-dir /config --strict-mcp-config ;;
  *) exit 2 ;;
esac
exec /usr/bin/env -i PATH='/bin' HOME=/home LANG=C.UTF-8 TMPDIR=/tmp XDG_CONFIG_HOME=/config XDG_CACHE_HOME=/home QODER_CONFIG_DIR=/config \
  /usr/sbin/chroot "$root" /bin/setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all /bin/node --require /opt/qoder/work.cjs "$@"
