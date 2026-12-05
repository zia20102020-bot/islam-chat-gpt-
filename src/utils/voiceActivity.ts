import { VadSensitivity } from '../types/chat';

export interface VadStatusSnapshot {
  isSpeechDetected: boolean;
  confidence: number;
  rms: number;
  noiseFloor: number;
  voiceRatio: number;
  isCalibrating: boolean;
}

export interface VadDecision {
  shouldTransmit: boolean;
  isSpeechOnset: boolean;
  isDeliberateBargeIn: boolean;
  speechEnded: boolean;
  bufferedFramesToFlush: string[];
  snapshot: VadStatusSnapshot;
}

export interface MicCalibrationResult {
  measuredNoiseFloor: number;
  ambientDb: number;
  recommendedSensitivity: VadSensitivity;
  recommendedOffset: number;
}

export function createMicAudioConstraints(): MediaStreamConstraints {
  return {
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  };
}

export interface FilteredMicChain {
  outputNode: AudioNode;
  analyser: AnalyserNode;
  dispose: () => void;
}

/**
 * Multi-stage Web Audio noise suppression chain:
 * 1. High-pass (<110Hz): cuts fan rumble, AC hum, traffic thump, desk vibration
 * 2. Low-pass (>6.8kHz): removes electrical hiss and sharp keyboard click harmonics
 * 3. Vocal presence peaking filter (1.8kHz): enhances spoken Urdu/Arabic/English clarity
 * 4. Gentle dynamics compressor: preserves soft quiet speech while taming sudden loud clicks
 */
export function createNoiseFilterChain(
  ctx: AudioContext,
  source: MediaStreamAudioSourceNode,
  enableFiltering = true
): FilteredMicChain {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.65;

  if (!enableFiltering) {
    source.connect(analyser);
    return {
      outputNode: analyser,
      analyser,
      dispose: () => {
        try {
          source.disconnect();
          analyser.disconnect();
        } catch {
          // Ignore
        }
      },
    };
  }

  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 110;
  highpass.Q.value = 0.8;

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = 6800;
  lowpass.Q.value = 0.72;

  const vocalPresence = ctx.createBiquadFilter();
  vocalPresence.type = 'peaking';
  vocalPresence.frequency.value = 1800;
  vocalPresence.Q.value = 0.85;
  vocalPresence.gain.value = 2.6;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 18;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.16;

  source.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(vocalPresence);
  vocalPresence.connect(compressor);
  compressor.connect(analyser);

  return {
    outputNode: analyser,
    analyser,
    dispose: () => {
      try {
        source.disconnect();
        highpass.disconnect();
        lowpass.disconnect();
        vocalPresence.disconnect();
        compressor.disconnect();
        analyser.disconnect();
      } catch {
        // Ignore
      }
    },
  };
}

/**
 * Samples live room ambient microphone audio for ~1.4 seconds to calibrate
 * noise floor and recommend optimal VAD preset + threshold adjustment.
 */
export async function calibrateMicrophoneRoom(): Promise<MicCalibrationResult> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is unavailable in this browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia(createMicAudioConstraints());
  const ctx = new AudioContext({ sampleRate: 16000 });
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  const source = ctx.createMediaStreamSource(stream);
  const chain = createNoiseFilterChain(ctx, source, true);
  const timeData = new Float32Array(512);

  try {
    const samples: number[] = [];
    const totalMs = 1400;
    const stepMs = 70;
    const steps = Math.floor(totalMs / stepMs);

    for (let i = 0; i < steps; i++) {
      await new Promise((r) => setTimeout(r, stepMs));
      chain.analyser.getFloatTimeDomainData(timeData);
      let sumSq = 0;
      for (let j = 0; j < timeData.length; j++) {
        sumSq += timeData[j] * timeData[j];
      }
      const rms = Math.sqrt(sumSq / timeData.length);
      if (rms > 0) samples.push(rms);
    }

    samples.sort((a, b) => a - b);
    // Use 40th percentile so brief incidental rustles don't skew room calibration
    const percentileIdx = Math.min(
      Math.max(0, Math.floor(samples.length * 0.4)),
      Math.max(0, samples.length - 1)
    );
    const measuredNoiseFloor = Math.max(
      0.0025,
      Math.min(0.06, samples[percentileIdx] ?? 0.006)
    );
    const ambientDb = Math.round(20 * Math.log10(Math.max(0.0001, measuredNoiseFloor)));

    const recommendedSensitivity: VadSensitivity =
      measuredNoiseFloor < 0.0055
        ? 'sensitive'
        : measuredNoiseFloor > 0.015
          ? 'strict'
          : 'balanced';

    const recommendedOffset =
      measuredNoiseFloor > 0.022 ? 1 : measuredNoiseFloor < 0.004 ? -1 : 0;

    return {
      measuredNoiseFloor: Number(measuredNoiseFloor.toFixed(5)),
      ambientDb,
      recommendedSensitivity,
      recommendedOffset,
    };
  } finally {
    chain.dispose();
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close().catch(() => {});
  }
}

