import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserProfileTemplate } from '@nexus/contracts/browser'
import type { ProfileForm } from '../entities/profile/model/types'
import {
  templatePreset,
  templateExtraLaunchArgs,
  templateSettingsFromForm,
  templateSourceOsFromUserAgent,
} from './profile-template-preset.ts'

function template(
  settings: BrowserProfileTemplate['settings'],
  sourcePresetId: string | null = null,
): BrowserProfileTemplate {
  return {
    id: '7f2f21a3-65b8-4a71-ad01-157d6229429e',
    connectionId: 'builtin-shardbrowser',
    name: 'Dawn base',
    isDefault: true,
    folderId: null,
    tagIds: [],
    sourcePresetId,
    sourceOs: null,
    settings,
    updatedAt: 1,
  }
}

test('template preset maps only the fields present in the template', () => {
  const preset = templatePreset(
    template(
      {
        timezone: 'Europe/Paris',
        language: 'fr-FR',
        uiLanguage: 'profile',
        webrtc: 'tcp_only',
        doNotTrack: true,
        noiseCanvas: 'auto',
        blockedPorts: [3389, 5900],
        geoMode: 'manual',
        geoLat: 48.8566,
        geoLng: 2.3522,
        geoAccuracy: 25,
        mediaVideoIn: 2,
        mediaVideoLabels: ['', 'Logitech HD Pro Webcam C920'],
        refreshRate: 120,
        keepFocus: true,
        maximized: true,
        proxyId: 'proxy-1',
        color: '#336699',
        extensions: ['extension-1'],
        androidMedia: true,
        extraLaunchArgs: '--force-device-scale-factor=1.25',
      },
      'windows-rtx4060',
    ),
  )

  assert.equal(preset.timezone, 'Europe/Paris')
  assert.equal(preset.language, 'fr-FR')
  assert.equal(preset.ui_language, 'profile')
  assert.equal(preset.webrtc, 'tcp_only')
  assert.equal(preset.do_not_track, true)
  assert.equal(preset.noise_canvas, 'auto')
  assert.deepEqual(preset.blocked_ports, [3389, 5900])
  assert.equal(preset.geo_mode, 'manual')
  assert.equal(preset.geo_lat, 48.8566)
  assert.equal(preset.geo_lng, 2.3522)
  assert.equal(preset.geo_accuracy, 25)
  assert.equal(preset.media_video_in, 2)
  assert.deepEqual(preset.media_video_labels, [
    '',
    'Logitech HD Pro Webcam C920',
  ])
  assert.equal(preset.refresh_rate, 120)
  assert.equal(preset.keep_focus, true)
  assert.equal(preset.maximized, true)
  assert.equal(preset.proxy_id, 'proxy-1')
  assert.equal(preset.color, '#336699')
  assert.deepEqual(preset.extensions, ['extension-1'])
  assert.equal(preset.android_media, true)
  assert.equal(preset.gpu_preset_id, 'windows-rtx4060')
  assert.equal(templateExtraLaunchArgs(template({ extraLaunchArgs: '--foo' })), '--foo')
})

test('an empty template leaves fields for the form and global defaults', () => {
  assert.deepEqual(templatePreset(template({})), {})
})

test('a profile user agent identifies the template fallback OS', () => {
  assert.equal(
    templateSourceOsFromUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0',
    ),
    'Windows',
  )
  assert.equal(
    templateSourceOsFromUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) Chrome/140.0.0.0',
    ),
    'macOS',
  )
  assert.equal(
    templateSourceOsFromUserAgent(
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0.0.0',
    ),
    'Android',
  )
  assert.equal(templateSourceOsFromUserAgent('custom'), null)
})

test('template arrays are copied instead of sharing template state', () => {
  const settings = {
    blockedPorts: [3389],
    extensions: ['extension-1'],
    mediaVideoLabels: ['', 'Logitech HD Pro Webcam C920'],
  }
  const preset = templatePreset(template(settings))

  preset.blocked_ports?.push(5900)
  preset.extensions?.push('extension-2')
  preset.media_video_labels?.push('extra')

  assert.deepEqual(settings.blockedPorts, [3389])
  assert.deepEqual(settings.extensions, ['extension-1'])
  assert.deepEqual(settings.mediaVideoLabels, [
    '',
    'Logitech HD Pro Webcam C920',
  ])
})

test('camera labels alone establish the template camera count', () => {
  const preset = templatePreset(
    template({ mediaVideoLabels: ['', 'Logitech HD Pro Webcam C920'] }),
  )

  assert.equal(preset.media_video_in, 2)
  assert.deepEqual(preset.media_video_labels, [
    '',
    'Logitech HD Pro Webcam C920',
  ])
})

test('a profile becomes reusable settings without its name, notes or fingerprint payload', () => {
  const form: ProfileForm = {
    id: '7f2f21a3-65b8-4a71-ad01-157d6229429e',
    rev: 3,
    name: 'Dawn Badger',
    notes: 'private note',
    proxy_id: 'proxy-1',
    color: '#336699',
    extensions: ['extension-1'],
    android_media: true,
    refresh_rate: 120,
    screen_w: 1728,
    screen_h: 1117,
    screen_custom: true,
    screen_host: false,
    screen_dpr: 2,
    keep_focus: true,
    maximized: false,
    cookies_file: '',
    gpu_preset_id: 'windows-rtx4060',
    real_gpu: false,
    user_agent: 'Mozilla/5.0',
    hardware_concurrency: 12,
    device_memory: 16,
    platform_version: '',
    timezone: 'Europe/Paris',
    language: 'fr-FR',
    ui_language: 'profile',
    webrtc: 'tcp_only',
    do_not_track: true,
    noise_canvas: 'auto',
    noise_webgl: 'real',
    noise_audio: 'real',
    noise_client_rects: 'real',
    noise_sensors: 'auto',
    noise_fonts: 'real',
    blocked_ports: [3389],
    geo_mode: 'manual',
    geo_lat: 48.8566,
    geo_lng: 2.3522,
    geo_accuracy: 25,
    media_audio_in: 1,
    media_audio_out: 1,
    media_video_in: 2,
    camera_source: 'host',
    media_video_labels: ['', 'Logitech HD Pro Webcam C920'],
  }
  const settings = templateSettingsFromForm(form, ' --force-device-scale-factor=1.25 ')

  assert.equal(settings.timezone, form.timezone)
  assert.equal(settings.language, form.language)
  assert.equal(settings.uiLanguage, 'profile')
  assert.equal(settings.proxyId, 'proxy-1')
  assert.equal(settings.color, '#336699')
  assert.deepEqual(settings.extensions, ['extension-1'])
  assert.equal(settings.extraLaunchArgs, '--force-device-scale-factor=1.25')
  assert.equal(settings.shardbrowserCamera, 'host')
  assert.equal(
    templateSettingsFromForm({ ...form, camera_source: 'obs' }).shardbrowserCamera,
    'obs',
  )
  assert.deepEqual(settings.mediaVideoLabels, [
    '',
    'Logitech HD Pro Webcam C920',
  ])
  assert.equal('name' in settings, false)
  assert.equal('notes' in settings, false)
  assert.equal('gpuPresetId' in settings, false)
})
