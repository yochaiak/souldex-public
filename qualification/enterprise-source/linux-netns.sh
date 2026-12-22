#!/bin/sh
set -eu

profile=$1
uid=$2
gid=$3
shift 3

test "$uid" != 0
case "$profile" in
    offline) ;;
    loopback) /usr/sbin/ip link set lo up ;;
    *) printf '%s\n' 'invalid Linux network namespace profile' >&2; exit 1 ;;
esac

exec /usr/bin/setpriv --reuid "$uid" --regid "$gid" --clear-groups \
    --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
    /usr/bin/env -i "$@"
