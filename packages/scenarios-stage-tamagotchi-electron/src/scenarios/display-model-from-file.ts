import type { ElectronApplication, Page } from 'playwright'

import { env } from 'node:process'

import {
  readClientKeysExpression,
  readClientRowsExpression,
  readClientSettingsExpression,
  removeClientRowsExpression,
  writeClientRowsExpression,
  writeClientSettingsExpression,
} from '@proj-airi/stage-shared/client-rows'

import { defineStageTamagotchiScenario } from '../context'
import { waitForStageWindow } from '../runtime/windows'

export type DisplayModelInputFormat = 'live2d' | 'vrm' | 'mmd'

export interface DisplayModelInput {
  /** Select the AIRI importer whose accepted extensions match the file. */
  format: DisplayModelInputFormat
  /** Provide an absolute path visible to the machine running Vishot. */
  filePath: string
}

export interface ImportedDisplayModel {
  id: string
  mainPage: Page
  settingsPage: Page
  /** Restore persisted AIRI state and remove the imported IndexedDB fixture. */
  cleanup: () => Promise<void>
}

/** The fields of a stored character that this flow reads. The others are restored as they were. */
interface CharacterRow {
  card: {
    extensions?: {
      airi?: {
        avatarModels?: Array<{ id?: string, displayModelId?: string }>
        defaultAvatarModelId?: string
      }
    }
  }
}

interface PersistedState {
  characters: CharacterRow[]
  settings: Record<string, unknown>
}

/** The settings that this flow changes. The flags of an older release become step records when the store starts. */
const onboardingKeys = ['onboarding.legacy-completed', 'onboarding.legacy-skipped', 'onboarding.steps'] as const

const characters = { database: 'profile', store: 'characters' } as const
const settings = { database: 'profile', store: 'settings' } as const
const files = { database: 'blobs', store: 'files' } as const
/** The key of an imported model file: the prefix of imported files, then the ID of the display model. */
const importedFileKeyPrefix = 'device:'
const importedModelKeyPrefix = 'display-model-'
const modelRoutePath = '/settings/models'

/**
 * Imports and selects a display model through AIRI's user-facing model chooser.
 *
 * The returned cleanup owns every persisted value changed by this flow. Call it
 * after capture so repeated scenarios do not inherit a prior imported fixture.
 */
export async function importDisplayModelFromFile(
  electronApp: ElectronApplication,
  input: DisplayModelInput,
): Promise<ImportedDisplayModel> {
  if (!input.filePath.startsWith('/') && !/^[A-Z]:[\\/]/i.test(input.filePath))
    throw new Error('Display model input must be an absolute path')

  const mainPage = await findMainRenderer(electronApp)
  const persistedState = await snapshotPersistedState(mainPage)
  let settingsPage: Page | undefined
  let importedModelId: string | undefined

  try {
    await markOnboardingCompleted(mainPage)
    await closeOnboardingWindows(electronApp)
    await mainPage.reload({ waitUntil: 'domcontentloaded' })

    const mainWindow = await waitForStageWindow(electronApp, 'main')
    const existingModelIds = await readImportedModelIds(mainWindow.page)
    settingsPage = await openModelSettings(electronApp, mainWindow.page)
    importedModelId = await uploadModel(settingsPage, input, existingModelIds)

    await selectImportedModel(settingsPage, fileName(input.filePath))
    await waitForSelectedModel(mainWindow.page, importedModelId)

    const selectedModelId = importedModelId
    const selectedSettingsPage = settingsPage
    return {
      id: selectedModelId,
      mainPage: mainWindow.page,
      settingsPage: selectedSettingsPage,
      async cleanup() {
        await restorePersistedState(selectedSettingsPage, persistedState)
        await removeImportedModel(selectedSettingsPage, selectedModelId)
      },
    }
  }
  catch (error) {
    const cleanupPage = settingsPage ?? mainPage
    await restorePersistedState(cleanupPage, persistedState).catch(() => undefined)
    if (importedModelId)
      await removeImportedModel(cleanupPage, importedModelId).catch(() => undefined)
    throw error
  }
}

