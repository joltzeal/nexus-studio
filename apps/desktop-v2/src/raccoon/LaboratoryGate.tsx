import { useEffect, useState, type FormEvent } from 'react'
import { Badge, Button, Input } from '@proxyshard/shardx-ui-kit'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { useT } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import {
  LAB_CARD_MAX_LENGTH,
  validateLaboratoryCard,
  type LabCardValidationProblem,
} from './laboratory-card.ts'
import {
  activateLaboratoryLicense,
  isLaboratoryLicensed,
  loadLaboratoryLicense,
  useLaboratoryLicense,
  type LaboratoryLicenseState,
} from './laboratory-license'

const STATE_BADGE_COLORS: Record<
  LaboratoryLicenseState,
  'success' | 'warning' | 'error' | 'gray'
> = {
  active: 'success',
  inactive: 'warning',
  expired: 'error',
  invalid: 'error',
  needsConnection: 'warning',
}

export function LaboratoryGate({ disabled = false }: { disabled?: boolean }) {
  const t = useT()
  const { status, loading, activating, error } = useLaboratoryLicense()
  const [card, setCard] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [editingCard, setEditingCard] = useState(false)

  useEffect(() => {
    void loadLaboratoryLicense().catch(() => {})
  }, [])

  const licensed = isLaboratoryLicensed(status)
  const showForm = !licensed || editingCard

  const problemMessage = (problem: LabCardValidationProblem | null): string | null => {
    switch (problem) {
      case 'empty':
        return t('raccoon.labGate.errEmpty')
      case 'plugin_card':
        return t('raccoon.labGate.errPluginCard')
      case 'invalid_format':
        return t('raccoon.labGate.errFormat')
      default:
        return null
    }
  }

  const cardProblem = card.trim() ? problemMessage(validateLaboratoryCard(card)) : null

  const stateLabel = (state: LaboratoryLicenseState | undefined): string => {
    switch (state) {
      case 'active':
        return t('raccoon.labGate.stateActive')
      case 'expired':
        return t('raccoon.labGate.stateExpired')
      case 'invalid':
        return t('raccoon.labGate.stateInvalid')
      case 'needsConnection':
        return t('raccoon.labGate.stateNeedsConnection')
      default:
        return t('raccoon.labGate.stateInactive')
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const problem = problemMessage(validateLaboratoryCard(card))
    if (problem) {
      setLocalError(problem)
      return
    }
    setLocalError(null)
    try {
      await activateLaboratoryLicense(card)
      setCard('')
      setEditingCard(false)
      toast.ok(t('raccoon.labGate.activatedToast'))
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const activeError = localError ?? error

  return (
    <SettingsGroup title={t('raccoon.labGate.groupTitle')}>
      <SettingRow
        id="native-lab-gate-status"
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{t('raccoon.labGate.statusTitle')}</span>
            <Badge
              size="small"
              shape="pill"
              color={STATE_BADGE_COLORS[status?.state ?? 'inactive']}
              dot={licensed}
            >
              {stateLabel(status?.state)}
            </Badge>
          </span>
        }
        help={
          status?.expiresAt
            ? t('raccoon.labGate.activeUntil', {
                date: new Date(status.expiresAt * 1000).toLocaleDateString(),
              })
            : t('raccoon.labGate.cardHelp')
        }
        control={() => (
          <div className="flex items-center gap-1.5">
            {licensed && !editingCard && (
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={loading || activating || disabled}
                onClick={() => {
                  setLocalError(null)
                  setCard('')
                  setEditingCard(true)
                }}
              >
                {t('raccoon.labGate.changeCard')}
              </Button>
            )}
            <Button
              size="xsmall"
              mode="ghost"
              variant="neutral"
              disabled={loading || activating || disabled}
              onClick={() => void loadLaboratoryLicense().catch(() => {})}
            >
              {t('raccoon.labGate.refreshStatus')}
            </Button>
          </div>
        )}
        below={
          showForm || activeError ? (
            <div className="flex flex-col gap-1.5">
              {showForm && (
                <form
                  onSubmit={(event) => void submit(event)}
                  className="flex max-w-xl items-start gap-2"
                >
                  <Input
                    aria-label={t('raccoon.labGate.cardTitle')}
                    inputSize="xsmall"
                    wrapperClassName="min-w-0 flex-1"
                    placeholder="RLAB-..."
                    secret
                    type="password"
                    autoComplete="off"
                    maxLength={LAB_CARD_MAX_LENGTH}
                    value={card}
                    error={cardProblem ?? undefined}
                    disabled={activating || disabled}
                    onChange={(event) => {
                      setCard(event.target.value)
                      setLocalError(null)
                    }}
                  />
                  <Button
                    type="submit"
                    size="xsmall"
                    isLoading={activating}
                    disabled={
                      activating || disabled || !card.trim() || cardProblem !== null
                    }
                  >
                    {t('raccoon.labGate.activateButton')}
                  </Button>
                  {licensed && editingCard && (
                    <Button
                      type="button"
                      size="xsmall"
                      mode="stroke"
                      variant="neutral"
                      disabled={activating}
                      onClick={() => {
                        setEditingCard(false)
                        setCard('')
                        setLocalError(null)
                      }}
                    >
                      {t('confirm.cancel')}
                    </Button>
                  )}
                </form>
              )}
              {activeError && (
                <p role="alert" className="m-0 text-help text-error-text">
                  {activeError}
                </p>
              )}
            </div>
          ) : undefined
        }
      />
    </SettingsGroup>
  )
}
