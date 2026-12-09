"""Tests for media_video: probing, the audio proxy, and muxing clean audio back.

Integration tests against the bundled ffmpeg (the binary the feature uses).
Fixtures are tiny generated videos: a test pattern plus a sine tone.
"""

import os
import subprocess
import wave

import imageio_ffmpeg
import pydub
import pytest

import media_video
from audio_processor import _copy_metadata

FF = imageio_ffmpeg.get_ffmpeg_exe()


def _run(args):
    subprocess.run([FF, "-y", "-hide_banner", "-loglevel", "error", *args],
                   capture_output=True, check=True)


def _banner(path):
    return subprocess.run([FF, "-hide_banner", "-i", path], capture_output=True).stderr.decode("utf-8", "replace")


def _video_md5(path):
    """MD5 of the video packets as stored: equal means the picture was stream-copied."""
    out = subprocess.run(
        [FF, "-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:v:0", "-c", "copy", "-f", "md5", "-"],
        capture_output=True, check=True,
    )
    return out.stdout.strip()


def _make_video(path, seconds=2, audio_args=("-c:a", "aac", "-b:a", "128k"), extra=()):
    _run([
        "-f", "lavfi", "-i", f"testsrc=s=64x64:d={seconds}:r=10",
        "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
        "-map", "0:v", "-map", "1:a",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", *audio_args,
        "-metadata", "title=Test Song", "-metadata", "artist=TestArtist",
        *extra, path,
    ])


def _wav_info(path):
    with wave.open(path, "rb") as w:
        return w.getnchannels(), w.getsampwidth(), w.getnframes() / w.getframerate()


@pytest.fixture(autouse=True)
def _isolated_media_dir(tmp_path, monkeypatch):
    d = tmp_path / "media"
    d.mkdir()
    monkeypatch.setattr(media_video, "media_dir", lambda: str(d))


class TestProbe:
    def test_video_file(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        info = media_video.probe(src)
        assert info["has_video"] is True
        assert info["audio_streams"] == 1
        assert info["audio_kbps"] and 60 <= info["audio_kbps"] <= 200
        assert abs(info["duration"] - 2.0) < 0.2

    def test_cover_art_is_not_video(self, tmp_path):
        art = str(tmp_path / "art.png")
        _run(["-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1", "-frames:v", "1", art])
        src = str(tmp_path / "song.mp3")
        _run(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-i", art,
              "-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-id3v2_version", "3",
              "-disposition:v:0", "attached_pic", src])
        info = media_video.probe(src)
        assert info["has_video"] is False
        assert info["audio_streams"] == 1

    def test_no_audio_track(self, tmp_path):
        src = str(tmp_path / "silent.mp4")
        _run(["-f", "lavfi", "-i", "testsrc=s=64x64:d=1:r=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", src])
        assert media_video.probe(src)["audio_streams"] == 0
        with pytest.raises(media_video.MediaError, match="no audio track"):
            media_video.prepare(src)

    @pytest.mark.parametrize("name,expected", [
        ("a.mp4", True), ("a.MOV", True), ("a.m4v", True),
        ("a.mp3", False), ("a.m4a", False), ("", False), (None, False),
    ])
    def test_is_video_path(self, name, expected):
        assert media_video.is_video_path(name) is expected


