import { describe, expect, it } from 'vitest'
import {
  buildAccountsExportCsv,
  buildImportTemplateCsv,
  parseAccountImportText,
} from './account-import'

describe('account import parser', () => {
  it('detects Chinese/English headers, strips BOM, parses quoted CSV, and normalizes UK to GB', () => {
    const csv = [
      '\uFEFF平台,站点,登录方式,账号,密码,状态,备注',
      'vinted,UK,谷歌,alpha@example.com,"p,a""ss",正常,"first, note"',
      'poshmark,CA,email,beta@example.com,pw2,blocked,ok',
    ].join('\r\n')

    const result = parseAccountImportText(csv, {
      platformId: 'vinted',
      siteCode: 'US',
    })
    expect(result.detectedHeader).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.rows).toEqual([
      {
        platformId: 'vinted',
        siteCode: 'GB',
        loginMethod: 'google',
        account: 'alpha@example.com',
        password: 'p,a"ss',
        phone: undefined,
        emailOtpUrl: undefined,
        smsOtpUrl: undefined,
        status: 'active',
        homepageUrl: undefined,
        note: 'first, note',
      },
      {
        platformId: 'poshmark',
        siteCode: 'CA',
        loginMethod: 'email',
        account: 'beta@example.com',
        password: 'pw2',
        phone: undefined,
        emailOtpUrl: undefined,
        smsOtpUrl: undefined,
        status: 'blocked',
        homepageUrl: undefined,
        note: 'ok',
      },
    ])
  })

  it('supports headerless positional paste and reports invalid rows with line numbers', () => {
    const raw = [
      'one@example.com,pw1,+15551112222,https://otp.example.com/1,memo',
      ',missing-account',
      'bad@example.com,pw2,,ftp://bad-url,note',
    ].join('\n')

    const result = parseAccountImportText(raw, {
      platformId: 'vinted',
      siteCode: 'FR',
    })
    expect(result.detectedHeader).toBe(false)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].siteCode).toBe('FR')
    expect(result.rows[0].account).toBe('one@example.com')
    expect(result.errors).toEqual([
      { line: 2, reason: '缺少账号' },
      { line: 3, reason: '邮箱接码地址格式无效' },
    ])
  })

  it('builds valid UTF-8 BOM template and export CSV files', () => {
    const template = buildImportTemplateCsv()
    expect(template.startsWith('\uFEFF')).toBe(true)
    expect(template).toContain('平台,站点,登录方式,账号')

    const exported = buildAccountsExportCsv([
      {
        id: '1',
        connectionId: 'c1',
        platformId: 'vinted',
        siteCode: 'FR',
        loginMethod: 'email',
        account: 'fr@example.com',
        phone: '',
        note: 'a,b',
        status: 'active',
        platformUserId: null,
        homepageUrl: '',
        mailbox: null,
        address: null,
        observation: {},
        walletAvailable: null,
        walletPending: null,
        bankCount: 0,
        hasPassword: true,
        hasEmailOtp: false,
        hasSmsOtp: false,
        windowId: null,
        bindingRevision: null,
        boundAt: null,
        createdAt: '2026-12-18T00:00:00Z',
        updatedAt: '2026-12-18T00:00:00Z',
      },
    ])
    expect(exported.startsWith('\uFEFF')).toBe(true)
    expect(exported).toContain('"a,b"')
    expect(exported).toContain('未绑定')
  })
})
