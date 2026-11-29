import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  nativeExtraLaunchArgsDirty,
  nativeStartUrlDirty,
  settleNativeExtraLaunchArgs,
  settleNativeStartUrl,
  useNativeForm,
} from './native-form-state.ts'

test('native start URL ignores surrounding whitespace when comparing', () => {
  useNativeForm.setState({
    startUrl: 'https://example.com',
    initialStartUrl: 'https://example.com',
  })
  assert.equal(nativeStartUrlDirty(), false)

  useNativeForm.setState({ startUrl: ' https://example.com ' })
  assert.equal(nativeStartUrlDirty(), false)

  useNativeForm.setState({ startUrl: 'https://example.com/new' })
  assert.equal(nativeStartUrlDirty(), true)
})

test('settling the native start URL clears its dirty state', () => {
  useNativeForm.setState({
    startUrl: ' https://example.com/new ',
    initialStartUrl: 'https://example.com',
  })

  settleNativeStartUrl()

  assert.deepEqual(
    {
      startUrl: useNativeForm.getState().startUrl,
      initialStartUrl: useNativeForm.getState().initialStartUrl,
    },
    {
      startUrl: 'https://example.com/new',
      initialStartUrl: 'https://example.com/new',
    },
  )
  assert.equal(nativeStartUrlDirty(), false)
})

test('native extra launch arguments compare as stored text', () => {
  useNativeForm.setState({
    extraLaunchArgs: '--disable-background-timer-throttling',
    initialExtraLaunchArgs: '--disable-background-timer-throttling',
  })
  assert.equal(nativeExtraLaunchArgsDirty(), false)

  useNativeForm.setState({
    extraLaunchArgs: ' --disable-background-timer-throttling ',
  })
  assert.equal(nativeExtraLaunchArgsDirty(), false)

  useNativeForm.setState({ extraLaunchArgs: '--force-device-scale-factor=1.25' })
  assert.equal(nativeExtraLaunchArgsDirty(), true)
})

test('settling extra launch arguments clears their dirty state', () => {
  useNativeForm.setState({
    extraLaunchArgs: ' --force-device-scale-factor=1.25 ',
    initialExtraLaunchArgs: '',
  })

  settleNativeExtraLaunchArgs()

  assert.deepEqual(
    {
      extraLaunchArgs: useNativeForm.getState().extraLaunchArgs,
      initialExtraLaunchArgs: useNativeForm.getState().initialExtraLaunchArgs,
    },
    {
      extraLaunchArgs: '--force-device-scale-factor=1.25',
      initialExtraLaunchArgs: '--force-device-scale-factor=1.25',
    },
  )
  assert.equal(nativeExtraLaunchArgsDirty(), false)
})
