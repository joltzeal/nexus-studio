import { useMemo, useState } from 'react'
import {
  Badge,
  Button,
  Card,
  DialogModal,
  Input,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import {
  AssistantIcon,
  FileGlyphIcon,
  GlobeIcon,
  NavBrowsersIcon,
  NavSettingsIcon,
  PlayIcon,
  RegenerateIcon,
  TemplateIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { useAssistant } from '../../raccoon/assistant/store'

interface PlaybookField {
  key: string
  label: string
  placeholder: string
  defaultValue: string
  multiline?: boolean
}

interface BuiltinPlaybook {
  id: 'niche' | 'voc' | 'margin' | 'workbench' | 'sales'
  title: string
  desc: string
  category: string
  fields: readonly PlaybookField[]
  buildPrompt: (values: Record<string, string>) => string
}

function buildBuiltinPlaybooks(t: ReturnType<typeof useT>): BuiltinPlaybook[] {
  return [
    {
      id: 'niche',
      title: t('assistant.playbooks.niche.title'),
      desc: t('assistant.playbooks.niche.desc'),
      category: t('assistant.playbooks.catEcommerce'),
      fields: [
        {
          key: 'keyword',
          label: t('assistant.playbooks.fieldKeyword'),
          placeholder: t('assistant.playbooks.niche.keywordPh'),
          defaultValue: '',
        },
        {
          key: 'market',
          label: t('assistant.playbooks.fieldMarket'),
          placeholder: t('assistant.playbooks.niche.marketPh'),
          defaultValue: 'US Amazon',
        },
        {
          key: 'priceRange',
          label: t('assistant.playbooks.fieldPriceRange'),
          placeholder: t('assistant.playbooks.niche.pricePh'),
          defaultValue: '$25 - $60',
        },
        {
          key: 'marginFloor',
          label: t('assistant.playbooks.fieldMarginFloor'),
          placeholder: t('assistant.playbooks.niche.marginPh'),
          defaultValue: '35%',
        },
      ],
      buildPrompt: (v) =>
        [
          `请围绕类目/关键词「${v.keyword || '目标类目'}」在「${v.market || 'US Amazon'}」市场执行一次深度选品调研：`,
          `1. 先调用 plan_steps 制定调研计划，并结合已有业务记忆（memory_search）；`,
          `2. 使用 spawn_subagents 并行从市场趋势、头部竞品卖点与价格带（目标 ${v.priceRange || '$25 - $60'}）、以及差异化痛点三个角度执行 web_search / web_fetch 调研；`,
          `3. 使用 calculate 精算参考毛利率（目标下限 ${v.marginFloor || '35%'}）、ROI 与盈亏平衡 ACOS；`,
          `4. 最后用 export_artifact 导出一份结构化选品调研报告（Markdown 或 XLSX），并在回复中给出 Go / Watch / Drop 结论。`,
        ].join('\n'),
    },
    {
      id: 'voc',
      title: t('assistant.playbooks.voc.title'),
      desc: t('assistant.playbooks.voc.desc'),
      category: t('assistant.playbooks.catEcommerce'),
      fields: [
        {
          key: 'target',
          label: t('assistant.playbooks.fieldTargetProduct'),
          placeholder: t('assistant.playbooks.voc.targetPh'),
          defaultValue: '',
        },
        {
          key: 'focus',
          label: t('assistant.playbooks.fieldFocusAngles'),
          placeholder: t('assistant.playbooks.voc.focusPh'),
          defaultValue: '质量缺陷、物流包装、使用场景、客服/售后',
        },
      ],
      buildPrompt: (v) =>
        [
          `请对竞品「${v.target || '目标竞品'}」进行用户评价与差评 VOC（Voice of Customer）提炼：`,
          `1. 优先用 web_search / web_fetch 收集公开评论与论坛讨论，若需要深入页面再申请受控浏览器抓取；`,
          `2. 重点围绕「${v.focus || '质量缺陷、包装、场景、售后'}」归纳 Top 10 痛点、出现频率与原声摘录；`,
          `3. 输出可落地的产品改进清单、Listing 卖点反击文案与 QA 话术，并通过 export_artifact 导出 CSV/Markdown 报告。`,
        ].join('\n'),
    },
    {
      id: 'margin',
      title: t('assistant.playbooks.margin.title'),
      desc: t('assistant.playbooks.margin.desc'),
      category: t('assistant.playbooks.catAnalytics'),
      fields: [
        {
          key: 'goal',
          label: t('assistant.playbooks.fieldAnalysisGoal'),
          placeholder: t('assistant.playbooks.margin.goalPh'),
          defaultValue: '按 SKU 清洗去重、计算净毛利率并筛选 Top 20 潜力品',
          multiline: true,
        },
        {
          key: 'assumptions',
          label: t('assistant.playbooks.fieldAssumptions'),
          placeholder: t('assistant.playbooks.margin.assumptionsPh'),
          defaultValue: '平台佣金 15%，头程物流 $4/kg，汇率 7.2',
        },
      ],
      buildPrompt: (v) =>
        [
          `请协助完成数据表格清洗与跨境利润精算（我将上传 CSV / XLSX 附件，或使用当前会话中的表格）：`,
          `- 分析目标：${v.goal || '按 SKU 计算毛利并排序'}`,
          `- 测算假设：${v.assumptions || '平台佣金 15%，汇率 7.2'}`,
          `请使用 parse_attachment、query_table 与 calculate 工具确保零心算误差，最终使用 export_artifact 导出清洗后的 XLSX 结果表。`,
        ].join('\n'),
    },
    {
      id: 'workbench',
      title: t('assistant.playbooks.workbench.title'),
      desc: t('assistant.playbooks.workbench.desc'),
      category: t('assistant.playbooks.catOperations'),
      fields: [
        {
          key: 'scope',
          label: t('assistant.playbooks.fieldScope'),
          placeholder: t('assistant.playbooks.workbench.scopePh'),
          defaultValue: '当前 Workspace 全部环境与代理库',
        },
        {
          key: 'checks',
          label: t('assistant.playbooks.fieldCheckItems'),
          placeholder: t('assistant.playbooks.workbench.checksPh'),
          defaultValue:
            '检查连接在线状态、统计未绑代理或失效代理、列出长期未启动环境并汇总建议',
          multiline: true,
        },
      ],
      buildPrompt: (v) =>
        [
          `请对工作台范围「${v.scope || '当前 Workspace'}」执行一次只读健康巡检与环境核对：`,
          `- 巡检项目：${v.checks || '连接状态、代理健康、Profile 分组与扩展分布'}`,
          `请先调用 list_connections、list_profiles、list_folders、list_proxies 收集真实状态，再给出异常项汇总与修复建议（涉及修改或删除的操作请走审批）。`,
        ].join('\n'),
    },
    {
      id: 'sales',
      title: t('assistant.playbooks.sales.title'),
      desc: t('assistant.playbooks.sales.desc'),
      category: t('assistant.playbooks.catSalesAgent'),
      fields: [
        {
          key: 'target',
          label: t('assistant.playbooks.fieldBatchScope'),
          placeholder: t('assistant.playbooks.sales.targetPh'),
          defaultValue: '最近一次运行的 Sales Agent 批次',
        },
        {
          key: 'focus',
          label: t('assistant.playbooks.fieldDiagnosisFocus'),
          placeholder: t('assistant.playbooks.sales.focusPh'),
          defaultValue: '排查失败/暂停账号、导出事件摘要并给出下一步恢复建议',
          multiline: true,
        },
      ],
      buildPrompt: (v) =>
        [
          `请对 Sales Agent「${v.target || '最近批次'}」执行只读状态诊断与事件复盘：`,
          `- 排查重点：${v.focus || '失败项、待接管项、异常日志与恢复建议'}`,
          `请优先调用 sales_agent_list_batches、sales_agent_get_batch 与 sales_agent_list_events 核实真实数据；如需暂停或继续执行，再向我发起确认。`,
        ].join('\n'),
    },
  ]
}

function playbookIcon(id: BuiltinPlaybook['id']) {
  switch (id) {
    case 'niche':
      return <GlobeIcon className="size-3.5 text-primary-text" />
    case 'voc':
      return <AssistantIcon className="size-3.5 text-primary-text" />
    case 'margin':
      return <FileGlyphIcon className="size-3.5 text-primary-text" />
    case 'workbench':
      return <NavBrowsersIcon className="size-3.5 text-primary-text" />
    case 'sales':
      return <RegenerateIcon className="size-3.5 text-primary-text" />
  }
}

export function AssistantPlaybooksView({
  configured,
  onLaunched,
}: {
  configured: boolean
  onLaunched: () => void
}) {
  const t = useT()
  const settings = useAssistant((s) => s.settings)
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const launchPlaybookPrompt = useAssistant((s) => s.launchPlaybookPrompt)

  const playbooks = useMemo(() => buildBuiltinPlaybooks(t), [t])
  const [activePlaybookId, setActivePlaybookId] = useState<BuiltinPlaybook['id'] | null>(
    null,
  )
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const activePlaybook = useMemo(
    () => playbooks.find((p) => p.id === activePlaybookId) ?? null,
    [playbooks, activePlaybookId],
  )

  const openPlaybookModal = (playbook: BuiltinPlaybook) => {
    const initial: Record<string, string> = {}
    for (const field of playbook.fields) {
      initial[field.key] = field.defaultValue
    }
    setFieldValues(initial)
    setActivePlaybookId(playbook.id)
  }

  const handleConfirmPlaybook = async (sendImmediately: boolean) => {
    if (!activePlaybook) return
    const prompt = activePlaybook.buildPrompt(fieldValues)
    setSubmitting(true)
    try {
      await launchPlaybookPrompt(prompt, {
        title: activePlaybook.title,
        sendImmediately: sendImmediately && configured && nativeAvailable,
      })
      setActivePlaybookId(null)
      onLaunched()
    } finally {
      setSubmitting(false)
    }
  }

  const handleLaunchCustomPrompt = async (label: string, body: string) => {
    await launchPlaybookPrompt(body, {
      title: label,
      sendImmediately: false,
    })
    onLaunched()
  }

  return (
    <div className="flex flex-col gap-6 py-2">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="m-0 text-body font-semibold text-text-strong-950">
              {t('assistant.playbooks.builtinHeading')}
            </h2>
            <p className="mt-0.5 mb-0 text-secondary text-text-sub-600">
              {t('assistant.playbooks.builtinDesc')}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {playbooks.map((pb) => (
            <Card key={pb.id} className="flex flex-col justify-between gap-3 p-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex h-[28px] w-[28px] items-center justify-center rounded-control bg-primary-tint">
                      {playbookIcon(pb.id)}
                    </div>
                    <span className="text-ui font-semibold text-text-strong-950">
                      {pb.title}
                    </span>
                  </div>
                  <Badge size="small" color="gray" variant="soft">
                    {pb.category}
                  </Badge>
                </div>
                <p className="m-0 text-secondary text-text-sub-600">{pb.desc}</p>
              </div>
              <div className="flex items-center justify-end">
                <Button
                  size="small"
                  mode="stroke"
                  variant="neutral"
                  leftIcon={<PlayIcon className="size-3.5" />}
                  onClick={() => openPlaybookModal(pb)}
                >
                  {t('assistant.playbooks.configureAndRun')}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="m-0 text-body font-semibold text-text-strong-950">
              {t('assistant.playbooks.customHeading')}
            </h2>
            <p className="mt-0.5 mb-0 text-secondary text-text-sub-600">
              {t('assistant.playbooks.customDesc')}
            </p>
          </div>
          <Button
            size="small"
            mode="stroke"
            variant="neutral"
            leftIcon={<NavSettingsIcon className="size-3.5" />}
            onClick={() => void useNav.getState().openSettings('assistant')}
          >
            {t('assistant.playbooks.manageCustom')}
          </Button>
        </div>

        {settings.customPrompts.length === 0 ? (
          <Card className="p-4 text-secondary text-text-sub-600">
            {t('assistant.playbooks.customEmpty')}
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {settings.customPrompts.map((prompt) => (
              <Card key={prompt.id} className="flex flex-col justify-between gap-3 p-4">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <TemplateIcon className="size-3.5 shrink-0 text-primary-text" />
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {prompt.title}
                    </span>
                    <Badge size="small" color="gray" variant="soft">
                      /{prompt.command}
                    </Badge>
                  </div>
                  <p className="m-0 line-clamp-3 text-secondary text-text-sub-600">
                    {prompt.description || prompt.template}
                  </p>
                </div>
                <div className="flex items-center justify-end">
                  <Button
                    size="small"
                    mode="stroke"
                    variant="neutral"
                    onClick={() =>
                      void handleLaunchCustomPrompt(prompt.title, prompt.template)
                    }
                  >
                    {t('assistant.playbooks.useInChat')}
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <DialogModal
        open={activePlaybook !== null}
        onClose={() => !submitting && setActivePlaybookId(null)}
        title={activePlaybook?.title ?? ''}
        confirmLabel={
          configured && nativeAvailable
            ? t('assistant.playbooks.startNow')
            : t('assistant.playbooks.fillComposer')
        }
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setActivePlaybookId(null)}
        onConfirm={() => void handleConfirmPlaybook(true)}
        isLoading={submitting}
        footerNote={
          configured && nativeAvailable ? (
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              onClick={() => void handleConfirmPlaybook(false)}
            >
              {t('assistant.playbooks.fillComposer')}
            </Button>
          ) : undefined
        }
      >
        {activePlaybook && (
          <div className="flex flex-col gap-3 py-inset">
            <p className="m-0 text-secondary text-text-sub-600">
              {activePlaybook.desc}
            </p>
            {activePlaybook.fields.map((field) => (
              <div key={field.key} className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {field.label}
                </span>
                {field.multiline ? (
                  <Textarea
                    rows={3}
                    value={fieldValues[field.key] ?? ''}
                    placeholder={field.placeholder}
                    onChange={(e) =>
                      setFieldValues((prev) => ({
                        ...prev,
                        [field.key]: e.target.value,
                      }))
                    }
                  />
                ) : (
                  <Input
                    inputSize="small"
                    value={fieldValues[field.key] ?? ''}
                    placeholder={field.placeholder}
                    onChange={(e) =>
                      setFieldValues((prev) => ({
                        ...prev,
                        [field.key]: e.target.value,
                      }))
                    }
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </DialogModal>
    </div>
  )
}
