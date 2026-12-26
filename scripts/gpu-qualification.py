#!/usr/bin/env python3
"""Bounded CUDA driver API copy round-trip; run as alex, not root."""
import ctypes as C
import glob
import json
import os
import stat

EXPECTED = {"/dev/nvidia0", "/dev/nvidiactl", "/dev/nvidia-uvm"}
def need(ok, reason):
    if not ok:
        raise RuntimeError(reason)
def check(func, *args):
    rc = func(*args)
    need(rc == 0, f"{func.__name__}: CUDA error {rc}")

def main():
    need(os.getuid() == 1000 and os.geteuid() != 0, "NONROOT_OWNER_REQUIRED")
    need(set(glob.glob("/dev/nvidia*")) == EXPECTED, "UNEXPECTED_GPU_DEVICE_SCOPE")
    for name in EXPECTED:
        need(stat.S_ISCHR(os.stat(name).st_mode), f"NOT_CHARACTER_DEVICE:{name}")
    for name in ("/dev/dri", "/dev/kvm", "/dev/mem", "/dev/port", "/dev/sda", "/dev/nvme0n1"):
        need(not os.path.lexists(name), f"UNEXPECTED_DEVICE:{name}")
    cuda = C.CDLL("libcuda.so.1")
    cuda.cuInit.argtypes = [C.c_uint]
    cuda.cuDeviceGetCount.argtypes = [C.POINTER(C.c_int)]
    cuda.cuDeviceGet.argtypes = [C.POINTER(C.c_int), C.c_int]
    cuda.cuDeviceGetName.argtypes = [C.c_char_p, C.c_int, C.c_int]
    cuda.cuDeviceGetPCIBusId.argtypes = [C.c_char_p, C.c_int, C.c_int]
    cuda.cuDevicePrimaryCtxRetain.argtypes = [C.POINTER(C.c_void_p), C.c_int]
    cuda.cuCtxSetCurrent.argtypes = [C.c_void_p]
    cuda.cuMemAlloc_v2.argtypes = [C.POINTER(C.c_uint64), C.c_size_t]
    cuda.cuMemFree_v2.argtypes = [C.c_uint64]
    cuda.cuMemcpyHtoD_v2.argtypes = [C.c_uint64, C.c_void_p, C.c_size_t]
    cuda.cuMemcpyDtoH_v2.argtypes = [C.c_void_p, C.c_uint64, C.c_size_t]
    cuda.cuDevicePrimaryCtxRelease_v2.argtypes = [C.c_int]
    check(cuda.cuInit, 0)
    count, dev = C.c_int(), C.c_int()
    check(cuda.cuDeviceGetCount, C.byref(count))
    need(count.value == 1, "EXPECTED_SINGLE_GPU")
    check(cuda.cuDeviceGet, C.byref(dev), 0)
    name, pci = C.create_string_buffer(128), C.create_string_buffer(32)
    check(cuda.cuDeviceGetName, name, len(name), dev)
    check(cuda.cuDeviceGetPCIBusId, pci, len(pci), dev)
    need(name.value.startswith(b"NVIDIA GeForce GTX 1650"), "UNEXPECTED_GPU_NAME")
    need(pci.value.decode().lower().endswith("01:00.0"), "UNEXPECTED_PCI_ADDRESS")
    ctx, ptr = C.c_void_p(), C.c_uint64()
    check(cuda.cuDevicePrimaryCtxRetain, C.byref(ctx), dev)
    try:
        check(cuda.cuCtxSetCurrent, ctx)
        source = (C.c_ubyte * 16)(*range(16))
        result = (C.c_ubyte * 16)()
        check(cuda.cuMemAlloc_v2, C.byref(ptr), len(source))
        try:
            check(cuda.cuMemcpyHtoD_v2, ptr, C.cast(source, C.c_void_p), len(source))
            check(cuda.cuMemcpyDtoH_v2, C.cast(result, C.c_void_p), ptr, len(result))
            need(bytes(source) == bytes(result), "CUDA_COPY_MISMATCH")
        finally:
            check(cuda.cuMemFree_v2, ptr)
    finally:
        check(cuda.cuCtxSetCurrent, None)
        check(cuda.cuDevicePrimaryCtxRelease_v2, dev)
    print(json.dumps({"status":"CUDA_SCOPE_COPY_PASS","gpu":name.value.decode(),"pci":pci.value.decode(),"devices":sorted(EXPECTED),"bytes":16}))
if __name__ == "__main__":
    main()
