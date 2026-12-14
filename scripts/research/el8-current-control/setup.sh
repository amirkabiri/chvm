#!/usr/bin/env bash
set -euo pipefail
trap 'echo CHVM_STAGE_COMPLETE >/dev/ttyS0; systemctl --no-block poweroff' EXIT
test "$(getconf GNU_LIBC_VERSION)" = 'glibc 2.28'
test "$(getenforce)" = Enforcing
grep -Fx 'PLATFORM_ID="platform:el8"' /etc/os-release >/dev/null
install -d -m 0755 /mnt/chvm-control
mount -o ro,nosuid,nodev,noexec LABEL=CHVMCONTROL /mnt/chvm-control
control_rpm=/mnt/chvm-control/google-chrome-stable-159.0.8154.58-1.x86_64.rpm
printf '5396e9c40c5ea4bd2a697833ff54c67f910495d450175798c438e24233985c6e  %s\n' "$control_rpm" | sha256sum --check -
# Avoid enabling an RPM repository for this exact one-package experiment.
install -d -m 0755 /etc/default
printf 'repo_add_once="false"\nrepo_reenable_on_distupgrade="false"\n' >/etc/default/google-chrome
DNF=(dnf -y --disablerepo='*' --enablerepo=baseos --enablerepo=appstream --enablerepo=extras --setopt=timeout=15 --setopt=retries=1)
echo CHVM_DNF_UPDATE_BEGIN >/dev/ttyS0
timeout 150s "${DNF[@]}" upgrade --refresh
echo CHVM_DNF_INSTALL_BEGIN >/dev/ttyS0
# Require both the package's independent host-side check and stock RPM verification.
rpmkeys --import /mnt/chvm-control/rpm-authority.asc
rpmkeys --checksig "$control_rpm"
timeout 120s "${DNF[@]}" --setopt=localpkg_gpgcheck=1 --setopt=install_weak_deps=False \
  install "$control_rpm" xorg-x11-server-Xvfb xorg-x11-utils xorg-x11-xauth python3 dbus-daemon
test "$(rpm -q --qf '%{VERSION}-%{RELEASE}.%{ARCH}' google-chrome-stable)" = '159.0.8154.58-1.x86_64'
rpm -V google-chrome-stable
test "$(getenforce)" = Enforcing
useradd --create-home --shell /sbin/nologin chvm-control
install -m 0644 /opt/chvm-control/chvm-control.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable chvm-control.service
umount /mnt/chvm-control
echo CHVM_STAGE_OK >/dev/ttyS0
