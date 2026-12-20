import { ASSISTANT_MAX_AUDIO_DURATION_SEC } from '@nexus/contracts/assistant'

export type VoiceRecorderErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'no_microphone'
  | 'empty_recording'
  | 'start_failed'

export class VoiceRecorderError extends Error {
  readonly code: VoiceRecorderErrorCode

  constructor(code: VoiceRecorderErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'VoiceRecorderError'
    this.code = code
  }
}

export interface VoiceRecordingResult {
  mimeType: 'audio/wav'
  dataBase64: string
  durationMs: number
  byteSize: number
}

export interface VoiceRecordingSession {
  stop(): Promise<VoiceRecordingResult>
  cancel(): void
}

export interface StartVoiceRecordingOptions {
  maxDurationSec?: number
  onLevel?: (level: number) => void
  onElapsedMs?: (elapsedMs: number) => void
  onMaxDurationReached?: () => void
}

const TARGET_SAMPLE_RATE = 16_000
const MIN_RECORDING_MS = 250

function downsampleMono(
  chunks: readonly Float32Array[],
  sourceRate: number,
  targetRate: number,
): Float32Array {
  let totalLength = 0
  for (const chunk of chunks) {
    totalLength += chunk.length
  }
  if (totalLength === 0) return new Float32Array(0)

  const merged = new Float32Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }

  if (sourceRate <= targetRate || targetRate <= 0) {
    return merged
  }

  const ratio = sourceRate / targetRate
  const outputLength = Math.max(1, Math.floor(totalLength / ratio))
  const result = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(totalLength, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j += 1) {
      sum += merged[j] ?? 0
      count += 1
    }
    result[i] = count > 0 ? sum / count : (merged[start] ?? 0)
  }
  return result
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

/**
 * Encode captured mono Float32 PCM chunks into a standard 16 kHz, 16-bit mono
 * RIFF/WAVE base64 payload accepted universally by OpenAI / Groq / SenseVoice
 * `/audio/transcriptions` endpoints on both macOS WKWebView and Windows WebView2.
 */
export function encodeMonoWavBase64(
  chunks: readonly Float32Array[],
  sourceSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): { dataBase64: string; byteSize: number } {
  const effectiveRate =
    sourceSampleRate > 0 ? Math.min(sourceSampleRate, targetSampleRate) : targetSampleRate
  const samples = downsampleMono(chunks, sourceSampleRate, effectiveRate)
  const dataSize = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk length
  view.setUint16(20, 1, true) // Linear PCM
  view.setUint16(22, 1, true) // Mono
  view.setUint32(24, Math.round(effectiveRate), true)
  view.setUint32(28, Math.round(effectiveRate) * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataSize, true)

  let byteOffset = 44
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0))
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
    view.setInt16(byteOffset, int16, true)
    byteOffset += 2
  }

  const bytes = new Uint8Array(buffer)
  return {
    dataBase64: bytesToBase64(bytes),
    byteSize: bytes.byteLength,
  }
}

function mapMediaError(error: unknown): VoiceRecorderError {
  if (error instanceof VoiceRecorderError) return error
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name)
      : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return new VoiceRecorderError('permission_denied')
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return new VoiceRecorderError('no_microphone')
  }
  return new VoiceRecorderError(
    'start_failed',
    error instanceof Error ? error.message : String(error),
  )
}

export async function startVoiceRecording(
  options: StartVoiceRecordingOptions = {},
): Promise<VoiceRecordingSession> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new VoiceRecorderError('unsupported')
  }

  const AudioContextCtor =
    typeof window !== 'undefined'
      ? window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined
  if (!AudioContextCtor) {
    throw new VoiceRecorderError('unsupported')
  }

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    })
  } catch (error) {
    throw mapMediaError(error)
  }

  let audioContext: AudioContext
  try {
    audioContext = new AudioContextCtor()
    if (audioContext.state === 'suspended') {
      await audioContext.resume()
    }
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    throw mapMediaError(error)
  }

  const source = audioContext.createMediaStreamSource(stream)
  const analyser = audioContext.createAnalyser()
  analyser.fftSize = 512
  const processor = audioContext.createScriptProcessor(4096, 1, 1)
  const silentGain = audioContext.createGain()
  silentGain.gain.value = 0

  const chunks: Float32Array[] = []
  const sampleRate = audioContext.sampleRate || 48_000
  const startedAt = Date.now()
  const maxDurationMs = Math.max(
    5_000,
    (options.maxDurationSec ?? ASSISTANT_MAX_AUDIO_DURATION_SEC) * 1000,
  )

  let closed = false
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  let meterTimer: ReturnType<typeof setInterval> | null = null

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (closed) return
    const input = event.inputBuffer.getChannelData(0)
    if (input.length > 0) {
      chunks.push(new Float32Array(input))
    }
  }

  source.connect(analyser)
  analyser.connect(processor)
  processor.connect(silentGain)
  silentGain.connect(audioContext.destination)

  const timeDomain = new Uint8Array(analyser.fftSize)
  meterTimer = setInterval(() => {
    if (closed) return
    const elapsed = Math.max(0, Date.now() - startedAt)
    options.onElapsedMs?.(elapsed)
    analyser.getByteTimeDomainData(timeDomain)
    let sumSq = 0
    for (let i = 0; i < timeDomain.length; i += 1) {
      const normalized = ((timeDomain[i] ?? 128) - 128) / 128
      sumSq += normalized * normalized
    }
    const rms = Math.sqrt(sumSq / timeDomain.length)
    options.onLevel?.(Math.min(1, rms * 4.5))
  }, 80)

  maxTimer = setTimeout(() => {
    if (!closed) {
      options.onMaxDurationReached?.()
    }
  }, maxDurationMs)

  const cleanup = () => {
    if (closed) return
    closed = true
    if (maxTimer !== null) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
    if (meterTimer !== null) {
      clearInterval(meterTimer)
      meterTimer = null
    }
    processor.onaudioprocess = null
    try {
      source.disconnect()
      analyser.disconnect()
      processor.disconnect()
      silentGain.disconnect()
    } catch {
      // Best-effort node disconnection.
    }
    stream.getTracks().forEach((track) => track.stop())
    void audioContext.close().catch(() => {})
  }

  return {
    async stop(): Promise<VoiceRecordingResult> {
      const durationMs = Math.max(0, Date.now() - startedAt)
      cleanup()
      const totalSamples = chunks.reduce((sum, item) => sum + item.length, 0)
      if (totalSamples === 0 || durationMs < MIN_RECORDING_MS) {
        throw new VoiceRecorderError('empty_recording')
      }
      const { dataBase64, byteSize } = encodeMonoWavBase64(chunks, sampleRate, TARGET_SAMPLE_RATE)
      return {
        mimeType: 'audio/wav',
        dataBase64,
        durationMs,
        byteSize,
      }
    },
    cancel(): void {
      chunks.length = 0
      cleanup()
    },
  }
}
