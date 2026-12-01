export const LAB_CARD_PATTERN = /^RLAB-[A-Z0-9]{16,32}$/i
export const LAB_CARD_MAX_LENGTH = 37

export type LabCardValidationProblem = 'empty' | 'plugin_card' | 'invalid_format'

export function validateLaboratoryCard(value: string): LabCardValidationProblem | null {
  const code = value.trim()
  if (!code) return 'empty'
  if (/^RAC-/i.test(code)) return 'plugin_card'
  if (code.length > LAB_CARD_MAX_LENGTH || !LAB_CARD_PATTERN.test(code)) {
    return 'invalid_format'
  }
  return null
}

export function normalizeLaboratoryCard(value: string): string {
  const problem = validateLaboratoryCard(value)
  if (problem === 'empty') throw new Error('请输入实验室验证码')
  if (problem === 'plugin_card') {
    throw new Error('这是 RAC- 插件激活码；实验室门禁请输入 RLAB- 开头的验证码')
  }
  if (problem) {
    throw new Error('实验室验证码格式无效，请输入 RLAB- 开头、后接 16–32 位字母或数字的验证码')
  }
  return value.trim().toUpperCase()
}
