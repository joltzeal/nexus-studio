import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import v2Allowlist from './apps/desktop-v2/eslint.allowlist.json' with { type: 'json' }

const v2Prefix = (files) => files.map((file) => `apps/desktop-v2/${file}`)
const RAW_CONTROLS = ['button', 'input', 'select', 'textarea'].map((tag) => ({
  selector: `JSXOpeningElement[name.name="${tag}"]`,
  message: `Raw <${tag}> is banned in the app: use the kit component instead.`,
}))
const TITLE_MESSAGE =
  "Native title= is banned: use IconButton's label or the kit Tooltip."
const NATIVE_TITLE = [
  {
    selector: 'JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name="title"]',
    message: TITLE_MESSAGE,
  },
  {
    selector:
      'JSXOpeningElement[name.name=/^(Button|IconButton|Badge|Chip|Tag|Checkbox|Radio|Switch|Input|Textarea|Slider)$/] > JSXAttribute[name.name="title"]',
    message: TITLE_MESSAGE,
  },
]
const LABEL_WRAPS = ['SegmentControl', 'SelectField', 'Select'].map((name) => ({
  selector: `JSXElement[openingElement.name.name="label"] JSXOpeningElement[name.name="${name}"]`,
  message: `A <label> must not wrap a ${name}: a click on the caption would change the value (WIG-01).`,
}))
const v2OnlyRaw = v2Prefix(
  v2Allowlist.rawControls.filter((f) => !v2Allowlist.nativeTitle.includes(f)),
)
const v2OnlyTitle = v2Prefix(
  v2Allowlist.nativeTitle.filter((f) => !v2Allowlist.rawControls.includes(f)),
)
const v2Both = v2Prefix(
  v2Allowlist.rawControls.filter((f) => v2Allowlist.nativeTitle.includes(f)),
)
const v2Block = (files, rule) =>
  files.length > 0 ? [{ files, rules: { 'no-restricted-syntax': rule } }] : []

export default defineConfig([
  globalIgnores([
    '**/node_modules/**',
    '**/dist/**',
    '**/dist-mock/**',
    '**/target/**',
    '**/src-tauri/gen/**',
    '**/coverage/**',
    'extensions/**/build/**',
    'plugins/**',
    'market/**',
    'script-packs/**',
    'scripts/cdp-tasks/private/**',
    'scripts/cdp-tasks/*-pack/**',
    '!scripts/cdp-tasks/sample-pack/**',
    'scripts/cdp-tasks/*-pack.test.mjs',
    'scripts/cdp-tasks/debug-pack.mjs',
    'scripts/cdp-tasks/debug-pack.test.mjs',
    'scripts/cdp-tasks/*.local.*',
    'apps/desktop-v2/ui-kit/**',
    'apps/desktop-v2/scripts/**',
    'apps/desktop-v2/e2e/**',
    'apps/desktop-v2/src/dev/**',
    'apps/desktop-v2/*.config.*',
  ]),
  {
    files: ['**/*.{ts,tsx,mjs}'],
    ignores: ['apps/desktop-v2/**', 'extensions/raccoon-companion/**'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['extensions/raccoon-companion/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: { ...globals.browser, chrome: 'readonly' },
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['apps/desktop-v2/**'],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ['apps/desktop-v2/src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'no-restricted-syntax': ['error', ...RAW_CONTROLS, ...NATIVE_TITLE, ...LABEL_WRAPS],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tauri-apps/plugin-opener',
              importNames: ['openPath'],
              message: 'openPath runs what it opens. Use revealItemInDir (SEC-04).',
            },
          ],
        },
      ],
    },
  },
  ...v2Block(v2OnlyRaw, ['error', ...NATIVE_TITLE, ...LABEL_WRAPS]),
  ...v2Block(v2OnlyTitle, ['error', ...RAW_CONTROLS, ...LABEL_WRAPS]),
  ...v2Block(v2Both, 'off'),
])
