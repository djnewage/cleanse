"""Audio processing module for censoring words using pydub."""

import os
import sys
import subprocess
import numpy as np
from scipy.signal import butter, sosfilt
from pydub import AudioSegment
from pydub.generators import Sine
from pydub.utils import mediainfo_json

# Padding in milliseconds to account for timestamp imprecision and reverb tails.
# The after-padding is larger to catch echoes/delay effects common in
# hip-hop and EDM production that extend past the word's end timestamp.
PADDING_BEFORE_MS = 200
PADDING_AFTER_MS = 250

# Extra padding for words with estimated (lyrics-derived) timestamps. Additive,
# NOT multiplicative: the old 3x/2x multiplier made injected words within one
# lyric line chain into contiguous blanket mutes over whole sections.
ESTIMATED_PAD_EXTRA_MS = 100

# Crossfade duration for smooth transitions at censor boundaries
CROSSFADE_MS = 30

# dBFS threshold below which vocals are considered "missing" at a position,
# indicating demucs likely placed the vocal in the accompaniment track
VOCAL_SILENCE_THRESHOLD = -40

# Band-reject filter bounds for suppressing leaked vocals in accompaniment.
# Preserves sub-bass/kick (below 250Hz) and hi-hats/cymbals (above 4kHz).
BANDREJECT_LOW = 250
BANDREJECT_HIGH = 4000

# Demucs sometimes leaves a copy of the vocal in the accompaniment stem even
# though the vocal stem is loud (doubled/effected hook lines are the usual
# case). Muting the vocal stem then leaves the word in the mix, because the
# region is rebuilt from the accompaniment. The leak is estimated per region
# as the least-squares gain of the vocal slice inside the accompaniment slice
# and subtracted when it reaches LEAK_SUBTRACT_MIN. Measured on Kendrick
# Lamar "Michael Jordan": the hook's "bitch" repeats leaked at 0.7-1.1x and
# stayed clearly audible after the mute (0.4-0.5 of the vocal left), while
# ordinary regions leak at 0.1-0.2x. Subtracting the projection removes only
# what is correlated with the vocal; the beat is untouched.
LEAK_SUBTRACT_MIN = 0.25
LEAK_SUBTRACT_MAX = 1.5
# The leak is not constant across a region: the 200/250 ms padding around the
# word is often clean while the word itself is doubled. A single gain over the
# padded region under-estimates the leak (measured 0.1-0.2 over the region
# vs 0.5-1.1 over the word), so the gain is tracked per frame and smoothed.
LEAK_FRAME_MS = 20
LEAK_SMOOTH_FRAMES = 3

# Output extensions whose pydub format accepts a `bitrate` kwarg (lossy codecs).
# WAV/FLAC are lossless and pydub ignores/rejects bitrate for them.
_LOSSY_FORMATS = {"mp3", "mp4", "ogg"}

# Fallback bitrate when source detection fails. 320k is the max for MP3 and
# perceptually transparent for stereo music.
_DEFAULT_LOSSY_BITRATE_KBPS = 320

# Minimum bitrate to accept from source probing. Below this, the source is
# likely speech-only or corrupted metadata — fall back to the default.
_MIN_SOURCE_BITRATE_KBPS = 96

# Output formats whose containers reliably carry tags + embedded cover art via an
# ffmpeg stream-copy remux. WAV/AIFF have no standard cover-art container and OGG
# cover embedding is unreliable via stream copy, so they are intentionally skipped.
_SUPPORTED_META_FORMATS = {"mp3", "flac", "m4a", "mp4"}

# Output extension -> pydub export format. Anything unknown is written as MP3.
_EXPORT_FORMAT_MAP = {"mp3": "mp3", "wav": "wav", "ogg": "ogg", "m4a": "mp4", "flac": "flac", "aiff": "aiff", "aif": "aiff"}




