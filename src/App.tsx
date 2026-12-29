import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CONTOH_CERITA } from './data/sampleStory';
import {
  computeStoryTimeline,
  evaluateCapabilities,
  getSafeShotPreviewFrame,
  getShotIndexAtFrame,
} from './utils/engineHelpers';
import {
  detectBrowserCapabilities,
  loadEngineScript,
  loadMontserrat800,
} from './utils/engineLoader';
import {
  didResolutionChange,
  parseAndValidateStory,
  type StoryValidationError,
} from './utils/storyValidator';
import {
  computeMinPreviewIntervalMs,
  computePlaybackFrame,
  computePreviewDimensions,
  type PreviewFpsCap,
  type PreviewQuality,
  type RenderProgress,
} from './utils/renderMath';
import {
  checkH264Support,
  renderStoryToMp4,
  type RenderMp4Result,
} from './utils/mp4Renderer';
import {
  buildArrangedAudioBuffer,
  decodeAudioFile,
  encodeAudioBufferToWavBlob,
  type NarratorAudioAsset,
} from './utils/audioProcessor';
import type { StorySegmentMatch } from './utils/audioSplitter';
import { EnginePreview } from './components/EnginePreview';
import { StoryEditor } from './components/StoryEditor';
import { RenderPanel, type RenderState } from './components/RenderPanel';
import { AudioPanel } from './components/AudioPanel';
import { StageControls } from './components/StageControls';
import { CompatibilityNotice } from './components/CompatibilityNotice';
import type { CapabilityReport, EngineWindow, FontLoadStatus, Story } from './types/story';

type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';

const INITIAL_EDITOR_TEXT = JSON.stringify(CONTOH_CERITA, null, 2);