/**
 * Resolves the model input contract used by the reusable Vishot scenario.
 *
 * @example
 * // AIRI_DISPLAY_MODEL_FORMAT=vrm AIRI_DISPLAY_MODEL_PATH=/models/avatar.vrm
 * resolveDisplayModelInputFromEnvironment()
 * // => { format: 'vrm', filePath: '/models/avatar.vrm' }
 */
export function resolveDisplayModelInputFromEnvironment(
  environment: Record<string, string | undefined> = env,
): DisplayModelInput {
  const format = environment.AIRI_DISPLAY_MODEL_FORMAT
  const filePath = environment.AIRI_DISPLAY_MODEL_PATH

  if (format !== 'live2d' && format !== 'vrm' && format !== 'mmd')
    throw new Error('AIRI_DISPLAY_MODEL_FORMAT must be live2d, vrm, or mmd')

  if (!filePath)
    throw new Error('AIRI_DISPLAY_MODEL_PATH is required')

  return { format, filePath }
}

/**
 * Captures AIRI after importing the model provided through environment variables.
 *
 * Call stack:
 *
 * displayModelFromFileScenario
 *   -> {@link resolveDisplayModelInputFromEnvironment}
 *     -> {@link importDisplayModelFromFile}
 *       -> AIRI model chooser
 *         -> Vishot capture
 */
const displayModelFromFileScenario = defineStageTamagotchiScenario({
  id: 'display-model-from-file',
  async run({ capture, electronApp }) {
    const imported = await importDisplayModelFromFile(
      electronApp,
      resolveDisplayModelInputFromEnvironment(),
    )

    try {
      await imported.mainPage.locator('canvas').first().waitFor({ state: 'visible', timeout: 30_000 })
      await imported.mainPage.waitForTimeout(3_000)
      await capture('display-model-from-file', imported.mainPage)
    }
    finally {
      await imported.cleanup()
    }
  },
})

export default displayModelFromFileScenario

async function findMainRenderer(electronApp: ElectronApplication, timeout = 30_000): Promise<Page> {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    for (const page of electronApp.windows()) {
      const route = hashRoute(page.url())
      if (route === '/')
        return page
    }

    await new Promise(resolve => setTimeout(resolve, 250))
  }

  throw new Error('Timed out waiting for the AIRI main renderer')
}

async function markOnboardingCompleted(page: Page): Promise<void> {
  await page.evaluate(writeClientSettingsExpression({
    profile: { 'onboarding.legacy-completed': true, 'onboarding.legacy-skipped': false },
  }))
}

async function closeOnboardingWindows(electronApp: ElectronApplication): Promise<void> {
  for (const page of electronApp.windows()) {
    if (hashRoute(page.url()).startsWith('/onboarding'))
      await page.close().catch(() => undefined)
  }
}

async function openModelSettings(electronApp: ElectronApplication, mainPage: Page): Promise<Page> {
  const settingsButton = mainPage.locator('button').filter({
    has: mainPage.locator('[i-solar\\:settings-minimalistic-outline]'),
  }).first()

  if (!await settingsButton.isVisible().catch(() => false)) {
    await mainPage.locator('button').filter({
      has: mainPage.locator('[i-solar\\:alt-arrow-up-line-duotone]'),
    }).first().click({ force: true })
    await settingsButton.waitFor({ state: 'visible', timeout: 15_000 })
  }

  await settingsButton.click({ force: true })
  const settingsWindow = await waitForStageWindow(electronApp, 'settings')
  const settingsPage = settingsWindow.page

  const settingsContentSize = { width: 1200, height: 900 }
  const nativeSettingsWindow = await electronApp.browserWindow(settingsPage)

  try {
    // A Playwright viewport override does not resize the native Electron window.
    await nativeSettingsWindow.evaluate((window, size) => {
      window.setContentSize(size.width, size.height)
    }, settingsContentSize)
  }
  finally {
    await nativeSettingsWindow.dispose()
  }

  await settingsPage.waitForFunction(size => (
    globalThis.innerWidth === size.width
    && globalThis.innerHeight === size.height
  ), settingsContentSize)

  await settingsPage.evaluate((routePath) => {
    globalThis.location.hash = routePath
  }, modelRoutePath)
  await settingsPage.waitForURL(/#\/settings\/models/)

  const selectorButton = settingsPage.getByRole('button').filter({
    hasText: /select model|选择模型|選擇模型|モデルを選択|모델 선택/i,
  }).first()
  await selectorButton.waitFor({ state: 'visible', timeout: 30_000 })
  await selectorButton.click()

  return settingsPage
}

async function uploadModel(
  settingsPage: Page,
  input: DisplayModelInput,
  existingModelIds: Set<string>,
): Promise<string> {
  const optionsButton = settingsPage.getByRole('button', { name: 'Options for Display Models' }).first()
  await optionsButton.waitFor({ state: 'visible', timeout: 15_000 })
  await optionsButton.click()

  let menuItemName = 'MMD'
  if (input.format === 'live2d')
    menuItemName = 'Live2D'
  else if (input.format === 'vrm')
    menuItemName = 'VRM'

  const [fileChooser] = await Promise.all([
    settingsPage.waitForEvent('filechooser'),
    settingsPage.getByRole('menuitem', { name: menuItemName, exact: true }).click(),
  ])
  await fileChooser.setFiles(input.filePath)

  return waitForNewImportedModelId(settingsPage, existingModelIds)
}

async function selectImportedModel(settingsPage: Page, modelFileName: string): Promise<void> {
  const modelName = settingsPage.getByText(modelFileName, { exact: true }).first()
  await modelName.waitFor({ state: 'visible', timeout: 60_000 })

  const card = modelName.locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " block ")][1]')
  await card.click()

  const selectButton = card.locator('button').last()
  await selectButton.waitFor({ state: 'visible', timeout: 15_000 })
  await selectButton.click()
}

