#!/usr/bin/env bash
set -euo pipefail
trap 'systemctl --no-block poweroff' EXIT
test "$(getenforce)" = Enforcing
test "$(getconf GNU_LIBC_VERSION)" = 'glibc 2.28'
test "$(ls -1 /sys/class/net)" = lo
test -z "$(ip -4 route show default)"
test -z "$(ip -6 route show default)"
test -z "$(findmnt -rn -o FSTYPE | grep -Ex '9p|virtiofs|nfs|cifs' || :)"
grep -Eq '^Seccomp_filters:[[:space:]]+0$' /proc/self/status
test "$(rpm -q --qf '%{VERSION}-%{RELEASE}.%{ARCH}' google-chrome-stable)" = '159.0.8154.58-1.x86_64'
rpm -V google-chrome-stable
runuser -u chvm-control -- unshare -Ur true
printf 'Offline control guest: %s; %s; enforcing SELinux; loopback only\n' \
  "$(uname -r)" "$(rpm -q glibc)"
timeout --kill-after=4s 105s runuser -u chvm-control -- \
  env -i HOME=/home/chvm-control PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C \
  dbus-run-session -- /usr/bin/python3 /opt/chvm-control/render.py
echo 'CHVM_CONTROL_OK 159.0.8154.58 SECURE_RENDER' >/dev/ttyS0
