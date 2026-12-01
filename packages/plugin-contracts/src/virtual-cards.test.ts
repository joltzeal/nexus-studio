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
邮箱：ashpointer@live.co.uk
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
      email: 'ashpointer@live.co.uk',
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
})
