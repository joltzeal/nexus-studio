import type { BadgeColor } from '@proxyshard/shardx-ui-kit'
import type { SemanticTone } from '@nexus/plugin-contracts/entity-ref'
import type { LabelColorId } from '../../../shared/constants'

export const SEMANTIC_BADGE_COLORS: Record<SemanticTone, BadgeColor> = {
  neutral: 'gray',
  info: 'information',
  success: 'success',
  warning: 'warning',
  danger: 'error',
}

export const SEMANTIC_LABEL_COLORS: Record<SemanticTone, LabelColorId | null> = {
  neutral: null,
  info: 'blue',
  success: 'green',
  warning: 'orange',
  danger: 'red',
}

export function badgeColorForTone(tone: SemanticTone | null | undefined): BadgeColor {
  if (!tone) return 'gray'
  return SEMANTIC_BADGE_COLORS[tone] ?? 'gray'
}

export function labelColorIdForTone(
  tone: SemanticTone | null | undefined,
): LabelColorId | null {
  if (!tone) return null
  return SEMANTIC_LABEL_COLORS[tone] ?? null
}
