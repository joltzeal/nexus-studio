import type {
  BrowserProfileTemplate,
  BrowserProfileTemplateSettings,
} from '@nexus/contracts/browser'
import type { ProfileForm } from '../entities/profile/model/types'
import { cameraLabelsForFingerprint } from '../entities/profile/model/camera_labels.ts'

/** The form fields a named template may set. It never carries the profile's
 *  name, notes, fingerprint payload or private browser state. */
export function templateSettingsFromForm(
  form: ProfileForm,
  extraLaunchArgs = '',
): BrowserProfileTemplateSettings {
  const mediaVideoLabels = cameraLabelsForFingerprint(
    form.media_video_labels,
    form.media_video_in,
  )
  return {
    timezone: form.timezone,
    language: form.language,
    uiLanguage: form.ui_language,
    webrtc: form.webrtc,
    doNotTrack: form.do_not_track,
    noiseCanvas: form.noise_canvas,
    noiseWebgl: form.noise_webgl,
    noiseAudio: form.noise_audio,
    noiseClientRects: form.noise_client_rects,
    noiseSensors: form.noise_sensors,
    noiseFonts: form.noise_fonts,
    blockedPorts: form.blocked_ports,
    geoMode: form.geo_mode,
    geoLat: form.geo_lat,
    geoLng: form.geo_lng,
    geoAccuracy: form.geo_accuracy,
    mediaAudioIn: form.media_audio_in,
    mediaAudioOut: form.media_audio_out,
    mediaVideoIn: form.media_video_in,
    ...(mediaVideoLabels ? { mediaVideoLabels } : {}),
    ...(form.camera_source === 'inherit'
      ? {}
      : { shardbrowserCamera: form.camera_source }),
    refreshRate: form.refresh_rate,
    keepFocus: form.keep_focus,
    maximized: form.maximized,
    proxyId: form.proxy_id ?? undefined,
    color: form.color.trim() || undefined,
    extensions: [...form.extensions],
    androidMedia: form.android_media,
    ...(extraLaunchArgs.trim() ? { extraLaunchArgs: extraLaunchArgs.trim() } : {}),
  }
}

/** Launch arguments from a template. They live beside the fingerprint form:
 *  `ProfileForm` is the stored fingerprint shape and must not gain a field
 *  that `toStored` would write into the browser payload. */
export function templateExtraLaunchArgs(
  template: BrowserProfileTemplate,
): string | undefined {
  return template.settings.extraLaunchArgs
}

export function templateSourceOsFromUserAgent(
  userAgent: string,
): BrowserProfileTemplate['sourceOs'] {
  const agent = userAgent.toLowerCase()
  if (agent.includes('android')) return 'Android'
  if (agent.includes('windows')) return 'Windows'
  if (agent.includes('macintosh') || agent.includes('mac os')) return 'macOS'
  if (agent.includes('linux')) return 'Linux'
  return null
}

/** A template as fields for a new Profile form. Values absent from the
 *  template stay with the chosen fingerprint and global defaults. */
export function templatePreset(template: BrowserProfileTemplate): Partial<ProfileForm> {
  const settings = template.settings
  const preset: Partial<ProfileForm> = {}
  if (settings.timezone !== undefined) preset.timezone = settings.timezone
  if (settings.language !== undefined) preset.language = settings.language
  if (settings.uiLanguage !== undefined) preset.ui_language = settings.uiLanguage
  if (settings.webrtc !== undefined) preset.webrtc = settings.webrtc
  if (settings.doNotTrack !== undefined) preset.do_not_track = settings.doNotTrack
  if (settings.noiseCanvas !== undefined) preset.noise_canvas = settings.noiseCanvas
  if (settings.noiseWebgl !== undefined) preset.noise_webgl = settings.noiseWebgl
  if (settings.noiseAudio !== undefined) preset.noise_audio = settings.noiseAudio
  if (settings.noiseClientRects !== undefined)
    preset.noise_client_rects = settings.noiseClientRects
  if (settings.noiseSensors !== undefined) preset.noise_sensors = settings.noiseSensors
  if (settings.noiseFonts !== undefined) preset.noise_fonts = settings.noiseFonts
  if (settings.blockedPorts !== undefined)
    preset.blocked_ports = [...settings.blockedPorts]
  if (settings.geoMode !== undefined) preset.geo_mode = settings.geoMode
  if (settings.geoLat !== undefined) preset.geo_lat = settings.geoLat
  if (settings.geoLng !== undefined) preset.geo_lng = settings.geoLng
  if (settings.geoAccuracy !== undefined) preset.geo_accuracy = settings.geoAccuracy
  if (settings.mediaAudioIn !== undefined) preset.media_audio_in = settings.mediaAudioIn
  if (settings.mediaAudioOut !== undefined)
    preset.media_audio_out = settings.mediaAudioOut
  if (settings.mediaVideoIn !== undefined) preset.media_video_in = settings.mediaVideoIn
  if (settings.mediaVideoLabels !== undefined) {
    preset.media_video_labels = [...settings.mediaVideoLabels]
    if (settings.mediaVideoIn === undefined)
      preset.media_video_in = settings.mediaVideoLabels.length
  }
  if (settings.shardbrowserCamera !== undefined)
    preset.camera_source = settings.shardbrowserCamera
  if (settings.refreshRate !== undefined) preset.refresh_rate = settings.refreshRate
  if (settings.keepFocus !== undefined) preset.keep_focus = settings.keepFocus
  if (settings.maximized !== undefined) preset.maximized = settings.maximized
  if (settings.proxyId !== undefined) preset.proxy_id = settings.proxyId
  if (settings.color !== undefined) preset.color = settings.color
  if (settings.extensions !== undefined) preset.extensions = [...settings.extensions]
  if (settings.androidMedia !== undefined) preset.android_media = settings.androidMedia
  if (template.sourcePresetId !== null) preset.gpu_preset_id = template.sourcePresetId
  return preset
}