def _apply_bandreject(segment: AudioSegment, low: int = BANDREJECT_LOW, high: int = BANDREJECT_HIGH) -> AudioSegment:
    """Apply band-reject filter to suppress vocal frequencies while preserving bass and highs."""
    samples = np.array(segment.get_array_of_samples(), dtype=np.float64)
    sample_rate = segment.frame_rate
    channels = segment.channels

    sos = butter(N=6, Wn=[low, high], btype='bandstop', fs=sample_rate, output='sos')

    if channels > 1:
        samples = samples.reshape(-1, channels)
        for ch in range(channels):
            samples[:, ch] = sosfilt(sos, samples[:, ch])
        filtered = samples.flatten()
    else:
        filtered = sosfilt(sos, samples)

    return segment._spawn(np.int16(np.clip(filtered, -32768, 32767)).tobytes())


_SAMPLE_DTYPES = {1: np.int8, 2: np.int16, 4: np.int32}


def _leak_coefficient(accomp: AudioSegment, vocal: AudioSegment) -> float:
    """How much of `vocal` is present in `accomp`, as a least-squares gain.

    0.0 means none of the vocal is in the accompaniment; 1.0 means a full copy.
    Both slices are expected to share frame rate and channel layout (they come
    from the same Demucs run); any length difference is trimmed.
    """
    a = np.array(accomp.get_array_of_samples(), dtype=np.float64)
    v = np.array(vocal.get_array_of_samples(), dtype=np.float64)
    n = min(len(a), len(v))
    if n == 0:
        return 0.0
    energy = float(np.dot(v[:n], v[:n]))
    if energy <= 0.0:
        return 0.0
    return float(np.dot(a[:n], v[:n]) / energy)


