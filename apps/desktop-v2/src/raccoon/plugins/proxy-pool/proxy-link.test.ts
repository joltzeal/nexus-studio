import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseProxyLink } from './proxy-link.ts'

test('parses the colon-chain proxy spelling', () => {
  assert.deepEqual(
    parseProxyLink('http://173.213.99.167:3137:u5g0clMaKPBb5:kyEQ4JNiJwdoz4Rl'),
    {
      scheme: 'http',
      host: '173.213.99.167',
      port: 3137,
      username: 'u5g0clMaKPBb5',
      password: 'kyEQ4JNiJwdoz4Rl',
    },
  )
})

test('parses the userinfo proxy spelling', () => {
  assert.deepEqual(
    parseProxyLink('socks5://u5g0clMaKPBb5:kyEQ4JNiJwdoz4Rl@173.213.99.167:3137'),
    {
      scheme: 'socks5',
      host: '173.213.99.167',
      port: 3137,
      username: 'u5g0clMaKPBb5',
      password: 'kyEQ4JNiJwdoz4Rl',
    },
  )
})

test('keeps colons inside a chained password', () => {
  assert.equal(
    parseProxyLink('http://host.test:8080:user:pa:ss:word')?.password,
    'pa:ss:word',
  )
})

test('prefers userinfo but falls back when it is ambiguous', () => {
  assert.equal(parseProxyLink('socks5://user:pass@host.test:1080')?.username, 'user')
  assert.equal(parseProxyLink('socks5://host.test:1080:user:p@ss')?.password, 'p@ss')
})

test('decodes credentials and accepts a bracketed IPv6 host', () => {
  assert.deepEqual(parseProxyLink('http://us%40er:p%3Ass@[2001:db8::1]:8080'), {
    scheme: 'http',
    host: '2001:db8::1',
    port: 8080,
    username: 'us@er',
    password: 'p:ss',
  })
})

test('rejects malformed links without guessing', () => {
  assert.equal(parseProxyLink('173.213.99.167:3137:user:pass'), null)
  assert.equal(parseProxyLink('ftp://173.213.99.167:3137:user:pass'), null)
  assert.equal(parseProxyLink('http://173.213.99.167:70000:user:pass'), null)
  assert.equal(parseProxyLink('http://173.213.99.167:3137:user:%E0%A4%A'), null)
})