export default function App() {
  const [activeStory, setActiveStory] = useState<Story>(CONTOH_CERITA);
  const [editorText, setEditorText] = useState<string>(INITIAL_EDITOR_TEXT);
  const [appliedText, setAppliedText] = useState<string>(INITIAL_EDITOR_TEXT);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<StoryValidationError | null>(null);
  const [applyNotice, setApplyNotice] = useState<string | null>(null);

  const timeline = useMemo(() => computeStoryTimeline(activeStory), [activeStory]);
  const initialFrame = useMemo(
    () => getSafeShotPreviewFrame(activeStory, timeline, 0),
    [activeStory, timeline],
  );

  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>('full');
  const [previewFpsCap, setPreviewFpsCap] = useState<PreviewFpsCap>('native');
  const previewSize = useMemo(
    () => computePreviewDimensions(timeline.width, timeline.height, previewQuality),
    [timeline.width, timeline.height, previewQuality],
  );

  const [engineStatus, setEngineStatus] = useState<EngineStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fontStatus, setFontStatus] = useState<FontLoadStatus>('loading');
  const [capabilities, setCapabilities] = useState<CapabilityReport | null>(null);
  const [currentFrame, setCurrentFrame] = useState<number>(initialFrame);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  // Stage 3: MP4 render state
  const [h264Supported, setH264Supported] = useState<boolean>(true);
  const [h264Reason, setH264Reason] = useState<string | null>(null);
  const [renderState, setRenderState] = useState<RenderState>('idle');
  const [renderProgress, setRenderProgress] = useState<RenderProgress | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderResult, setRenderResult] = useState<RenderMp4Result | null>(null);

  // Stage 4: narrator audio state (+ arranged timeline from auto-splitter)
  const [audioAsset, setAudioAsset] = useState<NarratorAudioAsset | null>(null);
  const [arrangedBuffer, setArrangedBuffer] = useState<AudioBuffer | null>(null);
  const [arrangedUrl, setArrangedUrl] = useState<string | null>(null);
  const [arrangeNotice, setArrangeNotice] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [isDecodingAudio, setIsDecodingAudio] = useState<boolean>(false);

  const engineRef = useRef<EngineWindow | null>(null);
  const activeStoryRef = useRef<Story>(CONTOH_CERITA);
  const previewQualityRef = useRef<PreviewQuality>('full');
  const lastInitSizeRef = useRef<[number, number]>(CONTOH_CERITA.ukuran ?? [720, 1280]);
  const frameRef = useRef<number>(initialFrame);
  const rafRef = useRef<number | null>(null);
  const scrubRafRef = useRef<number | null>(null);
  const pendingScrubFrameRef = useRef<number | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const resultUrlRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const arrangedUrlRef = useRef<string | null>(null);
  const effectiveAudioBufferRef = useRef<AudioBuffer | null>(null);
  const effectiveAudioDurationRef = useRef<number>(0);

  const isRendering = renderState === 'rendering';

  useEffect(() => {
    activeStoryRef.current = activeStory;
  }, [activeStory]);

  useEffect(() => {
    previewQualityRef.current = previewQuality;
  }, [previewQuality]);

  const effectiveAudioBuffer = arrangedBuffer ?? audioAsset?.buffer ?? null;
  const effectiveAudioUrl = arrangedUrl ?? audioAsset?.url ?? null;
  const effectiveAudioDuration = arrangedBuffer?.duration ?? audioAsset?.durationSeconds ?? 0;

  useEffect(() => {
    effectiveAudioBufferRef.current = effectiveAudioBuffer;
    effectiveAudioDurationRef.current = effectiveAudioDuration;
  }, [effectiveAudioBuffer, effectiveAudioDuration]);

  // Cleanup object URLs and active abort controllers on unmount
  useEffect(() => {
    return () => {
      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }
      if (arrangedUrlRef.current) {
        URL.revokeObjectURL(arrangedUrlRef.current);
      }
      if (scrubRafRef.current !== null) {
        window.cancelAnimationFrame(scrubRafRef.current);
      }
      renderAbortRef.current?.abort();
    };
  }, []);

  // Re-check H.264 WebCodecs encoding support whenever target story size/fps changes
  useEffect(() => {
    let cancelled = false;
    void checkH264Support(timeline.width, timeline.height, timeline.fps).then((res) => {
      if (cancelled) return;
      setH264Supported(res.supported);
      setH264Reason(res.reason ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [timeline.width, timeline.height, timeline.fps]);

  const activeShotIndex = getShotIndexAtFrame(timeline, currentFrame);
  const activeShot = activeStory.shots[activeShotIndex] ?? activeStory.shots[0];
  const isDirty = editorText !== appliedText;

  const pauseAudio = useCallback(() => {
    const el = audioRef.current;
    if (el && !el.paused) {
      el.pause();
    }
  }, []);

  const seekAudioToFrame = useCallback(
    (frameIdx: number) => {
      const el = audioRef.current;
      const durationSec = effectiveAudioDurationRef.current;
      if (!el || !effectiveAudioBufferRef.current) return;
      const targetSec = Math.max(0, frameIdx / timeline.fps);
      if (targetSec < durationSec) {
        el.currentTime = targetSec;
      } else {
        el.currentTime = Math.max(0, durationSec - 0.01);
        if (!el.paused) el.pause();
      }
    },
    [timeline.fps],
  );

  const stopPlayback = useCallback(() => {
    setIsPlaying(false);
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pauseAudio();
  }, [pauseAudio]);

  const drawFrame = useCallback(
    (frameIdx: number) => {
      const clamped = Math.max(0, Math.min(frameIdx, Math.max(0, timeline.totalFrames - 1)));
      const engine = engineRef.current;
      if (!engine || typeof engine.renderFrame !== 'function') return;

      try {
        engine.renderFrame(clamped);
        frameRef.current = clamped;
        setCurrentFrame(clamped);
      } catch (err) {
        stopPlayback();
        setEngineStatus('error');
        setErrorMessage(
          err instanceof Error
            ? `Gagal menggambar frame: ${err.message}`
            : 'Terjadi galat saat menggambar frame pada mesin WebGL2.',
        );
      }
    },
    [stopPlayback, timeline.totalFrames],
  );

  const bootstrapEngine = useCallback(async () => {
    stopPlayback();
    setEngineStatus('loading');
    setErrorMessage(null);
    setFontStatus('loading');

    const rawCaps = detectBrowserCapabilities();
    const initialReport = evaluateCapabilities(rawCaps, 'loading');
    setCapabilities(initialReport);

    if (!initialReport.canRunStage1) {
      setFontStatus('fallback');
      setCapabilities(evaluateCapabilities(rawCaps, 'fallback'));
      setEngineStatus('error');
      setErrorMessage(initialReport.blockingErrors[0] ?? 'Browser tidak mendukung WebGL2.');
      return;
    }

    try {
      const loadedFont = await loadMontserrat800(5000);
      setFontStatus(loadedFont);
      setCapabilities(evaluateCapabilities(rawCaps, loadedFont));

      const engine = await loadEngineScript();
      engineRef.current = engine;

      const currentStory = activeStoryRef.current;
      const currentTl = computeStoryTimeline(currentStory);
      const targetPreview = computePreviewDimensions(
        currentTl.width,
        currentTl.height,
        previewQualityRef.current,
      );

      engine.init?.(targetPreview[0], targetPreview[1]);
      lastInitSizeRef.current = targetPreview;

      const count = engine.setStory?.(currentStory) ?? currentTl.totalFrames;
      if (!count || count <= 0) {
        throw new Error('Cerita tidak memiliki durasi frame yang valid.');
      }

      const startFrame = getSafeShotPreviewFrame(currentStory, currentTl, 0);
      engine.renderFrame?.(startFrame);
      frameRef.current = startFrame;
      setCurrentFrame(startFrame);
      setEngineStatus('ready');
    } catch (err) {
      setEngineStatus('error');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Gagal menjalankan mesin animasi WebGL2 di browser ini.',
      );
    }
  }, [stopPlayback]);

  useEffect(() => {
    void bootstrapEngine();
    return () => {
      stopPlayback();
    };
  }, [bootstrapEngine, stopPlayback]);

  // Real-time requestAnimationFrame playback loop synced with narrator audio
  useEffect(() => {
    if (!isPlaying || engineStatus !== 'ready' || isRendering) return;

    let cancelled = false;
    const startSec = frameRef.current / timeline.fps;
    const startWallTime = performance.now() - startSec * 1000;
    const minIntervalMs = computeMinPreviewIntervalMs(timeline.fps, previewFpsCap);
    let lastDrawNow = performance.now() - minIntervalMs;

    // Start narrator audio (arranged when applied, otherwise original) alongside preview
    const audioEl = audioRef.current;
    const hasEffectiveAudio = Boolean(effectiveAudioBufferRef.current);
    const currentAudioDuration = effectiveAudioDurationRef.current;
    if (audioEl && hasEffectiveAudio) {
      if (startSec < currentAudioDuration) {
        audioEl.currentTime = startSec;
        void audioEl.play().catch(() => {
          // Ignore autoplay restriction if triggered programmatically
        });
      } else {
        audioEl.pause();
      }
    }

    const tick = (now: number) => {
      if (cancelled) return;
      const elapsedMs = now - startWallTime;
      const prevFrame = frameRef.current;
      const targetFrame = computePlaybackFrame(elapsedMs, timeline.fps, timeline.totalFrames, true);

      // Restart or mute audio when preview loops around
      if (audioEl && hasEffectiveAudio) {
        const currentSec = targetFrame / timeline.fps;
        if (targetFrame < prevFrame) {
          audioEl.currentTime = currentSec;
          if (currentSec < currentAudioDuration) {
            void audioEl.play().catch(() => {});
          }
        } else if (currentSec >= currentAudioDuration && !audioEl.paused) {
          audioEl.pause();
        }
      }

      const looped = targetFrame < prevFrame;
      if (targetFrame !== prevFrame && (minIntervalMs <= 0 || looped || now - lastDrawNow >= minIntervalMs)) {
        lastDrawNow = now;
        drawFrame(targetFrame);
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pauseAudio();
    };
  }, [
    drawFrame,
    engineStatus,
    isPlaying,
    isRendering,
    pauseAudio,
    previewFpsCap,
    timeline.fps,
    timeline.totalFrames,
  ]);

  const applyStoryText = useCallback(
    (rawText: string, sourceLabel?: string) => {
      if (isRendering) return;

      const result = parseAndValidateStory(rawText);
      if (!result.ok) {
        setValidationError(result.error);
        setApplyNotice(null);
        return;
      }

      const engine = engineRef.current;
      if (!engine || engineStatus !== 'ready') {
        setValidationError({
          message: 'Mesin animasi belum siap. Tunggu hingga pratinjau selesai dimuat.',
          location: 'Mesin WebGL2',
        });
        return;
      }

      stopPlayback();

      const nextStory = result.story;
      const nextTl = computeStoryTimeline(nextStory);
      const nextPreviewSize = computePreviewDimensions(
        nextTl.width,
        nextTl.height,
        previewQualityRef.current,
      );
      const previewSizeChanged = didResolutionChange(lastInitSizeRef.current, nextPreviewSize);

      try {
        if (previewSizeChanged) {
          engine.init?.(nextPreviewSize[0], nextPreviewSize[1]);
          lastInitSizeRef.current = nextPreviewSize;
        }

        const totalFrames = engine.setStory?.(nextStory) ?? nextTl.totalFrames;
        if (!totalFrames || totalFrames <= 0) {
          setValidationError({
            message: 'Total frame bernilai 0. Periksa kembali nilai "durasi" dan "fps".',
            location: 'shots',
          });
          return;
        }

        const previewFrame = getSafeShotPreviewFrame(nextStory, nextTl, 0);
        engine.renderFrame?.(previewFrame);

        setValidationError(null);
        setActiveStory(nextStory);
        setAppliedText(rawText);
        frameRef.current = previewFrame;
        setCurrentFrame(previewFrame);

        const prefix = sourceLabel ? `${sourceLabel} diterapkan` : 'Cerita diterapkan';
        const resizeNote = previewSizeChanged
          ? ` · kanvas ${nextPreviewSize[0]}×${nextPreviewSize[1]}`
          : '';
        setApplyNotice(`${prefix} (${nextTl.fps} FPS, ${totalFrames} frame${resizeNote}).`);
      } catch (err) {
        setValidationError({
          message:
            err instanceof Error
              ? `Gagal menerapkan cerita ke mesin: ${err.message}`
              : 'Mesin menolak JSON cerita ini.',
          location: 'Mesin WebGL2',
        });
        setApplyNotice(null);
      }
    },
    [engineStatus, isRendering, stopPlayback],
  );

  const handleSelectPreviewQuality = (nextQuality: PreviewQuality) => {
    if (engineStatus !== 'ready' || isRendering || nextQuality === previewQuality) return;
    const engine = engineRef.current;
    if (!engine) return;

    stopPlayback();
    const nextSize = computePreviewDimensions(timeline.width, timeline.height, nextQuality);

    try {
      if (didResolutionChange(lastInitSizeRef.current, nextSize)) {
        engine.init?.(nextSize[0], nextSize[1]);
        lastInitSizeRef.current = nextSize;
      }
      engine.setStory?.(activeStory);
      engine.renderFrame?.(frameRef.current);
      setPreviewQuality(nextQuality);
    } catch (err) {
      setEngineStatus('error');
      setErrorMessage(
        err instanceof Error ? `Gagal mengganti resolusi pratinjau: ${err.message}` : 'Gagal mengganti resolusi pratinjau.',
      );
    }
  };

  const clearArrangedAudio = useCallback(() => {
    if (arrangedUrlRef.current) {
      URL.revokeObjectURL(arrangedUrlRef.current);
      arrangedUrlRef.current = null;
    }
    setArrangedUrl(null);
    setArrangedBuffer(null);
    setArrangeNotice(null);
  }, []);

  const handleUploadAudio = async (file: File) => {
    if (isRendering) return;
    stopPlayback();
    setAudioError(null);
    setIsDecodingAudio(true);

    try {
      const asset = await decodeAudioFile(file);
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }
      clearArrangedAudio();
      audioUrlRef.current = asset.url;
      setAudioAsset(asset);
    } catch (err) {
      setAudioError(
        err instanceof Error ? err.message : 'Gagal memuat file audio narator.',
      );
    } finally {
      setIsDecodingAudio(false);
    }
  };

  const handleRemoveAudio = () => {
    if (isRendering) return;
    stopPlayback();
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    clearArrangedAudio();
    setAudioAsset(null);
    setAudioError(null);
  };

  const handleApplyAudioArrangement = (match: StorySegmentMatch) => {
    if (!audioAsset || isRendering || !match.isMatched) return;
    stopPlayback();

    try {
      const nextBuffer = buildArrangedAudioBuffer(
        audioAsset.buffer,
        match.placements,
        match.totalDurationSeconds,
      );
      const wavBlob = encodeAudioBufferToWavBlob(nextBuffer);
      const nextUrl = URL.createObjectURL(wavBlob);

      if (arrangedUrlRef.current) {
        URL.revokeObjectURL(arrangedUrlRef.current);
      }
      arrangedUrlRef.current = nextUrl;
      setArrangedBuffer(nextBuffer);
      setArrangedUrl(nextUrl);

      const formattedJson = JSON.stringify(match.updatedStory, null, 2);
      setEditorText(formattedJson);
      applyStoryText(formattedJson, 'Susunan audio & durasi adegan');

      const cardNote =
        match.cardShotIndices.length > 0
          ? ` (${match.cardShotIndices.length} kartu intro/outro tetap diberi jeda hening)`
          : '';
      setArrangeNotice(
        `Berhasil dipasangkan ke ${match.targetShotIndices.length} adegan isi${cardNote}. Total durasi: ${match.totalDurationSeconds.toFixed(2)} dtk.`,
      );
    } catch (err) {
      setAudioError(
        err instanceof Error
          ? `Gagal menyusun audio ke adegan: ${err.message}`
          : 'Gagal menyusun audio ke adegan.',
      );
    }
  };

  const handleResetAudioArrangement = () => {
    if (isRendering) return;
    stopPlayback();
    clearArrangedAudio();
  };

  const handleStartRender = async () => {
    if (engineStatus !== 'ready' || isRendering) return;
    const engine = engineRef.current;
    const canvas = document.getElementById('out') as HTMLCanvasElement | null;
    if (!engine || !canvas) return;

    stopPlayback();

    const previousFrame = frameRef.current;
    const storySnapshot = activeStoryRef.current;
    const snapshotTimeline = computeStoryTimeline(storySnapshot);
    const narratorBuffer = effectiveAudioBufferRef.current;

    const abortController = new AbortController();
    renderAbortRef.current = abortController;

    setRenderState('rendering');
    setRenderError(null);
    setRenderProgress({
      frame: 0,
      totalFrames: snapshotTimeline.totalFrames,
      percent: 0,
      elapsedMs: 0,
      etaSeconds: null,
    });

    try {
      lastInitSizeRef.current = [snapshotTimeline.width, snapshotTimeline.height];
      const output = await renderStoryToMp4({
        canvas,
        engine,
        story: storySnapshot,
        audioBuffer: narratorBuffer,
        signal: abortController.signal,
        onProgress: (p) => setRenderProgress(p),
        onWakeLockChange: (active) => setWakeLockActive(active),
      });

      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
      }
      resultUrlRef.current = output.url;
      setRenderResult(output);
      setRenderState('done');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setRenderState('cancelled');
      } else {
        setRenderState('error');
        setRenderError(
          err instanceof Error
            ? `Render MP4 gagal: ${err.message}`
            : 'Terjadi kesalahan saat merender video MP4.',
        );
      }
    } finally {
      renderAbortRef.current = null;
      const restoreSize = computePreviewDimensions(
        snapshotTimeline.width,
        snapshotTimeline.height,
        previewQualityRef.current,
      );
      try {
        if (didResolutionChange(lastInitSizeRef.current, restoreSize)) {
          engine.init?.(restoreSize[0], restoreSize[1]);
          lastInitSizeRef.current = restoreSize;
        }
        engine.setStory?.(storySnapshot);
        engine.renderFrame?.(previousFrame);
        frameRef.current = previousFrame;
        setCurrentFrame(previousFrame);
      } catch {
        // leave engine error handling to next interaction
      }
    }
  };

  const handleCancelRender = () => {
    renderAbortRef.current?.abort();
  };

  const handleUploadFile = async (file: File) => {
    if (isRendering) return;
    try {
      const content = await file.text();
      setUploadedFileName(file.name);
      setEditorText(content);
      setApplyNotice(null);
      applyStoryText(content, file.name);
    } catch {
      setValidationError({
        message: 'Gagal membaca file yang dipilih. Pastikan file berformat teks JSON UTF-8.',
        location: file.name,
      });
    }
  };

  const handleResetSample = () => {
    if (isRendering) return;
    const formatted = JSON.stringify(CONTOH_CERITA, null, 2);
    setUploadedFileName(null);
    setEditorText(formatted);
    setValidationError(null);
    applyStoryText(formatted, 'Contoh awal');
  };

  const handleTogglePlay = () => {
    if (engineStatus !== 'ready' || isRendering) return;
    setIsPlaying((prev) => !prev);
  };

  const handleStepFrame = (delta: number) => {
    if (engineStatus !== 'ready' || isRendering) return;
    stopPlayback();
    const next = Math.max(0, Math.min(frameRef.current + delta, Math.max(0, timeline.totalFrames - 1)));
    drawFrame(next);
    seekAudioToFrame(next);
  };

  const handleScrubFrame = (frame: number) => {
    if (engineStatus !== 'ready' || isRendering) return;
    stopPlayback();
    pendingScrubFrameRef.current = frame;
    if (scrubRafRef.current !== null) return;
    scrubRafRef.current = window.requestAnimationFrame(() => {
      scrubRafRef.current = null;
      const target = pendingScrubFrameRef.current;
      if (target !== null) {
        drawFrame(target);
        seekAudioToFrame(target);
      }
    });
  };

  const handleSelectShot = (shotIndex: number) => {
    if (engineStatus !== 'ready' || isRendering) return;
    stopPlayback();
    const targetFrame = getSafeShotPreviewFrame(activeStory, timeline, shotIndex);
    drawFrame(targetFrame);
    seekAudioToFrame(targetFrame);
  };

  return (
    <div className="min-h-dvh flex flex-col bg-[#111315] text-[#f3f4f6]">
      {/* Hidden DOM node forcing browser to download Montserrat 800 weight */}
      <span className="font-warmup-montserrat" aria-hidden="true">
        PART 1 BERSAMBUNG UnimateStudio
      </span>

      {/* Top Navigation Bar (3-zone single-row contract) */}
      <header className="sticky top-0 z-30 h-14 bg-[#111315]/95 backdrop-blur border-b border-[#23272e]">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          <a
            href="#pratinjau"
            className="text-base sm:text-lg font-extrabold tracking-tight text-[#f3f4f6] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Studio Cerita
          </a>

          <nav
            aria-label="Navigasi utama"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-[#9aa3ad]"
          >
            <a href="#pratinjau" className="hover:text-[#f3f4f6] transition-colors whitespace-nowrap shrink-0">
              Pratinjau
            </a>
            <a href="#audio" className="hover:text-[#f3f4f6] transition-colors whitespace-nowrap shrink-0">
              Audio
            </a>
            <a href="#render" className="hover:text-[#f3f4f6] transition-colors whitespace-nowrap shrink-0">
              Render MP4
            </a>
            <a href="#editor" className="hover:text-[#f3f4f6] transition-colors whitespace-nowrap shrink-0">
              Editor JSON
            </a>
          </nav>

          <button
            type="button"
            onClick={() => void bootstrapEngine()}
            disabled={engineStatus === 'loading' || isRendering}
            className="min-h-[40px] inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#1c2026] border border-[#2c323b] text-xs font-semibold text-[#e5e7eb] hover:bg-[#262b33] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${engineStatus === 'loading' ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Muat Ulang Mesin
          </button>
        </div>
      </header>

      {/* Main Workspace — mobile: preview on top, audio/render/editor below */}
      <main
        className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8"
        data-font-status={fontStatus}
      >
        <div className="space-y-6">
          <CompatibilityNotice report={capabilities} />

          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,340px)_1fr] gap-6 lg:gap-10 items-start">
            <EnginePreview
              status={engineStatus}
              errorMessage={errorMessage}
              currentFrame={currentFrame}
              shots={activeStory.shots}
              timeline={timeline}
              previewSize={previewSize}
              previewQuality={previewQuality}
              previewFpsCap={previewFpsCap}
              isRendering={isRendering}
              activeShot={activeShot}
              activeShotIndex={activeShotIndex}
              isPlaying={isPlaying}
              onTogglePlay={handleTogglePlay}
              onStepFrame={handleStepFrame}
              onScrubFrame={handleScrubFrame}
              onSelectShot={handleSelectShot}
              onSelectPreviewQuality={handleSelectPreviewQuality}
              onSelectPreviewFpsCap={setPreviewFpsCap}
              onRetry={() => void bootstrapEngine()}
            />

            <div className="flex flex-col gap-6 min-w-0">
              <div className="space-y-1">
                <h1
                  className="text-xl sm:text-2xl font-extrabold tracking-tight text-[#f3f4f6]"
                  style={{ fontFamily: 'var(--font-display)', textWrap: 'balance' }}
                >
                  {activeStory.judul || 'Render Cerita 9:16'}
                </h1>
                <p className="text-sm text-[#9aa3ad] leading-relaxed">
                  Putar pratinjau bersama suara narator, edit <span className="font-mono text-[#d1d5db]">cerita.json</span>,
                  lalu render langsung menjadi MP4 H.264 + AAC di browser.
                </p>
              </div>

              <AudioPanel
                audioAsset={audioAsset}
                effectiveAudioUrl={effectiveAudioUrl}
                effectiveAudioDuration={effectiveAudioDuration}
                isArranged={Boolean(arrangedBuffer)}
                arrangeNotice={arrangeNotice}
                story={activeStory}
                videoDurationSeconds={timeline.totalSeconds}
                audioError={audioError}
                isDecoding={isDecodingAudio}
                disabled={isRendering}
                audioRef={audioRef}
                onUploadFile={(file) => void handleUploadAudio(file)}
                onRemoveAudio={handleRemoveAudio}
                onApplyArrangement={handleApplyAudioArrangement}
                onResetArrangement={handleResetAudioArrangement}
              />

              <RenderPanel
                timeline={timeline}
                engineReady={engineStatus === 'ready'}
                previewSize={previewSize}
                isReducedPreview={
                  previewSize[0] !== timeline.width || previewSize[1] !== timeline.height
                }
                hasAudio={Boolean(audioAsset)}
                h264Supported={h264Supported}
                h264Reason={h264Reason}
                renderState={renderState}
                progress={renderProgress}
                wakeLockActive={wakeLockActive}
                errorMessage={renderError}
                result={renderResult}
                onStartRender={() => void handleStartRender()}
                onCancelRender={handleCancelRender}
              />

              <StoryEditor
                editorText={editorText}
                isDirty={isDirty}
                uploadedFileName={uploadedFileName}
                validationError={validationError}
                applyNotice={applyNotice}
                engineReady={engineStatus === 'ready' && !isRendering}
                onChangeText={(val) => {
                  setEditorText(val);
                  if (applyNotice) setApplyNotice(null);
                }}
                onUploadFile={(file) => void handleUploadFile(file)}
                onApply={() => applyStoryText(editorText)}
                onResetSample={handleResetSample}
              />

              <StageControls
                story={activeStory}
                timeline={timeline}
                activeShotIndex={activeShotIndex}
                engineReady={engineStatus === 'ready' && !isRendering}
                capabilities={capabilities}
                onSelectShot={handleSelectShot}
              />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
