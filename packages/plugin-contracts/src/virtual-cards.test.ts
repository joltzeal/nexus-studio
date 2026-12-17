import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VIRTUAL_CARD_BUSINESS_TAGS,
  extractCardBin,
  formatVirtualCardTextBlock,
  isVirtualCardExpired,
  parseCustomBusinessTagInput,
  parseVirtualCardTextBlocks,
} from './virtual-cards.js'

const SAMPLE_BLOCK = `姓名：Ashley Pointer
firstname：Ashley
lastname：Pointer
手机：07808560282
邮箱：demo.holder@example.com
国家：GB
州/省：WEST MIDLANDS
城市：Coventry
地址1：10 Bakewell Close
邮编：CV3 2FN
持卡人：Ashley pointer
卡号：4242424242424242
有效期：01/31`

describe('virtual-cards contracts & parser', () => {
  it('parses the user key-value text block preserving exact plaintext values and BIN', () => {
    const res = parseVirtualCardTextBlocks(SAMPLE_BLOCK)
    expect(res.errors).toEqual([])
    expect(res.cards).toHaveLength(1)

    const card = res.cards[0]!
    expect(card).toMatchObject({
      fullName: 'Ashley Pointer',
      firstName: 'Ashley',
      lastName: 'Pointer',
      phone: '07808560282',
      email: 'demo.holder@example.com',
      country: 'GB',
      state: 'WEST MIDLANDS',
      city: 'Coventry',
      address1: '10 Bakewell Close',
      postalCode: 'CV3 2FN',
      cardholder: 'Ashley pointer',
      cardNumber: '4242424242424242',
      expiry: '01/31',
      cvv: '',
      note: '',
    })
    expect(extractCardBin(card.cardNumber)).toBe('424242')

    const formatted = formatVirtualCardTextBlock(card)
    expect(formatted).toBe(SAMPLE_BLOCK)
  })

  it('splits multiple blocks and checks expiry state accurately', () => {
    const secondBlock = SAMPLE_BLOCK.replace(
      '4242424242424242',
      '5329591111222233',
    ).replace('01/31', '05/24')
    const multi = parseVirtualCardTextBlocks(`${SAMPLE_BLOCK}\n\n${secondBlock}`)
    expect(multi.cards).toHaveLength(2)
    expect(extractCardBin(multi.cards[1]!.cardNumber)).toBe('532959')

    const refDate = new Date('2026-12-01T00:00:00Z')
    expect(isVirtualCardExpired('01/31', refDate)).toBe(false)
    expect(isVirtualCardExpired('05/24', refDate)).toBe(true)
  })

  it('provides preset emoji business tags and parses custom emoji tag inputs', () => {
    expect(DEFAULT_VIRTUAL_CARD_BUSINESS_TAGS.map((t) => t.emoji)).toEqual(
      expect.arrayContaining(['👍', '💗']),
    )
    expect(parseCustomBusinessTagInput('⭐ 备用卡')).toEqual({
      emoji: '⭐',
      label: '备用卡',
    })
    expect(parseCustomBusinessTagInput('专属测试')).toEqual({
      emoji: '🏷️',
      label: '专属测试',
    })
  })

  it('parses extended Amex key-value block with 名字/姓氏/国家代码/地址2/到期 and BIN metadata', () => {
    const amexBlock = `名字:Alex
姓氏:Morgan
全名:Alex Morgan
邮箱:alex@example.test
电话:+447700900123
国家:United Kingdom
国家代码:GB
地址1:243, Sample Place
地址2:Sample Road
城市:Islington
邮编:SW1A 1AA
持卡人:A Morgan
卡号:378282246310005
到期:10/31
CVV:6846
品牌:AMERICAN EXPRESS
类型:CREDIT
等级:PERSONAL
发卡行:AMEX UK TEST BANK
国家:UNITED KINGDOM`

    const parsed = parseVirtualCardTextBlocks(amexBlock)
    expect(parsed.errors).toEqual([])
    expect(parsed.cards).toHaveLength(1)

    const card = parsed.cards[0]!
    expect(card).toMatchObject({
      firstName: 'Alex',
      lastName: 'Morgan',
      fullName: 'Alex Morgan',
      email: 'alex@example.test',
      phone: '+447700900123',
      country: 'GB',
      city: 'Islington',
      address1: '243, Sample Place, Sample Road',
      postalCode: 'SW1A 1AA',
      cardholder: 'A Morgan',
      cardNumber: '378282246310005',
      expiry: '10/31',
      cvv: '6846',
      note: 'AMERICAN EXPRESS / CREDIT / PERSONAL / AMEX UK TEST BANK',
    })
    expect(extractCardBin(card.cardNumber)).toBe('378282')
  })

  it('splits consecutive extended blocks without blank lines and keeps country code priority', () => {
    const blockOne = `名字:Alex
姓氏:Morgan
全名:Alex Morgan
国家代码:GB
国家:United Kingdom
地址1:10 First Street
地址2:Suite 2
卡号:378282246310005
到期:10/31
CVV:6846
品牌:AMERICAN EXPRESS
发卡行:AMEX UK TEST BANK
国家:UNITED KINGDOM`
    const blockTwo = blockOne
      .replace('Alex', 'Jamie')
      .replace('Morgan', 'Taylor')
      .replace('Alex Morgan', 'Jamie Taylor')
      .replace('378282246310005', '378282246310013')
      .replace('Suite 2', 'Floor 3')

    const parsed = parseVirtualCardTextBlocks(`${blockOne}\n${blockTwo}`)
    expect(parsed.errors).toEqual([])
    expect(parsed.cards).toHaveLength(2)
    expect(parsed.cards[0]?.country).toBe('GB')
    expect(parsed.cards[0]?.address1).toBe('10 First Street, Suite 2')
    expect(parsed.cards[1]?.firstName).toBe('Jamie')
    expect(parsed.cards[1]?.cardNumber).toBe('378282246310013')
    expect(parsed.cards[1]?.address1).toBe('10 First Street, Floor 3')
  })
})
