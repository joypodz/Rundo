#!/bin/sh
# Invoked only inside fresh unprivileged user, mount, PID and network namespaces.
set -eu
root=$1
node=$2
parent_net=$3
parent_mount=$4
parent_pid=$5
parent_user=$6
mode=$7
case "$mode" in preflight|initialize) ;; *) exit 2;; esac
set -- $(cat /proc/self/uid_map)
[ "$#" -eq 3 ] && [ "$1" = 0 ] && [ "$2" -gt 0 ] && [ "$3" = 1 ]
[ "$(stat -Lc '%i' /proc/self/ns/net)" != "$parent_net" ]
[ "$(stat -Lc '%i' /proc/self/ns/mnt)" != "$parent_mount" ]
[ "$(stat -Lc '%i' /proc/self/ns/pid)" != "$parent_pid" ]
[ "$(stat -Lc '%i' /proc/self/ns/user)" != "$parent_user" ]

mount --make-rprivate /
mount --bind "$root" "$root"
for p in usr/lib usr/lib64; do
  mount --bind "/$p" "$root/$p"
  mount -o remount,bind,ro,nosuid,nodev "$root/$p"
done
for item in "$node:node" /usr/bin/setpriv:setpriv /usr/bin/dash:sh; do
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

# Replace namespace PID 1 itself. Keeping an outer shell alive with host root would
# expose host paths through its procfs root handle even though the Agent chrooted.
exec /usr/bin/env -i PATH='/bin' HOME=/home CODEX_HOME=/config LANG=C.UTF-8 TMPDIR=/tmp XDG_CONFIG_HOME=/config XDG_CACHE_HOME=/home \
  /usr/sbin/chroot "$root" /bin/setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all /bin/sh -c '
    set -eu
    unset PWD
    /bin/node /opt/codex/preflight.cjs "$1"
    if [ "$2" = initialize ]; then cd /work; exec /opt/codex/app-server --listen stdio://; fi
  ' sealed "$parent_net" "$mode"
