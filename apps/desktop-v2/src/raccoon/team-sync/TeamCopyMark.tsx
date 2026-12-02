import { Tooltip } from '@proxyshard/shardx-ui-kit'
import { useT } from '../../shared/i18n'
import { SpaceTeamIcon } from '../../shared/icons'
import { useRaccoonSpace } from './store'

const NO_TEAMS: readonly string[] = []

/// After a personal profile's name: it also lives in one or more joined teams
/// (published copies), named on hover. Nothing outside the personal workspace.
export function TeamCopyMark({ profileId }: { profileId: string }) {
  const t = useT()
  const teamIds = useRaccoonSpace((s) => s.teamMembership[profileId] ?? NO_TEAMS)
  const teams = useRaccoonSpace((s) => s.state?.teams)
  if (teamIds.length === 0) return null
  const names = (teams ?? [])
    .filter((team) => teamIds.includes(team.id))
    .map((team) => team.name)
    .join('、')
  const label = t('raccoon.teamSync.inTeamsTooltip', { teams: names })
  return (
    <Tooltip content={label} warm={false} delay={700}>
      <span data-team-copy className="inline-flex shrink-0 text-icon-soft-400">
        <SpaceTeamIcon aria-hidden="true" className="size-3.5" />
        <span className="sr-only">{label}</span>
      </span>
    </Tooltip>
  )
}
