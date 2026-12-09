"""Video support: clean the audio of a video without touching its picture.

A video goes through the app as a stereo WAV "proxy" of its audio track. Every
stage between import and export (separation, transcription, preview, waveform)
runs on that proxy, exactly as it does for a song. The original video is read
twice only: once here to extract the proxy, and once at export to mux the
cleaned audio back in next to a stream-copied (never re-encoded) picture.
"""

import hashlib
import os
import re
import subprocess
import sys
import tempfile

VIDEO_EXTS = {"mp4", "m4v", "mov"}

# ffmpeg picks the muxer from the extension, but .m4v resolves to the "ipod"
# muxer, which rejects some streams a plain MP4 accepts.
_MUXER = {"mp4": "mp4", "m4v": "mp4", "mov": "mov"}

# AAC bitrate bounds for the muxed track. Below 192k a re-encode of already
# lossy audio is audible on a club system; above 320k buys nothing.
_MIN_AUDIO_KBPS = 192
_MAX_AUDIO_KBPS = 320
_DEFAULT_AUDIO_KBPS = 256


class MediaError(Exception):
    """A problem with the user's file that should be shown to them as-is."""


def _ffmpeg_exe() -> str:
    from audio_processor import _ffmpeg_exe as resolve
    return resolve()


def ext_of(path: str) -> str:
    return os.path.splitext(path)[1].lower().lstrip(".")


def is_video_path(path: str | None) -> bool:
    return bool(path) and ext_of(path) in VIDEO_EXTS


def media_dir() -> str:
    d = os.path.join(tempfile.gettempdir(), "cleanse-media")
    os.makedirs(d, exist_ok=True)
    return d


_STREAM_RE = re.compile(r"Stream #\d+:(\d+)[^:]*: (Video|Audio): (.+)")
_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_KBPS_RE = re.compile(r"(\d+)\s*kb/s")


def probe(path: str) -> dict:
    """Describe a media file's streams by parsing `ffmpeg -i`.

    ffprobe is not bundled with the app, so this reads ffmpeg's own banner.
    Cover art ("attached pic") is not counted as video.

    Returns {has_video, audio_streams, audio_kbps, duration}.
    """
    proc = subprocess.run(
        [_ffmpeg_exe(), "-hide_banner", "-i", path],
        capture_output=True, timeout=60,
    )
    stderr = proc.stderr.decode("utf-8", "replace")

    has_video = False
    audio_streams = 0
    audio_kbps = None
    for line in stderr.splitlines():
        m = _STREAM_RE.search(line)
        if not m:
            continue
        kind, rest = m.group(2), m.group(3)
        if kind == "Video":
            if "attached pic" not in rest:
                has_video = True
        else:
            audio_streams += 1
            if audio_streams == 1:
                # The stream's own bitrate is the last "N kb/s" on the line; a
                # trailing "(default)" disposition follows it.
                rates = _KBPS_RE.findall(rest)
                if rates:
                    audio_kbps = int(rates[-1])

    duration = None
    dm = _DURATION_RE.search(stderr)
    if dm:
        duration = int(dm.group(1)) * 3600 + int(dm.group(2)) * 60 + float(dm.group(3))

    return {
        "has_video": has_video,
        "audio_streams": audio_streams,
        "audio_kbps": audio_kbps,
        "duration": duration,
    }


def _proxy_path(path: str) -> str:
    st = os.stat(path)
    key = f"{os.path.abspath(path)}|{st.st_mtime_ns}|{st.st_size}".encode("utf-8", "surrogatepass")
    return os.path.join(media_dir(), hashlib.sha1(key).hexdigest()[:20] + ".wav")


