import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Captions,
  ExternalLink,
  Hand,
  Lock,
  Mic,
  MicOff,
  Moon,
  PhoneCall,
  PhoneOff,
  RotateCcw,
  Settings,
  Sun,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  GroundedSource,
  UserSettings,
  VoiceName,
  getLanguageOption,
} from './types/chat';
import {
  clearLegacyStorageKeys,
  readLocalSettings,
  resetVoiceSettings,
  saveLocalSettings,
} from './utils/localDeviceStorage';
import { FatimaLogo } from './components/FatimaLogo';
import { AvatarPhase, FatimaAvatar } from './components/FatimaAvatar';
import { LiveSoundWave } from './components/LiveSoundWave';
import { VoiceSettingsModal } from './components/VoiceSettingsModal';
import { PrivacyPolicyModal } from './components/PrivacyPolicyModal';
import { OwnerProfileModal } from './components/OwnerProfileModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallBanner';
import {
  EMOTION_LABELS,
  inferEmotionFromConversation,
} from './utils/emotion';
import {
  AdaptiveVadProcessor,
  FilteredMicChain,
  createMicAudioConstraints,
  createNoiseFilterChain,
} from './utils/voiceActivity';

export type CallPhase =
  | 'standby'
  | 'connecting'
  | 'reconnecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'error';

interface VoiceCaptionEntry {
  id: string;
  role: 'user' | 'model';
  text: string;
  sources?: GroundedSource[];
}

function getSafeHref(uri?: string): string | null {
  if (!uri) return null;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

const SILENCE_2048_PCM16_B64 = (() => {
  const bytes = new Uint8Array(2048 * 2);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
})();

function downsampleAndEncodePcm16(
  input: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = 16000
): string {
  let samples: Float32Array;
  if (sourceSampleRate === targetSampleRate) {
    samples = input;
  } else {
    const ratio = sourceSampleRate / targetSampleRate;
    const newLength = Math.max(1, Math.round(input.length / ratio));
    samples = new Float32Array(newLength);
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < newLength) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
        accum += input[i];
        count++;
      }
      samples[offsetResult] = count > 0 ? accum / count : 0;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
  }

  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodePcm24kToFloat32(base64: string): Float32Array {
  try {
    const binary = atob(base64);
    const byteLen = binary.length;
    const sampleCount = Math.floor(byteLen / 2);
    if (sampleCount <= 0) return new Float32Array(0);
    const bytes = new Uint8Array(sampleCount * 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const float32 = new Float32Array(sampleCount);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }
    return float32;
  } catch {
    return new Float32Array(0);
  }
}

