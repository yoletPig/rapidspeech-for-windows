/**
 * Shared message catalog. Status codes become text here so the tray, the
 * notifications, the overlay, and the settings window never drift apart.
 * Interface labels live next to the renderer that owns them.
 */
import type { EngineMessageCode } from './engine.js'
import type { SessionMessageCode } from './session.js'

export type Locale = 'zh-CN' | 'en-US'

/** Keys every process may render. */
export type MessageKey =
  | `session.${SessionMessageCode}`
  | `engine.${EngineMessageCode}`
  | 'app.name'
  | 'app.tagline'
  | 'tray.idle'
  | 'tray.recording'
  | 'tray.busy'
  | 'tray.error'
  | 'tray.menu.start'
  | 'tray.menu.stop'
  | 'tray.menu.reinsert'
  | 'tray.menu.settings'
  | 'tray.menu.openAtLogin'
  | 'tray.menu.quit'
  | 'notice.hotkeyConflict.title'
  | 'notice.hotkeyConflict.body'
  | 'hotkey.malformed'
  | 'hotkey.conflict'
  | 'hotkey.unsupportedKey'

export type MessageParams = Readonly<Record<string, string | number>>

const zhCN: Record<MessageKey, string> = {
  'app.name': 'RapidSpeech',
  'app.tagline': '本地离线语音输入',
  'session.inserted': '已输入 {chars} 字',
  'session.copied': '已复制到剪贴板',
  'session.focusChanged': '焦点已离开原窗口，结果已复制到剪贴板',
  'session.empty': '没有识别到语音内容',
  'session.cancelled': '已取消',
  'session.busy': '正在处理上一段录音',
  'session.micPermission': '没有麦克风权限，请在 Windows 隐私设置中允许桌面应用访问麦克风',
  'session.micUnavailable': '没有可用的麦克风',
  'session.deviceMissing': '选中的麦克风已断开，请在设置中重新选择',
  'session.startTimeout': '麦克风启动超时，请检查设备是否被其他程序占用',
  'session.recorderFailed': '录音失败',
  'session.engineUnavailable': '语音引擎未就绪，请先在设置中完成模型下载',
  'session.engineFailed': '语音引擎启动失败，请查看设置中的引擎诊断',
  'session.requestFailed': '识别失败，请重试',
  'session.injectFailed': '文字写入失败，结果已复制到剪贴板',
  'session.hotkeyConflict': '快捷键被其他程序占用，请更换',
  'session.unsupportedPlatform': '仅支持 Windows x64',
  'engine.firstRunDelay': '引擎首次启动可能需要约 1 分钟（杀毒软件正在检查）',
  'engine.missingBinary': '找不到语音引擎 rs-server.exe',
  'engine.binaryDownloadFailed': '语音引擎下载失败，请检查网络后重试',
  'engine.missingModel': '尚未下载语音模型',
  'engine.modelDownloadFailed': '模型下载失败，请更换下载源后重试',
  'engine.modelMismatch': '模型文件校验失败（SHA-256 不匹配），请重新下载',
  'engine.unsupportedCpu': '当前 CPU 不支持 AVX2 指令集，无法运行语音引擎',
  'engine.exited': '语音引擎异常退出',
  'engine.timeout': '语音引擎启动超时',
  'engine.probeFailed': '语音引擎自检未通过，正在重启',
  'tray.idle': 'RapidSpeech · 就绪  {hotkey}',
  'tray.recording': 'RapidSpeech · 正在录音…',
  'tray.busy': 'RapidSpeech · 正在识别…',
  'tray.error': 'RapidSpeech · 出错',
  'tray.menu.start': '开始听写',
  'tray.menu.stop': '停止听写',
  'tray.menu.reinsert': '重新写入上次结果',
  'tray.menu.settings': '设置…',
  'tray.menu.openAtLogin': '开机自动启动',
  'tray.menu.quit': '退出',
  'notice.hotkeyConflict.title': '快捷键无法注册',
  'notice.hotkeyConflict.body': '快捷键 {hotkey} 已被其他程序占用，请在设置中更换。',
  'hotkey.malformed': '快捷键格式不正确',
  'hotkey.conflict': '已被其他程序占用',
  'hotkey.unsupportedKey': '按住模式不支持这个按键',
}