def extract_audio_proxy(path: str) -> str:
    """Decode the first audio track of a video to a stereo 16-bit WAV.

    Stereo because the stems Demucs produces are stereo and pydub cannot mix a
    5.1 base with them. `first_pts=0` pads any gap before the audio starts, so
    sample 0 of the proxy is the start of the picture and the cleaned audio can
    be muxed back without an offset.

    The result is cached by path, size and modification time.
    """
    out = _proxy_path(path)
    if os.path.isfile(out) and os.path.getsize(out) > 44:
        return out

    part = out + ".part.wav"
    cmd = [
        _ffmpeg_exe(), "-y", "-hide_banner", "-loglevel", "error",
        "-i", path,
        "-vn", "-map", "0:a:0",
        "-ac", "2",
        "-af", "aresample=async=1:first_pts=0",
        "-c:a", "pcm_s16le",
        part,
    ]
    result = subprocess.run(cmd, capture_output=True, timeout=1800)
    if result.returncode != 0 or not os.path.isfile(part) or os.path.getsize(part) <= 44:
        stderr = result.stderr.decode("utf-8", "replace")[-500:]
        if os.path.isfile(part):
            os.remove(part)
        raise MediaError(f"Could not read the audio from this video: {stderr.strip() or 'unknown error'}")
    os.replace(part, out)
    return out


def prepare(path: str) -> dict:
    """Probe a video and build its audio proxy. Raises MediaError if unusable."""
    info = probe(path)
    if info["audio_streams"] == 0:
        raise MediaError("This video has no audio track, so there is nothing to clean.")
    return {
        "audio_path": extract_audio_proxy(path),
        "has_video": info["has_video"],
        "audio_kbps": info["audio_kbps"],
        "audio_streams": info["audio_streams"],
        "duration": info["duration"],
    }


def target_audio_kbps(source_kbps: int | None) -> int:
    if not source_kbps:
        return _DEFAULT_AUDIO_KBPS
    return max(_MIN_AUDIO_KBPS, min(int(source_kbps), _MAX_AUDIO_KBPS))


def mux_clean_video(video_path: str, clean_audio_path: str, output_path: str,
                    audio_kbps: int | None = None) -> str:
    """Write `output_path`: the video's picture, untouched, with the clean audio.

    The picture is stream-copied. Only the cleaned track is carried as audio:
    any other audio track in the source is still the explicit version, so it is
    dropped on purpose. Unlike the tag remux for songs, a failure here raises,
    because there is no usable output without the mux.
    """
    out_ext = ext_of(output_path)
    if out_ext not in VIDEO_EXTS:
        raise ValueError(f"Not a video output path: {output_path}")
    if os.path.abspath(output_path) == os.path.abspath(video_path):
        raise MediaError("The clean video can't replace the original. Choose a different name.")

    base, ext = os.path.splitext(output_path)
    part = f"{base}.part{ext}"
    kbps = target_audio_kbps(audio_kbps)

    def build(with_subtitles: bool) -> list[str]:
        cmd = [
            _ffmpeg_exe(), "-y", "-hide_banner", "-loglevel", "error",
            "-i", video_path,
            "-i", clean_audio_path,
            "-map", "0:v",
            "-map", "1:a:0",
        ]
        if with_subtitles:
            cmd += ["-map", "0:s?", "-c:s", "copy"]
        cmd += [
            "-c:v", "copy",
            "-c:a", "aac", "-b:a", f"{kbps}k",
            "-map_metadata", "0",
            "-movflags", "+faststart",
            "-f", _MUXER[out_ext],
            part,
        ]
        return cmd

    last_err = ""
    try:
        # Some subtitle codecs can't be stream-copied into the target container.
        # The picture and the clean audio matter more, so retry without them.
        for with_subtitles in (True, False):
            result = subprocess.run(build(with_subtitles), capture_output=True, timeout=3600)
            if result.returncode == 0 and os.path.isfile(part) and os.path.getsize(part) > 0:
                os.replace(part, output_path)
                return output_path
            last_err = result.stderr.decode("utf-8", "replace")[-500:]
            print(f"[Video] mux failed (subtitles={with_subtitles}): {last_err}", file=sys.stderr)
    finally:
        if os.path.isfile(part):
            try:
                os.remove(part)
            except OSError:
                pass
    raise MediaError(f"Could not write the clean video: {last_err.strip() or 'unknown error'}")