def _leak_gain_track(
    a: np.ndarray, v: np.ndarray, frame: int,
    min_gain: float = LEAK_SUBTRACT_MIN, max_gain: float = LEAK_SUBTRACT_MAX,
    smooth_frames: int = LEAK_SMOOTH_FRAMES,
) -> tuple[np.ndarray, float]:
    """Per-sample gain of `v` inside `a`, estimated per frame and smoothed.

    Frames whose gain is below `min_gain` contribute 0 (nothing to remove);
    gains are clipped to `max_gain`. The frame gains are averaged over
    `smooth_frames` neighbours and linearly interpolated between frame
    centres so the subtraction never steps.

    Also returns the largest raw (unclipped) frame gain. A raw gain well above
    1 means the accompaniment holds MORE of the word than the vocal stem does,
    i.e. the separation failed there and the vocal stem is not a usable
    estimate to subtract; callers should fall back to band-rejecting the
    accompaniment instead.
    """
    n = len(a)
    n_frames = max(1, n // frame)
    gains = np.zeros(n_frames)
    raw = np.zeros(n_frames)
    energies = np.zeros(n_frames)
    centres = np.zeros(n_frames)
    for i in range(n_frames):
        s = i * frame
        e = n if i == n_frames - 1 else s + frame
        vf = v[s:e]
        energy = float(np.dot(vf, vf))
        g = float(np.dot(a[s:e], vf) / energy) if energy > 0.0 else 0.0
        raw[i] = g
        energies[i] = energy
        gains[i] = min(g, max_gain) if g >= min_gain else 0.0
        centres[i] = (s + e) / 2.0
    # The raw peak is judged only on frames where the vocal stem actually
    # carries the word (>= 25% of the loudest frame's energy). Quiet frames
    # divide by a tiny energy and produce meaningless gains of 5-15x.
    loud = energies >= 0.25 * energies.max() if energies.max() > 0.0 else energies > 0.0
    raw_peak = float(raw[loud].max()) if loud.any() else 0.0
    if smooth_frames > 1 and n_frames > 1:
        k = np.ones(smooth_frames) / smooth_frames
        gains = np.convolve(gains, k, mode="same")
    return np.interp(np.arange(n), centres, gains), raw_peak


def _subtract_leaked_vocal(
    accomp: AudioSegment, vocal: AudioSegment, frame_ms: int = LEAK_FRAME_MS
) -> tuple[AudioSegment, float, float]:
    """Return `accomp` with the vocal that leaked into it removed, the peak
    per-frame leak gain that was applied, and the peak raw gain measured.

    Returns the input segment unchanged (same object) when no frame reaches
    LEAK_SUBTRACT_MIN, so clean separations are spliced byte-for-byte as
    before.
    """
    a = np.array(accomp.get_array_of_samples(), dtype=np.float64)
    v = np.array(vocal.get_array_of_samples(), dtype=np.float64)
    n = min(len(a), len(v))
    if n == 0:
        return accomp, 0.0, 0.0
    frame = max(1, int(accomp.frame_rate * frame_ms / 1000)) * accomp.channels
    gain, raw_peak = _leak_gain_track(a[:n], v[:n], frame)
    peak = float(gain.max())
    if peak <= 0.0:
        return accomp, 0.0, raw_peak
    a[:n] -= gain * v[:n]
    limit = 2 ** (8 * accomp.sample_width - 1)
    dtype = _SAMPLE_DTYPES.get(accomp.sample_width, np.int16)
    return accomp._spawn(np.clip(a, -limit, limit - 1).astype(dtype).tobytes()), peak, raw_peak


def _make_replacement(audio: AudioSegment, start_ms: int, end_ms: int, censor_type: str) -> AudioSegment:
    """Build the replacement segment for a censored word."""
    duration_ms = end_ms - start_ms
    if censor_type == "beep":
        beep = Sine(1000).to_audio_segment(duration=duration_ms)
        original_segment = audio[start_ms:end_ms]
        if original_segment.dBFS > -float("inf"):
            beep = beep.apply_gain(original_segment.dBFS - beep.dBFS)
        return beep
    elif censor_type == "reverse":
        return audio[start_ms:end_ms].reverse()
    elif censor_type == "tape_stop":
        segment = audio[start_ms:end_ms]
        n_chunks = 20
        chunk_len = len(segment) // n_chunks
        if chunk_len < 10:
            return AudioSegment.silent(duration=duration_ms)
        result = AudioSegment.empty()
        for i in range(n_chunks):
            s = i * chunk_len
            e = s + chunk_len if i < n_chunks - 1 else len(segment)
            chunk = segment[s:e]
            speed = max(0.15, 1.0 - (i / n_chunks) * 0.85)
            new_rate = int(chunk.frame_rate * speed)
            slowed = chunk._spawn(chunk.raw_data, overrides={"frame_rate": max(new_rate, 1000)})
            slowed = slowed.set_frame_rate(segment.frame_rate)
            result += slowed
        result = _fit_exact(result, duration_ms)
        return result.fade_out(min(duration_ms, 100))
    else:  # mute or unknown
        return AudioSegment.silent(duration=duration_ms, frame_rate=audio.frame_rate)


def _fit_exact(segment: AudioSegment, duration_ms: int) -> AudioSegment:
    """Force a segment to exactly duration_ms, padding with matching silence.

    Demucs stems can run a few ms shorter than the source, so a region near the
    end of the track may slice short. Splicing a short replacement would shrink
    the output and invalidate every cue point after it, so pad rather than trim.
    """
    deficit = duration_ms - len(segment)
    if deficit == 0:
        return segment
    if deficit < 0:
        return segment[:duration_ms]
    pad = AudioSegment.silent(duration=deficit, frame_rate=segment.frame_rate)
    pad = pad.set_channels(segment.channels).set_sample_width(segment.sample_width)
    return segment + pad


def _splice_with_crossfade(audio: AudioSegment, start_ms: int, end_ms: int, replacement: AudioSegment, crossfade_ms: int = CROSSFADE_MS) -> AudioSegment:
    """Splice a replacement into audio, crossfading against it at both edges.

    The fade runs INSIDE the region, blending the outgoing audio against the
    replacement across the same timestamps, so the two signals sum to a
    continuous envelope.

    The earlier version faded the outgoing audio down to digital silence and
    then hard-cut to the replacement at full level (and hard-cut back out).
    On the vocals-only path -- where the replacement is a full-level
    accompaniment stem, not silence -- that put a ~23 dB hole and a ~25 dB
    single-sample step into the whole mix at every censored word: the "mute
    pops" DJs reported. It was inaudible before only because the splice used
    to be applied to the vocal stem alone, with untouched accompaniment
    overlaid on top to mask it.

    Both fades land in the padding around the word (PADDING_BEFORE_MS /
    PADDING_AFTER_MS are an order of magnitude longer than the crossfade), so
    blending inside the region cannot uncover the word itself.
    """
    before = audio[:start_ms]
    after = audio[end_ms:]

    # Never consume more than half the region from either end, so the two
    # fades cannot overlap each other on a very short censor.
    cf = max(0, min(crossfade_ms, len(replacement) // 2, (end_ms - start_ms) // 2))
    if cf == 0:
        return before + replacement + after

    head = audio[start_ms:start_ms + cf].fade_out(cf).overlay(replacement[:cf].fade_in(cf))
    tail = replacement[len(replacement) - cf:].fade_out(cf).overlay(audio[end_ms - cf:end_ms].fade_in(cf))
    return before + head + replacement[cf:len(replacement) - cf] + tail + after


def _detect_source_bitrate_kbps(source_path: str | None) -> int | None:
    """Probe a source file's audio bitrate in kbps. Returns None on failure.

    Uses mediainfo_json (not mediainfo) because main.py monkey-patches the
    JSON variant with an ffmpeg-based fallback when ffprobe is not on PATH.
    """
    if not source_path or not os.path.isfile(source_path):
        return None
    try:
        info = mediainfo_json(source_path)
    except Exception:
        return None
    # Prefer the audio stream's bit_rate; fall back to container/format bit_rate.
    candidates = []
    for stream in info.get("streams", []):
        if stream.get("codec_type") == "audio" and stream.get("bit_rate"):
            candidates.append(stream["bit_rate"])
    fmt_br = info.get("format", {}).get("bit_rate")
    if fmt_br:
        candidates.append(fmt_br)
    for raw in candidates:
        if raw and str(raw).isdigit():
            kbps = int(raw) // 1000
            if kbps >= _MIN_SOURCE_BITRATE_KBPS:
                return kbps
    return None


def _ffmpeg_exe() -> str:
    """Resolve the ffmpeg binary, preferring pydub's configured converter."""
    converter = getattr(AudioSegment, "converter", None)
    if converter:
        return converter
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def _copy_metadata(source_path: str | None, output_path: str, out_format: str) -> None:
    """Copy tags + embedded cover art from source into the exported file.

    Best-effort: pydub's export writes raw audio with no tags or artwork, so we
    remux via ffmpeg (stream copy — no re-encode) to carry the source's metadata
    and cover image onto the cleaned output. Any failure is swallowed so the core
    censoring output is never lost; the pydub-exported file is simply left as-is.
    """
    if not source_path or not os.path.isfile(source_path):
        return
    if out_format not in _SUPPORTED_META_FORMATS:
        return

    base, ext = os.path.splitext(output_path)
    temp_path = f"{base}.meta{ext}"
    cmd = [
        _ffmpeg_exe(), "-y",
        "-i", output_path,    # input 0: the cleaned audio we just wrote
        "-i", source_path,    # input 1: original, for metadata + cover art
        "-map", "0:a",        # keep the cleaned audio
    ]
    # A video source's first video stream is the picture, not cover art. Mapping
    # it would embed an H.264 stream in an MP3 as if it were artwork.
    from media_video import is_video_path
    if not is_video_path(source_path):
        cmd += ["-map", "1:v:0?"]  # optional cover-art stream from the source
    cmd += [
        "-c", "copy",         # no re-encode
        "-map_metadata", "1", # copy all container tags from the source
    ]
    if not is_video_path(source_path):
        cmd += ["-disposition:v:0", "attached_pic"]
    if out_format == "mp3":
        # -write_xing keeps the LAME/Xing gapless header through the remux. DJ
        # software uses its encoder-delay fields to line playback up, so losing
        # it would shift the whole timeline against the cue points below.
        cmd += ["-id3v2_version", "3", "-write_xing", "1"]
    cmd.append(temp_path)

    try:
        result = subprocess.run(cmd, capture_output=True, timeout=120)
        if result.returncode == 0 and os.path.isfile(temp_path) and os.path.getsize(temp_path) > 0:
            os.replace(temp_path, output_path)
        else:
            stderr = result.stderr.decode("utf-8", "replace")[-500:]
            print(f"[Metadata] ffmpeg remux failed (rc={result.returncode}): {stderr}", file=sys.stderr)
            if os.path.isfile(temp_path):
                os.remove(temp_path)
    except Exception as e:
        print(f"[Metadata] Failed to copy metadata to {output_path}: {e}", file=sys.stderr)
        if os.path.isfile(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


def _export(audio: AudioSegment, output_path: str, source_path: str | None = None) -> str:
    """Export audio, preserving source bitrate for lossy formats.

    Args:
        audio: The processed AudioSegment to write.
        output_path: Destination path; format is inferred from extension.
        source_path: Optional original input path used to probe a target
            bitrate. Falls back to a high-quality default if unavailable.
    """
    ext = os.path.splitext(output_path)[1].lower().lstrip(".")
    out_format = _EXPORT_FORMAT_MAP.get(ext, "mp3")

    kwargs: dict = {"format": out_format}
    if out_format in _LOSSY_FORMATS:
        src_kbps = _detect_source_bitrate_kbps(source_path)
        # Cap at 320k: that's MP3's ceiling and audibly transparent for AAC/Opus.
        target_kbps = min(src_kbps or _DEFAULT_LOSSY_BITRATE_KBPS, 320)
        kwargs["bitrate"] = f"{target_kbps}k"

    audio.export(output_path, **kwargs)
    apply_source_metadata(source_path, output_path)
    return output_path


def apply_source_metadata(source_path: str | None, output_path: str) -> None:
    """Carry tags, cover art and DJ data from `source_path` onto an export.

    Called by `_export` for every export. Also called directly for an
    audio-only export of a video, where the audio was decoded from a WAV proxy
    (no tags) but the title and artist live in the video file.
    """
    ext = os.path.splitext(output_path)[1].lower().lstrip(".")
    out_format = _EXPORT_FORMAT_MAP.get(ext, "mp3")
    _copy_metadata(source_path, output_path, out_format)

    # Carry DJ cue points / beatgrids that ffmpeg's muxers drop. Must run AFTER
    # _copy_metadata, which finishes with an os.replace() that would otherwise
    # discard this write. Best-effort: the censored audio is never lost to it.
    try:
        from tag_preserver import copy_tags
        copy_tags(source_path, output_path)
    except Exception as e:
        print(f"[AudioProcessor] Tag passthrough failed: {e}", file=sys.stderr)

    # DJ software lists tracks by title tag, not filename, so without this the
    # export is indistinguishable from the explicit original in the library.
    # Separate from copy_tags because that returns early on cross-format exports.
    try:
        from tag_preserver import mark_title_clean
        mark_title_clean(output_path)
    except Exception as e:
        print(f"[AudioProcessor] Title marking failed: {e}", file=sys.stderr)


def _build_censor_regions(
    words: list[dict],
    audio_len_ms: int,
    padding_before_ms: int,
    padding_after_ms: int,
) -> list[dict]:
    """Compute padded censor intervals per word and merge overlapping/touching
    regions of the same censor_type. Returns regions sorted by start:
    [{"start_ms", "end_ms", "censor_type", "words": [str, ...]}].

    Merging keeps crossfaded splices from stacking on the same samples, and
    the coverage log makes over-muting regressions visible.
    """
    intervals = []
    for w in sorted(words, key=lambda x: x["start"]):
        extra = ESTIMATED_PAD_EXTRA_MS if w.get("detection_source", "") in ("lyrics", "lyrics_gap", "hook_echo", "acoustic_echo") else 0
        start_ms = max(0, int(w["start"] * 1000) - padding_before_ms - extra)
        end_ms = min(audio_len_ms, int(w["end"] * 1000) + padding_after_ms + extra)
        if end_ms - start_ms <= 0:
            continue
        intervals.append({
            "start_ms": start_ms,
            "end_ms": end_ms,
            "censor_type": w.get("censor_type", "mute"),
            "words": [w.get("word", "?")],
        })

    regions: list[dict] = []
    for iv in intervals:
        prev = regions[-1] if regions else None
        if prev and iv["start_ms"] <= prev["end_ms"] and iv["censor_type"] == prev["censor_type"]:
            prev["end_ms"] = max(prev["end_ms"], iv["end_ms"])
            prev["words"].extend(iv["words"])
        elif prev and iv["start_ms"] < prev["end_ms"]:
            # Different censor_type overlapping: trim the later region's start.
            iv["start_ms"] = prev["end_ms"]
            if iv["end_ms"] - iv["start_ms"] > 0:
                regions.append(iv)
        else:
            regions.append(iv)

    total_ms = sum(r["end_ms"] - r["start_ms"] for r in regions)
    if regions and audio_len_ms > 0:
        pct = 100.0 * total_ms / audio_len_ms
        print(
            f"[AudioProcessor] {len(regions)} censor regions covering "
            f"{total_ms / 1000:.1f}s ({pct:.1f}% of track)",
            file=sys.stderr,
        )
        if pct > 20.0:
            print(
                f"[AudioProcessor] WARNING: censoring {pct:.1f}% of the track — "
                f"likely mispositioned lyrics-derived detections",
                file=sys.stderr,
            )
    return regions


def censor_audio(
    input_path: str,
    words: list[dict],
    output_path: str,
    crossfade_ms: int = CROSSFADE_MS,
    padding_before_ms: int = PADDING_BEFORE_MS,
    padding_after_ms: int = PADDING_AFTER_MS,
) -> str:
    """
    Censor specified words in an audio file (full mix).

    Args:
        input_path: Path to the original audio file
        words: List of {"word": str, "start": float, "end": float, "censor_type": str}
        output_path: Where to save the censored audio
        crossfade_ms: Duration of crossfade at edit boundaries
        padding_before_ms: Extra ms before each word to censor
        padding_after_ms: Extra ms after each word to censor

    Returns:
        The output file path
    """
    audio = AudioSegment.from_file(input_path)

    regions = _build_censor_regions(words, len(audio), padding_before_ms, padding_after_ms)
    for r in regions:
        replacement = _make_replacement(audio, r["start_ms"], r["end_ms"], r["censor_type"])
        audio = _splice_with_crossfade(audio, r["start_ms"], r["end_ms"], replacement, crossfade_ms)

    return _export(audio, output_path, source_path=input_path)


def censor_audio_vocals_only(
    vocals_path: str,
    accompaniment_path: str,
    words: list[dict],
    output_path: str,
    crossfade_ms: int = CROSSFADE_MS,
    padding_before_ms: int = PADDING_BEFORE_MS,
    padding_after_ms: int = PADDING_AFTER_MS,
    source_path: str | None = None,
) -> str:
    """
    Censor only the vocals track, then remix with untouched accompaniment.

    Args:
        vocals_path: Path to the isolated vocals audio
        accompaniment_path: Path to the accompaniment (instrumental) audio
        words: List of {"word": str, "start": float, "end": float, "censor_type": str}
        output_path: Where to save the final mixed output
        crossfade_ms: Duration of crossfade at edit boundaries
        padding_before_ms: Extra ms before each word to censor
        padding_after_ms: Extra ms after each word to censor
        source_path: Original full-mix input path; used to detect target export
            bitrate. Demucs stems are typically WAV, so probing them would
            yield no useful bitrate hint.

    Returns:
        The output file path
    """
    vocals = AudioSegment.from_file(vocals_path)
    accompaniment = AudioSegment.from_file(accompaniment_path)

    # Base the output on the ORIGINAL audio, not on a full-track stem remix.
    # Demucs stems are a lossy reconstruction at the model's own sample rate and
    # bit depth, so returning accompaniment.overlay(vocals) degraded 100% of the
    # track in order to fix ~0.5s per censored word. Splicing stem-derived audio
    # only into the censored regions leaves everything else identical to the
    # source, and makes the output exactly the source's length -- which is what
    # cue points in DJ software depend on.
    base = None
    if source_path and os.path.isfile(source_path):
        try:
            base = AudioSegment.from_file(source_path)
        except Exception as e:
            print(
                f"[AudioProcessor] Could not decode source for splice base ({e}); "
                f"falling back to full stem remix",
                file=sys.stderr,
            )
    if base is None:
        base = accompaniment.overlay(vocals)

    original_len_ms = len(base)
    regions = _build_censor_regions(words, original_len_ms, padding_before_ms, padding_after_ms)
    for r in regions:
        start_ms, end_ms = r["start_ms"], r["end_ms"]
        region_len = end_ms - start_ms

        # Stems can run slightly short of the source; pin both slices to the
        # region length so the splice cannot change the track's duration.
        vocal_slice = _fit_exact(vocals[start_ms:end_ms], region_len)
        accomp_slice = _fit_exact(accompaniment[start_ms:end_ms], region_len)

        # Check vocal level to detect demucs leakage
        vocal_level = vocal_slice.dBFS
        is_leaked = vocal_level < VOCAL_SILENCE_THRESHOLD

        # Audible vocal stem AND a copy of it in the accompaniment: the
        # silent-vocal guard above cannot see this case. Track the leak per
        # frame and subtract it; a clean separation comes back unchanged.
        leak = 0.0
        if not is_leaked:
            subtracted, leak, raw_leak = _subtract_leaked_vocal(accomp_slice, vocal_slice)
            if raw_leak > LEAK_SUBTRACT_MAX:
                # The accompaniment carries more of the word than the vocal
                # stem does: the separation failed here, and subtracting the
                # poor vocal estimate leaves the word (measured: 0.74 of the
                # vocal still present). Treat it like a silent-vocal leak.
                is_leaked = True
                leak = raw_leak
            else:
                accomp_slice = subtracted

        print(
            f"[AudioProcessor] Region {start_ms}-{end_ms}ms "
            f"words={' '.join(r['words'])} "
            f"censor={r['censor_type']} "
            f"vocal_dBFS={vocal_level:.1f} "
            f"leak={leak:.2f}"
            f"{'  -> BANDREJECT' if is_leaked else ''}"
            f"{'  -> SUBTRACT' if (leak > 0.0 and not is_leaked) else ''}",
            file=sys.stderr,
        )

        # Censor the vocal for this region only.
        censored_vocal = _make_replacement(vocal_slice, 0, region_len, r["censor_type"])

        # If vocals are silent, the word leaked into the accompaniment.
        # Apply band-reject filter to suppress vocal frequencies (250-4000Hz)
        # while preserving kick/bass/hi-hats.
        if is_leaked:
            accomp_slice = _apply_bandreject(accomp_slice)

        # Rebuild just this region from the stems, then splice it into the
        # original. Demucs artifacts stay confined to the censored words.
        replacement = _fit_exact(accomp_slice.overlay(censored_vocal), region_len)
        base = _splice_with_crossfade(base, start_ms, end_ms, replacement, crossfade_ms)

    if len(base) != original_len_ms:
        # Every cue point after a length change would land in the wrong place.
        print(
            f"[AudioProcessor] WARNING: output length {len(base)}ms != "
            f"source length {original_len_ms}ms",
            file=sys.stderr,
        )

    return _export(base, output_path, source_path=source_path)