/**
 * Adaptive Voice Activity Detection (VAD) with:
 * - Startup room calibration & continuous stationary noise tracking
 * - Formant-band (250Hz-3400Hz) harmonic contrast check
 * - High-frequency (>3800Hz) keyboard/click impulse rejection
 * - Quiet direct-speech formant protection
 * - Natural mid-sentence pause retention (~1.28s hangover hold)
 * - Sustained deliberate barge-in verification (>=4 frames high-SNR speech)
 */
export class AdaptiveVadProcessor {
  private sensitivity: VadSensitivity;
  private thresholdOffset: number;
  private noiseFloor = 0.006;
  private calibrationFramesRemaining = 8;
  private calibrationSamples: number[] = [];
  private attackCounter = 0;
  private bargeInFrames = 0;
  private bargeInTriggered = false;
  private hangoverFrames = 0;
  private speaking = false;
  private preRollBuffer: string[] = [];
  private freqBins: Uint8Array<ArrayBuffer> | null = null;

  private readonly maxPreRollFrames: number;
  private readonly hangoverTargetFrames: number;

  constructor(
    sensitivity: VadSensitivity = 'balanced',
    options?: {
      maxPreRollFrames?: number;
      hangoverTargetFrames?: number;
      thresholdOffset?: number;
      initialNoiseFloor?: number;
    }
  ) {
    this.sensitivity = sensitivity;
    this.thresholdOffset = Math.max(-2, Math.min(2, options?.thresholdOffset ?? 0));
    if (options?.initialNoiseFloor && options.initialNoiseFloor > 0) {
      this.noiseFloor = options.initialNoiseFloor;
      this.calibrationFramesRemaining = 0;
    }
    this.maxPreRollFrames = options?.maxPreRollFrames ?? 6; // ~768ms pre-roll protects quiet starts
    this.hangoverTargetFrames = options?.hangoverTargetFrames ?? 10; // ~1.28s pause tolerance
  }

  setSensitivity(next: VadSensitivity): void {
    this.sensitivity = next;
  }

  setThresholdOffset(offset: number): void {
    this.thresholdOffset = Math.max(-2, Math.min(2, Math.round(offset)));
  }

  setCalibratedNoiseFloor(floor?: number): void {
    if (typeof floor === 'number' && Number.isFinite(floor) && floor > 0) {
      this.noiseFloor = Math.max(0.0025, Math.min(0.06, floor));
      this.calibrationFramesRemaining = 0;
    }
  }

  reset(calibratedFloor?: number): void {
    this.noiseFloor =
      typeof calibratedFloor === 'number' && calibratedFloor > 0
        ? Math.max(0.0025, Math.min(0.06, calibratedFloor))
        : 0.006;
    this.calibrationFramesRemaining =
      typeof calibratedFloor === 'number' && calibratedFloor > 0 ? 0 : 8;
    this.calibrationSamples = [];
    this.attackCounter = 0;
    this.bargeInFrames = 0;
    this.bargeInTriggered = false;
    this.hangoverFrames = 0;
    this.speaking = false;
    this.preRollBuffer = [];
  }