class TestAudioProxy:
    def test_stereo_16bit_same_length(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        proxy = media_video.extract_audio_proxy(src)
        channels, width, seconds = _wav_info(proxy)
        assert (channels, width) == (2, 2)
        assert abs(seconds - 2.0) < 0.1

    def test_surround_is_downmixed(self, tmp_path):
        src = str(tmp_path / "surround.mp4")
        _make_video(src, audio_args=("-ac", "6", "-c:a", "aac", "-b:a", "256k"))
        assert "5.1" in _banner(src)  # sanity: the fixture really is surround
        channels, _, _ = _wav_info(media_video.extract_audio_proxy(src))
        assert channels == 2

    def test_mov_container(self, tmp_path):
        src = str(tmp_path / "v.mov")
        _make_video(src)
        channels, _, seconds = _wav_info(media_video.extract_audio_proxy(src))
        assert channels == 2 and abs(seconds - 2.0) < 0.1

    def test_late_starting_audio_is_padded(self, tmp_path):
        """Audio that begins 1s into the picture must sit 1s into the proxy."""
        src = str(tmp_path / "late.mp4")
        _run([
            "-f", "lavfi", "-i", "testsrc=s=64x64:d=3:r=10",
            "-itsoffset", "1", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src,
        ])
        audio = pydub.AudioSegment.from_file(media_video.extract_audio_proxy(src))
        assert abs(len(audio) - 3000) < 150
        assert audio[:800].rms < 5         # padded silence before the tone
        assert audio[1300:2500].rms > 500  # the tone, where the picture expects it

    def test_cached_by_content_identity(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        first = media_video.extract_audio_proxy(src)
        stamp = os.path.getmtime(first)
        assert media_video.extract_audio_proxy(src) == first
        assert os.path.getmtime(first) == stamp  # not rebuilt

    def test_unreadable_file_raises(self, tmp_path):
        bad = tmp_path / "bad.mp4"
        bad.write_bytes(b"not a video")
        with pytest.raises(media_video.MediaError):
            media_video.extract_audio_proxy(str(bad))
        assert not [f for f in os.listdir(media_video.media_dir()) if "part" in f]


class TestMux:
    def _clean_audio(self, tmp_path, ms=2000):
        path = str(tmp_path / "clean.wav")
        pydub.AudioSegment.silent(duration=ms, frame_rate=44100).set_channels(2).export(path, format="wav")
        return path

    @pytest.mark.parametrize("ext", ["mp4", "m4v", "mov"])
    def test_picture_is_stream_copied(self, tmp_path, ext):
        src = str(tmp_path / f"v.{ext}")
        _make_video(src)
        out = str(tmp_path / f"v_clean.{ext}")
        assert media_video.mux_clean_video(src, self._clean_audio(tmp_path), out, 128) == out

        assert _video_md5(out) == _video_md5(src)
        info = media_video.probe(out)
        assert info["has_video"] and info["audio_streams"] == 1
        assert abs(info["duration"] - 2.0) < 0.2
        banner = _banner(out)
        assert "Audio: aac" in banner and "stereo" in banner
        assert "Test Song" in banner  # container tags carried over
        assert not os.path.exists(str(tmp_path / f"v_clean.part.{ext}"))

    def test_output_carries_the_clean_audio_not_the_original(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        out = str(tmp_path / "v_clean.mp4")
        media_video.mux_clean_video(src, self._clean_audio(tmp_path), out, 128)
        original = pydub.AudioSegment.from_file(media_video.extract_audio_proxy(src))
        cleaned = pydub.AudioSegment.from_file(media_video.extract_audio_proxy(out))
        assert original.rms > 500
        assert cleaned.rms < 20

    def test_other_audio_tracks_are_dropped(self, tmp_path):
        """A second audio track would still be the explicit version."""
        src = str(tmp_path / "two.mp4")
        _run([
            "-f", "lavfi", "-i", "testsrc=s=64x64:d=2:r=10",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=880:duration=2",
            "-map", "0:v", "-map", "1:a", "-map", "2:a",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src,
        ])
        assert media_video.probe(src)["audio_streams"] == 2
        out = str(tmp_path / "two_clean.mp4")
        media_video.mux_clean_video(src, self._clean_audio(tmp_path), out)
        assert media_video.probe(out)["audio_streams"] == 1

    def test_audio_stays_in_sync(self, tmp_path):
        """A burst 1.0s into the clean audio lands 1.0s into the muxed video."""
        src = str(tmp_path / "v.mp4")
        _make_video(src, seconds=3)
        burst = (pydub.AudioSegment.silent(duration=1000, frame_rate=44100)
                 + pydub.generators.Sine(440).to_audio_segment(duration=500).set_frame_rate(44100)
                 + pydub.AudioSegment.silent(duration=1500, frame_rate=44100)).set_channels(2)
        clean = str(tmp_path / "burst.wav")
        burst.export(clean, format="wav")
        out = str(tmp_path / "v_clean.mp4")
        media_video.mux_clean_video(src, clean, out, 256)

        audio = pydub.AudioSegment.from_file(media_video.extract_audio_proxy(out))
        onset = next(ms for ms in range(0, len(audio), 5) if audio[ms:ms + 5].rms > 300)
        assert abs(onset - 1000) <= 40

    def test_refuses_to_replace_the_original(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        before = os.path.getsize(src)
        with pytest.raises(media_video.MediaError, match="can't replace the original"):
            media_video.mux_clean_video(src, self._clean_audio(tmp_path), src)
        assert os.path.getsize(src) == before

    def test_rejects_audio_output_path(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        with pytest.raises(ValueError):
            media_video.mux_clean_video(src, self._clean_audio(tmp_path), str(tmp_path / "out.mp3"))

    def test_failure_raises_and_leaves_nothing(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        out = str(tmp_path / "v_clean.mp4")
        with pytest.raises(media_video.MediaError):
            media_video.mux_clean_video(src, str(tmp_path / "missing.wav"), out)
        assert not os.path.exists(out)
        assert not os.path.exists(str(tmp_path / "v_clean.part.mp4"))

    @pytest.mark.parametrize("source,expected", [(None, 256), (96, 192), (128, 192), (256, 256), (512, 320)])
    def test_target_bitrate(self, source, expected):
        assert media_video.target_audio_kbps(source) == expected


class TestAudioOnlyExportFromVideo:
    def test_picture_is_not_embedded_as_cover_art(self, tmp_path):
        src = str(tmp_path / "v.mp4")
        _make_video(src)
        out = str(tmp_path / "out.mp3")
        pydub.AudioSegment.silent(duration=1000).export(out, format="mp3")

        _copy_metadata(src, out, "mp3")

        banner = _banner(out)
        assert "Video:" not in banner
        assert "TestArtist" in banner  # tags still come from the video
