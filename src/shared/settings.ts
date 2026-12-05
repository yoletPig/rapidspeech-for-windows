/** User settings shared by every process; the schema is the single source of defaults. */
import { z } from 'zod'

/** How the hotkey bounds a recording. */
export const TRIGGER_MODES = ['hold', 'toggle'] as const
/** How the transcript reaches the focused field. */
export const INSERT_MODES = ['paste', 'type', 'copyOnly'] as const
/** Keystroke that triggers a paste in the foreground application. */
export const PASTE_SHORTCUTS = ['ctrlV', 'shiftInsert'] as const
/** Feedback sounds played by the overlay. */
export const SOUND_MODES = ['off', 'subtle'] as const
/** Interface language; `system` follows the Windows display language. */
export const LOCALES = ['system', 'zh-CN', 'en-US'] as const

/** Default hotkey: hold to talk, one left hand. */
export const DEFAULT_HOTKEY = 'CommandOrControl+Alt+R'
/** Idle period before the engine process is stopped. */
const DEFAULT_IDLE_TIMEOUT_MS = 300_000

// Constraints only. Defaults live in `settingsSchema`, so that `.partial()` cannot re-apply them.
const fields = {
  hotkey: z.string().trim().min(1),
  triggerMode: z.enum(TRIGGER_MODES),
  /** Longest recording before the session finalizes on its own. */
  maxDurationSeconds: z.number().int().min(5).max(600),
  /** Catalog model id; must be listed in the model catalog. */
  modelId: z.string().trim().min(1),
  /** Microphone device id; empty means the system default input. */
  inputDeviceId: z.string(),
  echoCancellation: z.boolean(),
  noiseSuppression: z.boolean(),
  /** Seconds to keep the microphone open after a session; zero closes it immediately. */
  keepWarmSeconds: z.number().int().min(0).max(300),
  insertMode: z.enum(INSERT_MODES),
  restoreClipboard: z.boolean(),
  /** Grace period for the target application to consume the paste before the clipboard is restored. */
  clipboardRestoreDelayMs: z.number().int().min(100).max(3000),
  pasteShortcut: z.enum(PASTE_SHORTCUTS),
  /** Remove SenseVoice-style `<|…|>` control tokens from transcripts. */
  stripControlTokens: z.boolean(),
  threads: z.number().int().min(1).max(64),
  /** Idle period before the engine is stopped; zero keeps it running until the app exits. */
  idleTimeoutMs: z.number().int().min(0).max(3_600_000),
  /** Start the engine as soon as the app launches instead of on the first hotkey press. */
  prewarm: z.boolean(),
  /** Extra argv appended to the engine command line. */
  extraServerArgs: z.array(z.string().min(1)),
  openAtLogin: z.boolean(),
  /** Launch into the tray without opening any window. */
  startHidden: z.boolean(),
  sounds: z.enum(SOUND_MODES),
  locale: z.enum(LOCALES),
  /** Set once the first-run wizard has been completed. */
  wizardDone: z.boolean(),
}

export const settingsSchema = z.object({
  /** Electron accelerator registered as the global hotkey. */
  hotkey: fields.hotkey.default(DEFAULT_HOTKEY),
  triggerMode: fields.triggerMode.default('hold'),
  maxDurationSeconds: fields.maxDurationSeconds.default(60),
  modelId: fields.modelId.default('xasr-q8_0'),
  inputDeviceId: fields.inputDeviceId.default(''),
  echoCancellation: fields.echoCancellation.default(true),
  noiseSuppression: fields.noiseSuppression.default(true),
  keepWarmSeconds: fields.keepWarmSeconds.default(0),
  insertMode: fields.insertMode.default('paste'),
  restoreClipboard: fields.restoreClipboard.default(true),
  clipboardRestoreDelayMs: fields.clipboardRestoreDelayMs.default(500),
  pasteShortcut: fields.pasteShortcut.default('ctrlV'),
  stripControlTokens: fields.stripControlTokens.default(true),
  threads: fields.threads.default(4),
  idleTimeoutMs: fields.idleTimeoutMs.default(DEFAULT_IDLE_TIMEOUT_MS),
  prewarm: fields.prewarm.default(false),
  extraServerArgs: fields.extraServerArgs.default([]),
  openAtLogin: fields.openAtLogin.default(false),
  startHidden: fields.startHidden.default(true),
  sounds: fields.sounds.default('off'),
  locale: fields.locale.default('system'),
  wizardDone: fields.wizardDone.default(false),
})