  private getThresholdParams() {
    const base =
      this.sensitivity === 'sensitive'
        ? {
            minAbsoluteRms: 0.006,
            snrMultiplier: 1.65,
            minVoiceRatio: 0.30,
            requiredAttackFrames: 2,
          }
        : this.sensitivity === 'strict'
          ? {
              minAbsoluteRms: 0.0165,
              snrMultiplier: 2.85,
              minVoiceRatio: 0.44,
              requiredAttackFrames: 3,
            }
          : {
              minAbsoluteRms: 0.0095,
              snrMultiplier: 2.1,
              minVoiceRatio: 0.36,
              requiredAttackFrames: 2,
            };

    const offsetScale = 1 + this.thresholdOffset * 0.16;
    return {
      minAbsoluteRms: Math.max(0.004, base.minAbsoluteRms * offsetScale),
      snrMultiplier: Math.max(1.4, base.snrMultiplier + this.thresholdOffset * 0.22),
      minVoiceRatio: Math.max(0.25, Math.min(0.56, base.minVoiceRatio + this.thresholdOffset * 0.025)),
      requiredAttackFrames:
        this.thresholdOffset >= 2
          ? Math.max(2, base.requiredAttackFrames + 1)
          : base.requiredAttackFrames,
    };
  }

  private analyzeSpectrum(
    analyser: AnalyserNode | null,
    sampleRate: number
  ): { voiceRatio: number; highClickRatio: number; spectralContrast: number } {
    if (!analyser) {
      return { voiceRatio: 0.55, highClickRatio: 0.1, spectralContrast: 0.5 };
    }
    if (!this.freqBins || this.freqBins.length !== analyser.frequencyBinCount) {
      this.freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }
    analyser.getByteFrequencyData(this.freqBins);
    const binHz = sampleRate / analyser.fftSize;

    let speechBandEnergy = 0;
    let highBandEnergy = 0;
    let totalEnergy = 0;
    let speechPeak = 0;
    let speechBinCount = 0;

    for (let i = 1; i < this.freqBins.length; i++) {
      const hz = i * binHz;
      const val = this.freqBins[i];
      totalEnergy += val;
      if (hz >= 250 && hz <= 3400) {
        speechBandEnergy += val;
        speechBinCount++;
        if (val > speechPeak) speechPeak = val;
      } else if (hz > 3800) {
        highBandEnergy += val;
      }
    }

    if (totalEnergy < 12) {
      return { voiceRatio: 0.55, highClickRatio: 0.08, spectralContrast: 0.45 };
    }

    const avgSpeech = speechBinCount > 0 ? speechBandEnergy / speechBinCount : 0;
    const peakToMean = avgSpeech > 0.5 ? Math.min(4, speechPeak / avgSpeech) : 1;
    const spectralContrast = Math.max(0, Math.min(1, (peakToMean - 1.05) / 2.2));

    return {
      voiceRatio: speechBandEnergy / totalEnergy,
      highClickRatio: highBandEnergy / totalEnergy,
      spectralContrast,
    };
  }

