"""Tests for device_info: detect_device and get_device_string."""

from unittest.mock import patch

# Heavy deps (torch) are stubbed in conftest.py.
import device_info


class TestDetectDevice:
    def setup_method(self):
        """Reset the global cache between tests."""
        device_info._cached_info = None

    @patch("torch.cuda.is_available", return_value=True)
    @patch("torch.cuda.get_device_name", return_value="NVIDIA RTX 4090")
    @patch("device_info._cuda_kernels_run", return_value=True)
    def test_cuda_detected(self, mock_probe, mock_name, mock_cuda):
        result = device_info.detect_device()
        assert result["device_type"] == "cuda"
        assert result["gpu_available"] is True
        assert result["turbo_supported"] is True
        assert result["device_name"] == "NVIDIA RTX 4090"

    @patch("torch.cuda.is_available", return_value=False)
    @patch("torch.backends.mps.is_available", return_value=True)
    def test_mps_detected(self, mock_mps, mock_cuda):
        result = device_info.detect_device()
        assert result["device_type"] == "mps"
        assert result["gpu_available"] is True
        assert result["device_name"] == "Apple Silicon GPU"

    @patch("torch.cuda.is_available", return_value=False)
    @patch("torch.backends.mps.is_available", return_value=False)
    def test_cpu_fallback(self, mock_mps, mock_cuda):
        result = device_info.detect_device()
        assert result["device_type"] == "cpu"
        assert result["gpu_available"] is False
        assert result["turbo_supported"] is False

    @patch("torch.cuda.is_available", return_value=False)
    @patch("torch.backends.mps.is_available", return_value=True)
    def test_result_is_cached(self, mock_mps, mock_cuda):
        first = device_info.detect_device()
        mock_cuda.reset_mock()
        mock_mps.reset_mock()
        second = device_info.detect_device()
        assert first is second
        mock_cuda.assert_not_called()
        mock_mps.assert_not_called()

    @patch("torch.cuda.is_available", return_value=True)
    @patch("torch.backends.mps.is_available", return_value=True)
    @patch("torch.cuda.get_device_name", return_value="GPU")
    @patch("device_info._cuda_kernels_run", return_value=True)
    def test_cuda_takes_priority_over_mps(self, mock_probe, mock_name, mock_mps, mock_cuda):
        result = device_info.detect_device()
        assert result["device_type"] == "cuda"

    @patch("torch.cuda.is_available", return_value=True)
    @patch("torch.backends.mps.is_available", return_value=False)
    @patch("torch.cuda.get_device_capability", return_value=(12, 0))
    @patch("torch.cuda.get_arch_list", return_value=["sm_50", "sm_86", "sm_90"])
    @patch(
        "torch.ones",
        side_effect=RuntimeError("CUDA error: no kernel image is available for execution on the device"),
    )
    def test_unsupported_gpu_arch_falls_back_to_cpu(self, *mocks):
        # e.g. an RTX 50 series card (sm_120) on a cu126 torch build
        result = device_info.detect_device()
        assert result["device_type"] == "cpu"
        assert result["gpu_available"] is False
        assert result["turbo_supported"] is False

    @patch("torch.cuda.get_device_capability", return_value=(8, 6))
    def test_kernel_probe_passes_when_kernel_runs(self, mock_cap):
        import torch
        with patch("torch.ones") as mock_ones:
            assert device_info._cuda_kernels_run(torch) is True
            mock_ones.assert_called_once_with(1, device="cuda")


class TestGetDeviceString:
    def setup_method(self):
        device_info._cached_info = None

    @patch("torch.cuda.is_available", return_value=False)
    @patch("torch.backends.mps.is_available", return_value=True)
    def test_returns_device_type_string(self, mock_mps, mock_cuda):
        assert device_info.get_device_string() == "mps"

    @patch("torch.cuda.is_available", return_value=False)
    @patch("torch.backends.mps.is_available", return_value=False)
    def test_returns_cpu_when_no_gpu(self, mock_mps, mock_cuda):
        assert device_info.get_device_string() == "cpu"
