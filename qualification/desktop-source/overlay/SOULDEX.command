#!/bin/sh
set -eu
umask 077

python=/opt/homebrew/bin/python3.11
if [ ! -x "$python" ]; then
    printf '%s\n' 'Install Homebrew Python 3.11 with brew install python@3.11, then run this command again. See MAC.md for the free toolchain.' >&2
    exit 1
fi
cd "$(dirname "$0")"
# Finder does not read Terminal's interactive shell configuration.
PATH="${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}:$HOME/.cargo/bin:$HOME/.nvm/versions/node/v22.19.0/bin:/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/opt/homebrew/sbin"
export PATH
if [ "$#" = 0 ]; then
    printf '\nSOULDEX Desktop · Local source installation\n\n'
    printf '1   Download build dependencies, install and open Desktop\n2   Open installed Desktop\n3   Check this Mac and the source kit\n4   Try the sample without installing\n5   Verify an existing installation\n\n'
    printf 'Choose a number or press Return to exit   '
    IFS= read -r option || exit 0
    case "$option" in
        1) "$python" -IBS tools/desktop.py setup; set -- open ;;
        2) set -- open ;;
        3) set -- ready ;;
        4) "$python" -IBS tools/desktop.py check; set -- sample ;;
        5) set -- verify ;;
        *) exit 0 ;;
    esac
fi
exec "$python" -IBS tools/desktop.py "$@"