const enUS: Record<MessageKey, string> = {
  'app.name': 'RapidSpeech',
  'app.tagline': 'Local, offline voice typing',
  'session.inserted': 'Typed {chars} characters',
  'session.copied': 'Copied to clipboard',
  'session.focusChanged': 'Focus left the original window; the result was copied to the clipboard',
  'session.empty': 'No speech detected',
  'session.cancelled': 'Cancelled',
  'session.busy': 'Still processing the previous recording',
  'session.micPermission': 'Microphone access is denied; allow desktop apps to use the microphone in Windows privacy settings',
  'session.micUnavailable': 'No usable microphone',
  'session.deviceMissing': 'The selected microphone is unplugged; pick another one in Settings',
  'session.startTimeout': 'The microphone did not start in time; check whether another app holds it',
  'session.recorderFailed': 'Recording failed',
  'session.engineUnavailable': 'The speech engine is not ready; download a model in Settings first',
  'session.engineFailed': 'The speech engine failed to start; see the engine diagnostics in Settings',
  'session.requestFailed': 'Recognition failed; please try again',
  'session.injectFailed': 'Could not type the text; the result was copied to the clipboard',
  'session.hotkeyConflict': 'The hotkey is taken by another app; choose another one',
  'session.unsupportedPlatform': 'Only Windows x64 is supported',
  'engine.firstRunDelay': 'The first engine start can take about a minute while antivirus checks it',
  'engine.missingBinary': 'The speech engine rs-server.exe is missing',
  'engine.binaryDownloadFailed': 'The speech engine could not be downloaded; check the connection and retry',
  'engine.missingModel': 'No speech model has been downloaded yet',
  'engine.modelDownloadFailed': 'The model download failed; switch the download source and retry',
  'engine.modelMismatch': 'The model file failed its SHA-256 check; download it again',
  'engine.unsupportedCpu': 'This CPU lacks the AVX2 instructions the speech engine needs',
  'engine.exited': 'The speech engine exited unexpectedly',
  'engine.timeout': 'The speech engine did not start in time',
  'engine.probeFailed': 'The speech engine failed its self-test and is being restarted',
  'tray.idle': 'RapidSpeech · ready  {hotkey}',
  'tray.recording': 'RapidSpeech · recording…',
  'tray.busy': 'RapidSpeech · transcribing…',
  'tray.error': 'RapidSpeech · error',
  'tray.menu.start': 'Start dictation',
  'tray.menu.stop': 'Stop dictation',
  'tray.menu.reinsert': 'Type the last result again',
  'tray.menu.settings': 'Settings…',
  'tray.menu.openAtLogin': 'Start with Windows',
  'tray.menu.quit': 'Quit',
  'notice.hotkeyConflict.title': 'The hotkey could not be registered',
  'notice.hotkeyConflict.body': '{hotkey} is already taken by another app. Choose a different hotkey in Settings.',
  'hotkey.malformed': 'Not a valid hotkey',
  'hotkey.conflict': 'Already taken by another app',
  'hotkey.unsupportedKey': 'Hold mode does not support this key',
}

const CATALOG: Record<Locale, Record<MessageKey, string>> = { 'zh-CN': zhCN, 'en-US': enUS }

/** List every key so completeness is testable. */
export const MESSAGE_KEYS: readonly MessageKey[] = Object.keys(zhCN) as MessageKey[]

/**
 * Resolve the interface language: an explicit choice wins, otherwise a Chinese
 * Windows display language selects Chinese and everything else selects English.
 * @param preference - the `locale` setting.
 * @param systemLocale - `app.getLocale()` or `navigator.language`.
 * @returns the locale to render.
 */
export function resolveLocale(preference: string, systemLocale: string): Locale {
  if (preference === 'zh-CN' || preference === 'en-US') return preference
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

/**
 * Look up a message and fill its `{name}` placeholders.
 * @param locale - interface language.
 * @param key - message key.
 * @param params - placeholder values.
 * @returns the rendered text; unknown keys fall back to the key itself.
 */
export function t(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = CATALOG[locale][key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}