  processFrame(
    samples: Float32Array,
    encodedBase64: string,
    analyser: AnalyserNode | null,
    sampleRate: number
  ): VadDecision {
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, samples.length));

    if (this.calibrationFramesRemaining > 0) {
      this.calibrationFramesRemaining--;
      if (rms < 0.05) {
        this.calibrationSamples.push(rms);
      }
      if (this.calibrationFramesRemaining === 0 && this.calibrationSamples.length > 0) {
        this.calibrationSamples.sort((a, b) => a - b);
        const median =
          this.calibrationSamples[Math.floor(this.calibrationSamples.length * 0.45)] ?? 0.006;
        this.noiseFloor = Math.max(0.0025, Math.min(0.04, median));
      }
    }

    const { voiceRatio, highClickRatio, spectralContrast } = this.analyzeSpectrum(
      analyser,
      sampleRate
    );
    const params = this.getThresholdParams();

    const adaptiveThreshold = Math.max(
      params.minAbsoluteRms,
      this.noiseFloor * params.snrMultiplier
    );

    const energyScore = Math.min(1, rms / Math.max(0.001, adaptiveThreshold * 1.4));
    const bandScore = Math.min(1, voiceRatio / Math.max(0.1, params.minVoiceRatio + 0.12));
    const rawConfidence =
      energyScore * 0.52 + bandScore * 0.30 + spectralContrast * 0.18;
    const confidence = Number(Math.max(0, Math.min(1, rawConfidence)).toFixed(2));

    // Reject sharp keyboard clicks & high-frequency clatter without vocal formants
    const isTransientClick = highClickRatio > 0.44 && voiceRatio < 0.40;
    // Reject flat steady fan/AC hum that lacks harmonic vocal formants
    const isFlatAmbientHum = spectralContrast < 0.14 && rms < adaptiveThreshold * 1.5;

    // Quiet direct speech protection: harmonic speech formants clearly above room floor
    const quietFormantSpeech =
      voiceRatio >= 0.45 &&
      spectralContrast >= 0.30 &&
      rms >= params.minAbsoluteRms * 0.85 &&
      rms >= this.noiseFloor * 1.48;

    const frameLooksLikeSpeech =
      !isTransientClick &&
      !isFlatAmbientHum &&
      ((rms >= adaptiveThreshold && voiceRatio >= params.minVoiceRatio) || quietFormantSpeech);

    // Sustained deliberate barge-in verification (>= 4 frames ~512ms of strong clear voice)
    const strongDirectSpeech =
      !isTransientClick &&
      voiceRatio >= 0.43 &&
      spectralContrast >= 0.22 &&
      confidence >= 0.78 &&
      rms >= Math.max(adaptiveThreshold * 1.5, 0.02);

    if (strongDirectSpeech) {
      this.bargeInFrames++;
    } else {
      this.bargeInFrames = Math.max(0, this.bargeInFrames - 1);
      if (this.bargeInFrames === 0) {
        this.bargeInTriggered = false;
      }
    }

    let isDeliberateBargeIn = false;
    if (!this.bargeInTriggered && this.bargeInFrames >= 4) {
      this.bargeInTriggered = true;
      isDeliberateBargeIn = true;
    }

    const wasSpeaking = this.speaking;
    let isSpeechOnset = false;
    let bufferedFramesToFlush: string[] = [];

    if (frameLooksLikeSpeech) {
      this.attackCounter++;
      this.hangoverFrames = this.hangoverTargetFrames;

      if (!this.speaking && this.attackCounter >= params.requiredAttackFrames) {
        this.speaking = true;
        isSpeechOnset = true;
        bufferedFramesToFlush = [...this.preRollBuffer];
        this.preRollBuffer = [];
      }
    } else {
      this.attackCounter = 0;
      if (this.speaking) {
        if (this.hangoverFrames > 0) {
          this.hangoverFrames--;
        } else {
          this.speaking = false;
        }
      }

      if (!this.speaking) {
        const clampedSample = Math.min(rms, 0.048);
        const alpha = clampedSample < this.noiseFloor ? 0.14 : 0.03;
        this.noiseFloor = Math.max(
          0.0025,
          this.noiseFloor * (1 - alpha) + clampedSample * alpha
        );
      }
    }

    if (!this.speaking) {
      this.preRollBuffer.push(encodedBase64);
      if (this.preRollBuffer.length > this.maxPreRollFrames) {
        this.preRollBuffer.shift();
      }
    }

    return {
      shouldTransmit: this.speaking,
      isSpeechOnset,
      isDeliberateBargeIn,
      speechEnded: wasSpeaking && !this.speaking,
      bufferedFramesToFlush,
      snapshot: {
        isSpeechDetected: this.speaking,
        confidence,
        rms,
        noiseFloor: this.noiseFloor,
        voiceRatio,
        isCalibrating: this.calibrationFramesRemaining > 0,
      },
    };
  }
}
