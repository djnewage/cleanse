"""GPU detection module for turbo processing."""

import sys

_cached_info: dict | None = None


def detect_device() -> dict:
    """Detect available GPU and return device info. Caches after first call."""
    global _cached_info
    if _cached_info is not None:
        return _cached_info

    import torch

    gpu_available = False
    device_type = "cpu"
    device_name = "CPU"

    if torch.cuda.is_available() and _cuda_kernels_run(torch):
        gpu_available = True
        device_type = "cuda"
        device_name = torch.cuda.get_device_name(0)
    elif torch.backends.mps.is_available():
        gpu_available = True
        device_type = "mps"
        device_name = "Apple Silicon GPU"

    _cached_info = {
        "gpu_available": gpu_available,
        "device_type": device_type,
        "device_name": device_name,
        "turbo_supported": gpu_available,
    }

    print(f"[DeviceInfo] Detected: {_cached_info}", file=sys.stderr)
    return _cached_info


def _cuda_kernels_run(torch) -> bool:
    """True if this torch build can actually execute kernels on GPU 0.

    torch.cuda.is_available() only says a driver and a device exist. If the
    bundled wheel wasn't compiled for the GPU's architecture (e.g. an RTX 50
    series card, sm_120, on a cu126 build), every kernel launch fails with
    "no kernel image is available for execution on the device". Launch one
    tiny kernel up front so we can fall back to CPU instead of failing jobs.
    """
    arch = "unknown"
    try:
        major, minor = torch.cuda.get_device_capability(0)
        arch = f"sm_{major}{minor}"
        (torch.ones(1, device="cuda") + 1).item()
        return True
    except Exception as e:
        print(
            f"[DeviceInfo] CUDA device present but unusable ({arch}, "
            f"build archs {torch.cuda.get_arch_list()}): {e}. Falling back to CPU.",
            file=sys.stderr,
        )
        return False


def get_device_string() -> str:
    """Return the best available device string: 'cuda', 'mps', or 'cpu'."""
    info = detect_device()
    return info["device_type"]