/** Every key optional and default-free: only what the caller actually sent comes back. */
export const settingsPatchSchema = z.object({
  hotkey: fields.hotkey.optional(),
  triggerMode: fields.triggerMode.optional(),
  maxDurationSeconds: fields.maxDurationSeconds.optional(),
  modelId: fields.modelId.optional(),
  inputDeviceId: fields.inputDeviceId.optional(),
  echoCancellation: fields.echoCancellation.optional(),
  noiseSuppression: fields.noiseSuppression.optional(),
  keepWarmSeconds: fields.keepWarmSeconds.optional(),
  insertMode: fields.insertMode.optional(),
  restoreClipboard: fields.restoreClipboard.optional(),
  clipboardRestoreDelayMs: fields.clipboardRestoreDelayMs.optional(),
  pasteShortcut: fields.pasteShortcut.optional(),
  stripControlTokens: fields.stripControlTokens.optional(),
  threads: fields.threads.optional(),
  idleTimeoutMs: fields.idleTimeoutMs.optional(),
  prewarm: fields.prewarm.optional(),
  extraServerArgs: fields.extraServerArgs.optional(),
  openAtLogin: fields.openAtLogin.optional(),
  startHidden: fields.startHidden.optional(),
  sounds: fields.sounds.optional(),
  locale: fields.locale.optional(),
  wizardDone: fields.wizardDone.optional(),
})

export type AppSettings = z.infer<typeof settingsSchema>
/** Partial update accepted from the settings window; unknown keys are dropped. */
export type SettingsPatch = z.infer<typeof settingsPatchSchema>

/** Settings with every default applied. */
export const DEFAULT_SETTINGS: AppSettings = settingsSchema.parse({})

/**
 * Validate raw settings data, falling back to defaults for missing keys.
 * @param input - parsed JSON from disk or a renderer.
 * @returns the validated settings.
 * @throws a ZodError naming the offending keys.
 */
export function parseSettings(input: unknown): AppSettings {
  return settingsSchema.parse(input ?? {})
}

/**
 * Check a partial update without applying it. Keys the caller omitted stay absent.
 * @param input - untrusted patch.
 * @returns the validated patch.
 * @throws a ZodError naming the offending keys.
 */
export function parseSettingsPatch(input: unknown): SettingsPatch {
  return settingsPatchSchema.parse(input ?? {})
}

/** Settings keys that the running engine consumes; a change to any of them respawns it. */
export const ENGINE_SETTINGS_KEYS = ['modelId', 'threads', 'extraServerArgs', 'idleTimeoutMs'] as const

/** The slice `engineSettingsChanged` inspects; both full settings and the engine's view satisfy it. */
export type EngineSettingsSlice = Pick<AppSettings, (typeof ENGINE_SETTINGS_KEYS)[number]>

/**
 * Whether the engine-affecting part of the settings moved. `extraServerArgs` is an
 * array, so it compares by value: every settings write produces fresh array instances
 * and an identity compare would respawn the engine after each unrelated change.
 * @param a - the settings the engine last applied.
 * @param b - the settings now current.
 * @returns whether the engine must be restarted to honour `b`.
 */
export function engineSettingsChanged(a: EngineSettingsSlice, b: EngineSettingsSlice): boolean {
  return ENGINE_SETTINGS_KEYS.some((key) => {
    if (key !== 'extraServerArgs') return a[key] !== b[key]
    const before = a.extraServerArgs
    const after = b.extraServerArgs
    return before.length !== after.length || before.some((argument, index) => argument !== after[index])
  })
}
