"""Refuse IPv4 and IPv6 socket creation before running an offline build."""

from ctypes import CDLL, POINTER, Structure, c_char_p, c_int, c_uint, c_uint32, c_uint64, c_void_p
import errno
import os
import socket
import sys

SCMP_ACT_ALLOW = 0x7FFF0000
SCMP_ACT_ERRNO = 0x00050000 | errno.EACCES
SCMP_CMP_EQ = 4


class ArgumentComparison(Structure):
    _fields_ = [("index", c_uint), ("operation", c_int), ("value", c_uint64), ("other", c_uint64)]


def deny_internet_sockets():
    # linux-netns.sh first sets no-new-privileges and drops all capabilities.
    library = CDLL("libseccomp.so.2")
    library.seccomp_init.argtypes = [c_uint32]
    library.seccomp_init.restype = c_void_p
    library.seccomp_syscall_resolve_name.argtypes = [c_char_p]
    library.seccomp_syscall_resolve_name.restype = c_int
    library.seccomp_rule_add_array.argtypes = [c_void_p, c_uint32, c_int, c_uint,
                                               POINTER(ArgumentComparison)]
    library.seccomp_rule_add_array.restype = c_int
    library.seccomp_load.argtypes = [c_void_p]
    library.seccomp_load.restype = c_int
    library.seccomp_release.argtypes = [c_void_p]
    library.seccomp_release.restype = None
    context = library.seccomp_init(SCMP_ACT_ALLOW)
    if not context:
        raise RuntimeError("could not initialize offline socket filter")
    try:
        syscall = library.seccomp_syscall_resolve_name(b"socket")
        if syscall < 0:
            raise RuntimeError("could not resolve Linux socket syscall")
        for family in (socket.AF_INET, socket.AF_INET6):
            comparison = ArgumentComparison(0, SCMP_CMP_EQ, family, 0)
            if library.seccomp_rule_add_array(context, SCMP_ACT_ERRNO, syscall, 1, comparison) != 0:
                raise RuntimeError("could not restrict an internet socket family")
        if library.seccomp_load(context) != 0:
            raise RuntimeError("could not load offline socket filter")
    finally:
        library.seccomp_release(context)


if __name__ == "__main__":
    deny_internet_sockets()
    os.execv(sys.argv[1], sys.argv[1:])