export default function App() {
  const [settings, setSettings] = useState<UserSettings>(() => {
    clearLegacyStorageKeys();
    return readLocalSettings();
  });

  const [phase, setPhase] = useState<CallPhase>('standby');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState(false);
  const [vadSpeechActive, setVadSpeechActive] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);

  const [captions, setCaptions] = useState<VoiceCaptionEntry[]>([]);
  const [liveInputDraft, setLiveInputDraft] = useState('');
  const [liveOutputDraft, setLiveOutputDraft] = useState('');
  const [toolStatus, setToolStatus] = useState('');
  const [liveSources, setLiveSources] = useState<GroundedSource[]>([]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [ownerModalOpen, setOwnerModalOpen] = useState(false);
  // Owner authentication token is held strictly in JS memory (never localStorage/sessionStorage)
  const [ownerToken, setOwnerToken] = useState<string | null>(null);
  const ownerTokenRef = useRef<string | null>(null);

  // Real-time audio & WebSocket refs
  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micChainRef = useRef<FilteredMicChain | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const activeAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputGainRef = useRef<GainNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const avatarAudioLevelRef = useRef<number>(0);
  const vadRef = useRef<AdaptiveVadProcessor>(
    new AdaptiveVadProcessor(settings.vadSensitivity || 'balanced', {
      thresholdOffset: settings.vadThresholdOffset ?? 0,
      initialNoiseFloor: settings.calibratedNoiseFloor,
    })
  );
  const vadSpeechRef = useRef(false);
  const trailingSilenceRemainingRef = useRef(0);

  const sessionActiveRef = useRef(false);
  const userEndedRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectCountRef = useRef(0);
  const greetedSessionRef = useRef(false);

  // Smart turn & playback completion tracking
  const resumptionHandleRef = useRef<string | undefined>(undefined);
  const incompleteAiDraftRef = useRef('');
  const serverTurnCompleteRef = useRef(true);
  const activeModelTurnIdRef = useRef<number | null>(null);
  const lastAudioSeqRef = useRef(-1);
  const postPlaybackEchoGuardUntilRef = useRef(0);

  const isMicMutedRef = useRef(isMicMuted);
  const isSpeakerMutedRef = useRef(isSpeakerMuted);
  const phaseRef = useRef<CallPhase>(phase);
  const userDraftRef = useRef('');
  const aiDraftRef = useRef('');
  const liveSourcesRef = useRef<GroundedSource[]>([]);
  const captionsHistoryRef = useRef<VoiceCaptionEntry[]>([]);
  const captionsEndRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef(settings);

  useEffect(() => {
    settingsRef.current = settings;
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveLocalSettings(settings);
    vadRef.current.setSensitivity(settings.vadSensitivity || 'balanced');
    vadRef.current.setThresholdOffset(settings.vadThresholdOffset ?? 0);
    vadRef.current.setCalibratedNoiseFloor(settings.calibratedNoiseFloor);
  }, [settings]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
    if (
      phaseRef.current !== 'standby' &&
      phaseRef.current !== 'connecting' &&
      phaseRef.current !== 'reconnecting' &&
      phaseRef.current !== 'error'
    ) {
      if (isMicMuted && activeSourcesRef.current.size === 0) {
        setPhase('muted');
      } else if (!isMicMuted && phaseRef.current === 'muted') {
        setPhase('listening');
      }
    }
  }, [isMicMuted]);

  useEffect(() => {
    isSpeakerMutedRef.current = isSpeakerMuted;
    if (outputGainRef.current && outputCtxRef.current) {
      outputGainRef.current.gain.setTargetAtTime(
        isSpeakerMuted ? 0 : 1,
        outputCtxRef.current.currentTime,
        0.02
      );
    }
  }, [isSpeakerMuted]);

  useEffect(() => {
    phaseRef.current = phase;
    activeAnalyserRef.current =
      activeSourcesRef.current.size > 0 && !isSpeakerMutedRef.current
        ? outputAnalyserRef.current
        : !isMicMutedRef.current && phase !== 'standby' && phase !== 'error'
          ? inputAnalyserRef.current
          : null;
  }, [phase, isMicMuted, isSpeakerMuted]);

  useEffect(() => {
    captionsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [captions, liveInputDraft, liveOutputDraft]);

  // Call duration timer
  const inActiveCall = phase !== 'standby' && phase !== 'error';
  useEffect(() => {
    if (!inActiveCall) {
      setCallSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setCallSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [inActiveCall]);

  const stopAllOutputAudio = useCallback(() => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Already stopped
      }
    });
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    avatarAudioLevelRef.current = 0;
    activeAnalyserRef.current = !isMicMutedRef.current ? inputAnalyserRef.current : null;
  }, []);

  const flushCompletedTurn = useCallback(() => {
    const u = userDraftRef.current.trim();
    const a = aiDraftRef.current.trim();
    const turnSources = liveSourcesRef.current;
    if (u || a) {
      setCaptions((prev) => {
        const next = [...prev];
        if (u) next.push({ id: crypto.randomUUID(), role: 'user', text: u });
        if (a) {
          next.push({
            id: crypto.randomUUID(),
            role: 'model',
            text: a,
            sources: turnSources.length > 0 ? turnSources : undefined,
          });
        }
        const bounded = next.slice(-16);
        captionsHistoryRef.current = bounded;
        return bounded;
      });
    }
    userDraftRef.current = '';
    aiDraftRef.current = '';
    incompleteAiDraftRef.current = '';
    liveSourcesRef.current = [];
    setLiveInputDraft('');
    setLiveOutputDraft('');
    setLiveSources([]);
    setToolStatus('');
  }, []);

  const finalizePlaybackTurnIfReady = useCallback(() => {
    if (!sessionActiveRef.current) return;
    if (!serverTurnCompleteRef.current) return;
    if (activeSourcesRef.current.size > 0) return;

    const finishedTurnId = activeModelTurnIdRef.current;
    if (
      finishedTurnId !== null &&
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(
        JSON.stringify({ type: 'playbackComplete', turnId: finishedTurnId })
      );
    }

    activeModelTurnIdRef.current = null;
    lastAudioSeqRef.current = -1;
    postPlaybackEchoGuardUntilRef.current = performance.now() + 280;
    flushCompletedTurn();
    activeAnalyserRef.current = !isMicMutedRef.current ? inputAnalyserRef.current : null;
    setPhase(isMicMutedRef.current ? 'muted' : 'listening');
  }, [flushCompletedTurn]);

  const teardownSession = useCallback(() => {
    sessionActiveRef.current = false;
    serverTurnCompleteRef.current = true;
    activeModelTurnIdRef.current = null;
    lastAudioSeqRef.current = -1;
    postPlaybackEchoGuardUntilRef.current = 0;
    setToolStatus('');
    liveSourcesRef.current = [];
    setLiveSources([]);
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    stopAllOutputAudio();

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
        processorRef.current.onaudioprocess = null;
      } catch {
        // Ignore
      }
      processorRef.current = null;
    }
    if (micChainRef.current) {
      micChainRef.current.dispose();
      micChainRef.current = null;
    }
    vadRef.current.reset(settingsRef.current.calibratedNoiseFloor);
    vadSpeechRef.current = false;
    trailingSilenceRemainingRef.current = 0;
    setVadSpeechActive(false);

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // Ignore
      }
      wsRef.current = null;
    }

    inputAnalyserRef.current = null;
    outputAnalyserRef.current = null;
    activeAnalyserRef.current = null;
    outputGainRef.current = null;
    avatarAudioLevelRef.current = 0;
  }, [stopAllOutputAudio]);

  useEffect(() => {
    return () => {
      userEndedRef.current = true;
      teardownSession();
    };
  }, [teardownSession]);

  const playPcm24kChunk = useCallback(
    (base64Audio: string, turnId?: number, seq?: number) => {
      const ctx = outputCtxRef.current;
      const gainNode = outputGainRef.current;
      if (!ctx || !gainNode || !sessionActiveRef.current) return;

      if (typeof turnId === 'number') {
        if (activeModelTurnIdRef.current !== turnId) {
          activeModelTurnIdRef.current = turnId;
          lastAudioSeqRef.current = -1;
        }
        if (typeof seq === 'number') {
          if (seq <= lastAudioSeqRef.current) return;
          lastAudioSeqRef.current = seq;
        }
      }

      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      const float32 = decodePcm24kToFloat32(base64Audio);
      if (float32.length === 0) return;

      const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
      audioBuffer.copyToChannel(float32 as Float32Array<ArrayBuffer>, 0);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(gainNode);

      const now = ctx.currentTime;
      const isInitialOrAfterGap = activeSourcesRef.current.size === 0;
      const jitterPad = isInitialOrAfterGap ? 0.025 : 0.004;
      const startTime = Math.max(now + jitterPad, nextStartTimeRef.current);
      nextStartTimeRef.current = startTime + audioBuffer.duration;

      activeSourcesRef.current.add(source);
      activeAnalyserRef.current = !isSpeakerMutedRef.current
        ? outputAnalyserRef.current
        : null;
      setPhase('speaking');

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0 && sessionActiveRef.current) {
          if (serverTurnCompleteRef.current) {
            finalizePlaybackTurnIfReady();
          }
        }
      };

      source.start(startTime);
    },
    [finalizePlaybackTurnIfReady]
  );

  const connectVoiceCall = useCallback(
    async (
      options?: {
        voiceOverride?: VoiceName;
        languageOverride?: string;
        isReconnect?: boolean;
        preUnlockedInputCtx?: AudioContext;
        preUnlockedOutputCtx?: AudioContext;
      }
    ) => {
      const preIn = options?.preUnlockedInputCtx;
      const preOut = options?.preUnlockedOutputCtx;
      const preservedIncompleteText = options?.isReconnect
        ? incompleteAiDraftRef.current
        : '';

      // Preserve pre-unlocked contexts created synchronously inside the user click
      if (preIn || preOut) {
        if (inputCtxRef.current && inputCtxRef.current !== preIn) {
          inputCtxRef.current.close().catch(() => {});
          inputCtxRef.current = null;
        }
        if (outputCtxRef.current && outputCtxRef.current !== preOut) {
          outputCtxRef.current.close().catch(() => {});
          outputCtxRef.current = null;
        }
        if (wsRef.current) {
          try {
            wsRef.current.close();
          } catch {
            // Ignore
          }
          wsRef.current = null;
        }
      } else {
        teardownSession();
      }

      userEndedRef.current = false;
      sessionActiveRef.current = true;
      serverTurnCompleteRef.current = true;
      setErrorMsg(null);
      setPhase(options?.isReconnect ? 'reconnecting' : 'connecting');
      userDraftRef.current = '';
      if (!options?.isReconnect) {
        aiDraftRef.current = '';
        incompleteAiDraftRef.current = '';
        resumptionHandleRef.current = undefined;
        setLiveOutputDraft('');
      } else {
        incompleteAiDraftRef.current = preservedIncompleteText;
      }
      setLiveInputDraft('');

      if (!navigator.mediaDevices?.getUserMedia) {
        teardownSession();
        setErrorMsg(
          'مائیکروفون اس براؤزر میں دستیاب نہیں ہے۔ براہ کرم مائیکروفون سپورٹ والا جدید براؤزر استعمال کریں۔'
        );
        setPhase('error');
        return;
      }

      try {
        const inputCtx = preIn ?? new AudioContext({ sampleRate: 16000 });
        const outputCtx = preOut ?? new AudioContext({ sampleRate: 24000 });
        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;

        if (inputCtx.state === 'suspended') {
          await inputCtx.resume().catch(() => {});
        }
        if (outputCtx.state === 'suspended') {
          await outputCtx.resume().catch(() => {});
        }

        // Request microphone with echo cancellation, noise suppression, and auto gain control
        const stream = await navigator.mediaDevices.getUserMedia(
          createMicAudioConstraints()
        );

        if (!sessionActiveRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;

        const outputGain = outputCtx.createGain();
        outputGain.gain.value = isSpeakerMutedRef.current ? 0 : 1;
        const outputAnalyser = outputCtx.createAnalyser();
        outputAnalyser.fftSize = 128;
        outputAnalyser.smoothingTimeConstant = 0.72;
        outputGain.connect(outputAnalyser);
        outputAnalyser.connect(outputCtx.destination);
        outputGainRef.current = outputGain;
        outputAnalyserRef.current = outputAnalyser;

        const micSource = inputCtx.createMediaStreamSource(stream);
        const curSettings = settingsRef.current;
        const filteredChain = createNoiseFilterChain(
          inputCtx,
          micSource,
          curSettings.noiseFilteringEnabled !== false
        );
        micChainRef.current = filteredChain;
        vadRef.current.setSensitivity(curSettings.vadSensitivity || 'balanced');
        vadRef.current.setThresholdOffset(curSettings.vadThresholdOffset ?? 0);
        vadRef.current.reset(curSettings.calibratedNoiseFloor);

        const inputAnalyser = filteredChain.analyser;
        inputAnalyserRef.current = inputAnalyser;
        activeAnalyserRef.current = inputAnalyser;

        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;
        const processor = inputCtx.createScriptProcessor(2048, 1, 1);
        processorRef.current = processor;
        filteredChain.outputNode.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/api/live`);
        wsRef.current = ws;

        const scheduleReconnect = (reason: string) => {
          if (userEndedRef.current || !sessionActiveRef.current) return;
          if (reconnectCountRef.current < 3) {
            const attempt = reconnectCountRef.current + 1;
            reconnectCountRef.current = attempt;
            setPhase('reconnecting');
            setErrorMsg(null);
            reconnectTimerRef.current = window.setTimeout(() => {
              if (!userEndedRef.current) {
                void connectVoiceCall({
                  voiceOverride: options?.voiceOverride,
                  languageOverride: options?.languageOverride,
                  isReconnect: true,
                });
              }
            }, attempt * 1000);
          } else {
            teardownSession();
            setErrorMsg(reason);
            setPhase('error');
          }
        };

        ws.onopen = () => {
          if (!sessionActiveRef.current) {
            ws.close();
            return;
          }
          const latestSettings = settingsRef.current;
          ws.send(
            JSON.stringify({
              type: 'init',
              voiceName: options?.voiceOverride ?? latestSettings.voiceName,
              voiceTone: latestSettings.voiceTone,
              userProfile: latestSettings,
              activeLanguage:
                options?.languageOverride ?? latestSettings.preferredLanguage,
              history: captionsHistoryRef.current
                .slice(-8)
                .map((m) => ({ role: m.role, text: m.text })),
              resumptionHandle: resumptionHandleRef.current,
              incompleteAssistantText: incompleteAiDraftRef.current || undefined,
              ownerToken: ownerTokenRef.current || undefined,
            })
          );
        };

        ws.onmessage = (event) => {
          if (!sessionActiveRef.current) return;
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              data?: string;
              text?: string;
              name?: string;
              label?: string;
              handle?: string;
              turnId?: number;
              seq?: number;
              activeLanguage?: string;
              sources?: GroundedSource[];
              isFinal?: boolean;
              message?: string;
            };

            if (msg.type === 'sessionHandle' && msg.handle) {
              resumptionHandleRef.current = msg.handle;
            } else if (msg.type === 'resumingResponse') {
              serverTurnCompleteRef.current = false;
              if (activeSourcesRef.current.size === 0) {
                setPhase('thinking');
              }
            } else if (msg.type === 'profileUpdated' && typeof msg.name === 'string') {
              setSettings((prev) => ({ ...prev, name: msg.name! }));
            } else if (msg.type === 'languageUpdated' && msg.activeLanguage) {
              setSettings((prev) => ({
                ...prev,
                preferredLanguage: msg.activeLanguage!,
              }));
            } else if (msg.type === 'toolActivity') {
              setToolStatus(msg.label || '');
              if (msg.label) {
                serverTurnCompleteRef.current = false;
                if (activeSourcesRef.current.size === 0) {
                  setPhase('thinking');
                }
              }
            } else if (msg.type === 'sources' && Array.isArray(msg.sources)) {
              const sanitized = msg.sources.filter((s) => Boolean(getSafeHref(s?.uri)));
              if (sanitized.length > 0) {
                const merged = [...liveSourcesRef.current];
                for (const s of sanitized) {
                  if (!merged.some((m) => m.uri === s.uri)) {
                    merged.push(s);
                  }
                }
                const bounded = merged.slice(0, 6);
                liveSourcesRef.current = bounded;
                setLiveSources(bounded);
              }
            } else if (msg.type === 'ready') {
              reconnectCountRef.current = 0;
              if (activeSourcesRef.current.size === 0 && serverTurnCompleteRef.current) {
                setPhase(isMicMutedRef.current ? 'muted' : 'listening');
              }
              if (!greetedSessionRef.current && ws.readyState === WebSocket.OPEN) {
                greetedSessionRef.current = true;
                serverTurnCompleteRef.current = false;
                ws.send(
                  JSON.stringify({
                    type: 'greet',
                    userName: settingsRef.current.name,
                    activeLanguage:
                      options?.languageOverride ?? settingsRef.current.preferredLanguage,
                  })
                );
              }
            } else if (msg.type === 'audio' && msg.data) {
              serverTurnCompleteRef.current = false;
              setToolStatus('');
              playPcm24kChunk(msg.data, msg.turnId, msg.seq);
            } else if (msg.type === 'interrupted') {
              serverTurnCompleteRef.current = true;
              activeModelTurnIdRef.current = null;
              lastAudioSeqRef.current = -1;
              stopAllOutputAudio();
              flushCompletedTurn();
              setPhase(isMicMutedRef.current ? 'muted' : 'listening');
            } else if (msg.type === 'inputTranscript' && msg.text) {
              if (msg.isFinal) {
                const combined = userDraftRef.current
                  ? `${userDraftRef.current} ${msg.text}`.trim()
                  : msg.text.trim();
                userDraftRef.current = combined;
                setLiveInputDraft(combined);
                if (
                  activeSourcesRef.current.size === 0 &&
                  serverTurnCompleteRef.current
                ) {
                  setPhase('thinking');
                }
              } else {
                setLiveInputDraft(msg.text);
              }
            } else if (msg.type === 'outputTranscript' && msg.text) {
              serverTurnCompleteRef.current = false;
              aiDraftRef.current += msg.text;
              incompleteAiDraftRef.current = aiDraftRef.current;
              setLiveOutputDraft(aiDraftRef.current);
            } else if (msg.type === 'turnComplete') {
              serverTurnCompleteRef.current = true;
              incompleteAiDraftRef.current = '';
              finalizePlaybackTurnIfReady();
            } else if (msg.type === 'error') {
              const errLower = (msg.message || '').toLowerCase();
              const isNonRetryable =
                errLower.includes('quota') ||
                errLower.includes('billing') ||
                errLower.includes('api key') ||
                errLower.includes('permission');
              if (isNonRetryable) {
                teardownSession();
                setErrorMsg(
                  msg.message || 'Live voice session requires an active Gemini API key.'
                );
                setPhase('error');
              } else {
                scheduleReconnect(
                  msg.message || 'آواز کے رابطے میں عارضی مسئلہ آیا ہے۔'
                );
              }
            } else if (msg.type === 'closed') {
              scheduleReconnect('آواز کی کال منقطع ہو گئی۔');
            }
          } catch {
            // Ignore malformed JSON frames
          }
        };

        ws.onerror = () => {
          scheduleReconnect('وائس سرور سے رابطہ ممکن نہ ہو سکا۔');
        };

        // Stream filtered 16kHz PCM mic audio with Smart Turn Management & Speaking Echo Gate
        processor.onaudioprocess = (e) => {
          if (!sessionActiveRef.current || isMicMutedRef.current) return;
          if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

          const channelData = e.inputBuffer.getChannelData(0);
          const base64 = downsampleAndEncodePcm16(
            channelData,
            inputCtx.sampleRate,
            16000
          );

          const vadDecision = vadRef.current.processFrame(
            channelData,
            base64,
            inputAnalyserRef.current,
            inputCtx.sampleRate
          );

          if (vadDecision.snapshot.isSpeechDetected !== vadSpeechRef.current) {
            vadSpeechRef.current = vadDecision.snapshot.isSpeechDetected;
            setVadSpeechActive(vadDecision.snapshot.isSpeechDetected);
          }

          const fatimaOutputOrEchoGuardActive =
            activeSourcesRef.current.size > 0 ||
            !serverTurnCompleteRef.current ||
            performance.now() < postPlaybackEchoGuardUntilRef.current;

          if (fatimaOutputOrEchoGuardActive) {
            // Protect active spoken answer from echo, fan, keyboard, or low ambient sounds.
            // Allow interruption ONLY when deliberate sustained direct speech (>=512ms) is confirmed.
            if (vadDecision.isDeliberateBargeIn && activeSourcesRef.current.size > 0) {
              serverTurnCompleteRef.current = true;
              activeModelTurnIdRef.current = null;
              lastAudioSeqRef.current = -1;
              postPlaybackEchoGuardUntilRef.current = 0;
              stopAllOutputAudio();
              flushCompletedTurn();
              wsRef.current.send(
                JSON.stringify({ type: 'interrupt', reason: 'user_voice' })
              );
              setPhase('listening');
              for (const preRoll of vadDecision.bufferedFramesToFlush) {
                wsRef.current.send(JSON.stringify({ type: 'audio', data: preRoll }));
              }
              wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
            }
            return;
          }

          if (vadDecision.speechEnded) {
            // Send 9 frames (~1.15s) of trailing silence after complete user sentence & pause
            trailingSilenceRemainingRef.current = 9;
            if (activeSourcesRef.current.size === 0 && !isMicMutedRef.current) {
              setPhase('thinking');
            }
          }

          if (!vadDecision.shouldTransmit) {
            if (trailingSilenceRemainingRef.current > 0) {
              trailingSilenceRemainingRef.current--;
              wsRef.current.send(
                JSON.stringify({ type: 'audio', data: SILENCE_2048_PCM16_B64 })
              );
            }
            return;
          }

          trailingSilenceRemainingRef.current = 0;

          for (const preRoll of vadDecision.bufferedFramesToFlush) {
            wsRef.current.send(JSON.stringify({ type: 'audio', data: preRoll }));
          }
          wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
        };
      } catch (err) {
        teardownSession();
        const errName = (err as Error)?.name || '';
        setErrorMsg(
          errName === 'NotAllowedError' || errName === 'PermissionDeniedError'
            ? 'مائیکروفون کی اجازت نہیں ملی۔ براہ کرم براؤزر سیٹنگز میں مائیکروفون کی اجازت دیں۔'
            : 'مائیکروفون تک رسائی حاصل نہیں ہو سکی۔ براہ کرم اپنا مائیکروفون چیک کریں۔'
        );
        setPhase('error');
      }
    },
    [
      finalizePlaybackTurnIfReady,
      flushCompletedTurn,
      playPcm24kChunk,
      stopAllOutputAudio,
      teardownSession,
    ]
  );

  const handleStartVoiceCall = () => {
    // Synchronously unlock both AudioContexts inside user gesture so Chrome/Safari plays audio reliably
    let unlockedIn: AudioContext | undefined;
    let unlockedOut: AudioContext | undefined;
    try {
      unlockedIn = new AudioContext({ sampleRate: 16000 });
      unlockedOut = new AudioContext({ sampleRate: 24000 });
      void unlockedIn.resume().catch(() => {});
      void unlockedOut.resume().catch(() => {});

      const silentBuf = unlockedOut.createBuffer(1, 1, 24000);
      const silentSrc = unlockedOut.createBufferSource();
      silentSrc.buffer = silentBuf;
      silentSrc.connect(unlockedOut.destination);
      silentSrc.start(0);
    } catch {
      // Fall back to creating inside connectVoiceCall
    }

    greetedSessionRef.current = false;
    reconnectCountRef.current = 0;
    captionsHistoryRef.current = [];
    setCaptions([]);
    setIsMicMuted(false);
    setIsSpeakerMuted(false);

    void connectVoiceCall({
      preUnlockedInputCtx: unlockedIn,
      preUnlockedOutputCtx: unlockedOut,
    });
  };

  const handleEndCall = () => {
    userEndedRef.current = true;
    serverTurnCompleteRef.current = true;
    flushCompletedTurn();
    teardownSession();
    setPhase('standby');
    setErrorMsg(null);
  };

  const handleManualInterrupt = () => {
    serverTurnCompleteRef.current = true;
    activeModelTurnIdRef.current = null;
    lastAudioSeqRef.current = -1;
    postPlaybackEchoGuardUntilRef.current = 0;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'interrupt', reason: 'button' }));
    }
    stopAllOutputAudio();
    flushCompletedTurn();
    setPhase(isMicMuted ? 'muted' : 'listening');
  };

  const handleUpdateSettings = (next: UserSettings) => {
    const voiceChanged = next.voiceName !== settings.voiceName;
    const langChanged = next.preferredLanguage !== settings.preferredLanguage;
    const filterChanged = next.noiseFilteringEnabled !== settings.noiseFilteringEnabled;
    setSettings(next);

    if (
      sessionActiveRef.current &&
      (voiceChanged || langChanged || filterChanged)
    ) {
      greetedSessionRef.current = true;
      reconnectCountRef.current = 0;
      void connectVoiceCall({
        voiceOverride: next.voiceName,
        languageOverride: next.preferredLanguage,
      });
    }
  };

  const handleOwnerTokenChange = useCallback(
    (nextToken: string | null) => {
      ownerTokenRef.current = nextToken;
      setOwnerToken(nextToken);
      if (sessionActiveRef.current) {
        greetedSessionRef.current = true;
        reconnectCountRef.current = 0;
        void connectVoiceCall({
          voiceOverride: settingsRef.current.voiceName,
          languageOverride: settingsRef.current.preferredLanguage,
        });
      }
    },
    [connectVoiceCall]
  );

  const handleAudioLevelSample = useCallback((level: number) => {
    avatarAudioLevelRef.current = level;
  }, []);

  const avatarPhase: AvatarPhase =
    phase === 'speaking'
      ? 'speaking'
      : phase === 'listening'
        ? 'listening'
        : phase === 'thinking' || phase === 'connecting' || phase === 'reconnecting'
          ? 'thinking'
          : phase === 'muted'
            ? 'muted'
            : phase === 'error'
              ? 'error'
              : 'idle';

  const currentEmotion = useMemo(() => {
    const latestAi =
      liveOutputDraft ||
      [...captions].reverse().find((c) => c.role === 'model')?.text ||
      '';
    const latestUser =
      liveInputDraft ||
      [...captions].reverse().find((c) => c.role === 'user')?.text ||
      '';
    return inferEmotionFromConversation(latestAi, settings.voiceTone, latestUser);
  }, [captions, liveInputDraft, liveOutputDraft, settings.voiceTone]);

  const activeLangOption = getLanguageOption(settings.preferredLanguage);
  const mins = String(Math.floor(callSeconds / 60)).padStart(2, '0');
  const secs = String(callSeconds % 60).padStart(2, '0');

  const phaseHeadline =
    phase === 'standby'
      ? 'ZARA AI · زہرہ'
      : phase === 'connecting'
        ? 'رابطہ ہو رہا ہے...'
        : phase === 'reconnecting'
          ? 'دوبارہ رابطہ ہو رہا ہے...'
          : phase === 'speaking'
            ? 'Speaking · زہرہ بول رہی ہے'
            : phase === 'thinking'
              ? 'Thinking · زہرہ سوچ رہی ہے...'
              : phase === 'muted'
                ? 'Microphone Muted · مائیک بند ہے'
                : phase === 'error'
                  ? 'Connection Issue · رابطے میں مسئلہ'
                  : vadSpeechActive
                    ? 'Listening · آپ کی آواز سنی جا رہی ہے'
                    : 'Listening · زہرہ سن رہی ہے';

  const phaseSubline =
    phase === 'standby'
      ? 'السلام علیکم! آج میں آپ کی کیا مدد کر سکتی ہوں؟ — بات کرنے کے لیے کال شروع کریں'
      : phase === 'speaking'
        ? 'بول کر یا Interrupt دبا کر کسی بھی وقت روکیں'
        : phase === 'listening'
          ? `${activeLangOption.label} (${activeLangOption.nativeLabel}) · دو طرفہ لائیو گفتگو جاری ہے`
          : phase === 'thinking'
            ? 'آپ کی بات سمجھ کر جواب تیار ہو رہا ہے'
            : phase === 'muted'
              ? 'بات جاری رکھنے کے لیے مائیک آن کریں'
              : phase === 'error'
                ? 'نیچے Retry دبا کر دوبارہ کوشش کریں'
                : 'لائیو آڈیو شروع ہو رہا ہے...';

  return (
    <div className="flex min-h-dvh flex-col bg-[#FAFAFA] text-neutral-900 dark:bg-[#080E12] dark:text-neutral-100">
      {/* Compact Header */}
      <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-neutral-200/80 px-4 dark:border-neutral-800/80 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <FatimaLogo size={32} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-display text-base font-bold tracking-tight text-neutral-900 dark:text-white whitespace-nowrap">
                ZARA AI
              </span>
              <span aria-hidden="true" className="text-neutral-400">
                ·
              </span>
              <span className="truncate text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {activeLangOption.label} ({activeLangOption.nativeLabel})
              </span>
              {inActiveCall && (
                <>
                  <span aria-hidden="true" className="text-neutral-400">
                    ·
                  </span>
                  <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
                    {mins}:{secs}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <PWAInstallButton compact />

          <button
            type="button"
            onClick={() =>
              setSettings((prev) => ({
                ...prev,
                showCaptions: !prev.showCaptions,
              }))
            }
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              settings.showCaptions
                ? 'border-teal-600/40 bg-teal-50 text-teal-800 dark:border-teal-500/40 dark:bg-teal-950/50 dark:text-teal-300'
                : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-neutral-800 dark:bg-[#151921] dark:text-neutral-300 dark:hover:bg-neutral-800'
            }`}
            aria-label="Toggle live captions"
            title="Live Captions"
          >
            <Captions className="h-4 w-4" />
            <span className="hidden sm:inline">Captions</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setSettings((prev) => ({
                ...prev,
                theme: prev.theme === 'dark' ? 'light' : 'dark',
              }))
            }
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-600 transition-colors hover:bg-neutral-100 dark:border-neutral-800 dark:bg-[#151921] dark:text-neutral-300 dark:hover:bg-neutral-800"
            aria-label={settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title="Toggle Theme"
          >
            {settings.theme === 'dark' ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setOwnerModalOpen(true)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              ownerToken
                ? 'border-emerald-600/40 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-300'
                : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-neutral-800 dark:bg-[#151921] dark:text-neutral-300 dark:hover:bg-neutral-800'
            }`}
            aria-label={ownerToken ? 'Hafiz Zia Owner Profile Unlocked' : 'Owner Profile Lock'}
            title="Hafiz Zia Owner Profile & Memory"
          >
            {ownerToken ? (
              <Unlock className="h-3.5 w-3.5" />
            ) : (
              <Lock className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Owner</span>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-800 dark:bg-[#151921] dark:text-neutral-200 dark:hover:bg-neutral-800"
            aria-label="Open ZARA voice settings"
            title="Voice Settings"
          >
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </header>

      {/* Main Real-Time Voice Stage */}
      <main className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col items-center justify-between px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center">
          {/* 3D Islamic Holographic Avatar */}
          <button
            type="button"
            onClick={() => {
              if (phase === 'standby') {
                handleStartVoiceCall();
              } else if (phase === 'speaking') {
                handleManualInterrupt();
              } else if (phase === 'error') {
                handleStartVoiceCall();
              }
            }}
            className="relative rounded-full transition-transform duration-200 hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            aria-label={
              phase === 'standby'
                ? 'Start Voice Call with ZARA AI'
                : phase === 'speaking'
                  ? 'Tap to interrupt ZARA AI'
                  : phase === 'error'
                    ? 'Retry voice call with ZARA AI'
                    : 'ZARA AI holographic avatar'
            }
          >
            <FatimaAvatar
              size={phase === 'standby' ? 216 : 194}
              phase={avatarPhase}
              emotion={currentEmotion}
              audioLevelRef={avatarAudioLevelRef}
            />
          </button>

          {/* Status Headlines (Listening / Thinking / Speaking) */}
          <div className="mt-5 text-center">
            <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900 dark:text-white sm:text-3xl">
              {phaseHeadline}
            </h1>
            <p
              dir="auto"
              className="mt-1.5 text-sm text-neutral-600 dark:text-neutral-400"
            >
              {toolStatus || phaseSubline}
            </p>
            {phase !== 'standby' && phase !== 'error' && (
              <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {EMOTION_LABELS[currentEmotion]} · {settings.voiceName === 'Zephyr' ? 'Bright Female Voice' : 'Warm Female Voice'}
              </p>
            )}
          </div>

          {/* Animated Live Sound Waves */}
          <div className="mt-5 flex w-full justify-center px-2">
            <LiveSoundWave
              analyserRef={activeAnalyserRef}
              phase={avatarPhase}
              isMuted={
                phase === 'standby' ||
                (phase === 'muted' && isMicMuted) ||
                (phase === 'speaking' && isSpeakerMuted)
              }
              onLevelSample={handleAudioLevelSample}
              height={54}
              barCount={32}
            />
          </div>

          {/* Error Notice with Retry */}
          {errorMsg && (
            <div
              role="alert"
              className="mt-4 flex w-full max-w-md flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span dir="auto">{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={handleStartVoiceCall}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Retry</span>
              </button>
            </div>
          )}

          {/* Optional Voice Captions & Verified Reference Links (No typing or text input) */}
          {settings.showCaptions &&
            (captions.length > 0 || liveInputDraft || liveOutputDraft || liveSources.length > 0) && (
              <div className="mt-5 max-h-44 w-full max-w-lg overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-4 shadow-xs dark:border-neutral-800 dark:bg-[#151921]">
                <div className="space-y-2 text-sm">
                  {captions.slice(-5).map((entry) => (
                    <div key={entry.id}>
                      <div
                        dir="auto"
                        className={`leading-relaxed ${
                          entry.role === 'user'
                            ? 'text-neutral-500 dark:text-neutral-400'
                            : 'text-neutral-900 dark:text-neutral-100'
                        }`}
                      >
                        <span className="font-semibold">
                          {entry.role === 'user' ? 'آپ: ' : 'ZARA: '}
                        </span>
                        <span>{entry.text}</span>
                      </div>
                      {entry.sources && entry.sources.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {entry.sources.map((src) => {
                            const href = getSafeHref(src.uri);
                            if (!href) return null;
                            return (
                              <a
                                key={href}
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 dark:border-neutral-700 dark:bg-neutral-900/60 dark:text-emerald-300 dark:hover:bg-neutral-800"
                              >
                                <ExternalLink className="h-3 w-3 shrink-0" />
                                <span className="max-w-[190px] truncate">{src.title}</span>
                              </a>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                  {liveInputDraft && (
                    <div dir="auto" className="text-neutral-500 dark:text-neutral-400">
                      <span className="font-semibold">آپ: </span>
                      <span>{liveInputDraft}</span>
                    </div>
                  )}
                  {liveOutputDraft && (
                    <div dir="auto" className="text-emerald-800 dark:text-emerald-300">
                      <span className="font-semibold">ZARA: </span>
                      <span>{liveOutputDraft}</span>
                    </div>
                  )}
                  {liveSources.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {liveSources.map((src) => {
                        const href = getSafeHref(src.uri);
                        if (!href) return null;
                        return (
                          <a
                            key={href}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-teal-500/30 bg-teal-50/70 px-2 py-0.5 text-[11px] font-medium text-teal-800 hover:bg-teal-100 dark:border-teal-700/50 dark:bg-teal-950/50 dark:text-teal-300"
                          >
                            <ExternalLink className="h-3 w-3 shrink-0" />
                            <span className="max-w-[190px] truncate">{src.title}</span>
                          </a>
                        );
                      })}
                    </div>
                  )}
                  <div ref={captionsEndRef} />
                </div>
              </div>
            )}
        </div>

        {/* Voice Call Control Deck */}
        <div className="w-full pt-6 pb-2">
          {phase === 'standby' || phase === 'error' ? (
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={handleStartVoiceCall}
                className="inline-flex h-16 items-center justify-center gap-3 rounded-full bg-emerald-700 px-9 text-base font-semibold text-white shadow-lg shadow-emerald-900/25 transition-all hover:scale-[1.02] hover:bg-emerald-800 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                <PhoneCall className="h-5 w-5" />
                <span>Start Voice Call · کال شروع کریں</span>
              </button>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Real-time two-way Urdu voice conversation · Hands-free with auto interruption
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setIsMicMuted((m) => !m)}
                disabled={phase === 'connecting' || phase === 'reconnecting'}
                className={`flex h-13 items-center gap-2 rounded-full border px-5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-40 whitespace-nowrap ${
                  isMicMuted
                    ? 'border-amber-500/40 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300'
                    : 'border-neutral-200 bg-white text-neutral-800 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-[#151921] dark:text-neutral-100 dark:hover:bg-neutral-800'
                }`}
                aria-label={isMicMuted ? 'Unmute Microphone' : 'Mute Microphone'}
              >
                {isMicMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
                <span>{isMicMuted ? 'Unmute Mic' : 'Mute Mic'}</span>
              </button>

              {phase === 'speaking' && (
                <button
                  type="button"
                  onClick={handleManualInterrupt}
                  className="flex h-13 items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-50 px-5 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-200 dark:hover:bg-emerald-900/60 whitespace-nowrap"
                  aria-label="Interrupt ZARA AI"
                >
                  <Hand className="h-5 w-5" />
                  <span>Interrupt</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsSpeakerMuted((s) => !s)}
                className={`flex h-13 items-center gap-2 rounded-full border px-5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 whitespace-nowrap ${
                  isSpeakerMuted
                    ? 'border-amber-500/40 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300'
                    : 'border-neutral-200 bg-white text-neutral-800 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-[#151921] dark:text-neutral-100 dark:hover:bg-neutral-800'
                }`}
                aria-label={isSpeakerMuted ? 'Turn Speaker On' : 'Mute Speaker'}
              >
                {isSpeakerMuted ? (
                  <VolumeX className="h-5 w-5" />
                ) : (
                  <Volume2 className="h-5 w-5" />
                )}
                <span>{isSpeakerMuted ? 'Speaker Off' : 'Speaker On'}</span>
              </button>

              <button
                type="button"
                onClick={handleEndCall}
                className="flex h-13 items-center gap-2 rounded-full bg-red-600 px-6 text-sm font-semibold text-white shadow-md transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 whitespace-nowrap"
                aria-label="End Call"
              >
                <PhoneOff className="h-5 w-5" />
                <span>End Call</span>
              </button>
            </div>
          )}
        </div>
      </main>

      <VoiceSettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onResetSettings={() => {
          const fresh = resetVoiceSettings();
          handleUpdateSettings(fresh);
        }}
        onOpenPrivacy={() => {
          setSettingsOpen(false);
          setPrivacyOpen(true);
        }}
      />

      <PrivacyPolicyModal
        isOpen={privacyOpen}
        onClose={() => setPrivacyOpen(false)}
      />

      <OwnerProfileModal
        isOpen={ownerModalOpen}
        onClose={() => setOwnerModalOpen(false)}
        ownerToken={ownerToken}
        onOwnerTokenChange={handleOwnerTokenChange}
      />

      <OfflineIndicator />
    </div>
  );
}