async function waitForSelectedModel(page: Page, importedModelId: string, timeout = 30_000): Promise<void> {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    const rows = await page.evaluate<CharacterRow[]>(readClientRowsExpression(characters))
    const selected = rows.some(({ card }) => {
      const extension = card.extensions?.airi
      return extension?.avatarModels?.some(avatarModel => (
        avatarModel.id === extension.defaultAvatarModelId
        && avatarModel.displayModelId === importedModelId
      ))
    })
    if (selected)
      return

    await page.waitForTimeout(250)
  }

  throw new Error('Timed out waiting for the character that shows the imported display model')
}

async function waitForNewImportedModelId(page: Page, existingModelIds: Set<string>, timeout = 60_000): Promise<string> {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    const modelIds = await readImportedModelIds(page)
    const importedModelId = [...modelIds].find(modelId => !existingModelIds.has(modelId))
    if (importedModelId)
      return importedModelId

    await page.waitForTimeout(250)
  }

  throw new Error('Timed out waiting for the imported display model')
}

async function readImportedModelIds(page: Page): Promise<Set<string>> {
  const keys = await page.evaluate<string[]>(readClientKeysExpression(files))
  return new Set(keys
    .filter(key => key.startsWith(`${importedFileKeyPrefix}${importedModelKeyPrefix}`))
    .map(key => key.slice(importedFileKeyPrefix.length)))
}

async function removeImportedModel(page: Page, importedModelId: string): Promise<void> {
  await page.evaluate(removeClientRowsExpression(files, [`${importedFileKeyPrefix}${importedModelId}`]))
}

async function snapshotPersistedState(page: Page): Promise<PersistedState> {
  return {
    characters: await page.evaluate<CharacterRow[]>(readClientRowsExpression(characters)),
    settings: await page.evaluate<Record<string, unknown>>(readClientSettingsExpression()),
  }
}

async function restorePersistedState(page: Page, state: PersistedState): Promise<void> {
  const updatedAt = Date.now()
  await page.evaluate(writeClientRowsExpression(characters, state.characters.map(row => ({ ...row, updatedAt }))))
  await page.evaluate(removeClientRowsExpression(settings, onboardingKeys.filter(key => !(key in state.settings))))
  await page.evaluate(writeClientSettingsExpression({
    profile: Object.fromEntries(onboardingKeys.filter(key => key in state.settings).map(key => [key, state.settings[key]])),
  }))
}

function hashRoute(url: string): string {
  const hashIndex = url.indexOf('#')
  if (hashIndex === -1)
    return ''

  return url.slice(hashIndex + 1) || '/'
}

function fileName(filePath: string): string {
  const normalizedPath = filePath.replaceAll('\\', '/')
  return normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1)
}
