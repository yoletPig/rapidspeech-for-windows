/**
 * Win32 access through koffi: foreground window, key state, SendInput, clipboard
 * snapshot/restore, and the kill-on-close job that contains the engine process.
 * This is the only file that touches koffi; every caller depends on the `Win32` interface.
 */
import koffi from 'koffi'

/** Opaque Win32 handle (HWND, HGLOBAL, HANDLE) as koffi reports it: a BigInt pointer. */
export type BigHandle = bigint

/** One clipboard format and its raw bytes. */
export interface ClipboardFormat {
  readonly format: number
  readonly data: Uint8Array
}

/** Everything the snapshot could copy off the clipboard. */
export interface ClipboardSnapshot {
  readonly formats: readonly ClipboardFormat[]
}

export interface Win32 {
  /** Window that currently has the keyboard focus; undefined when there is none. */
  getForegroundWindow(): BigHandle | undefined
  isForeground(handle: BigHandle): boolean
  /** Whether the virtual key is down right now. */
  getAsyncKeyState(vk: number): boolean
  /** Synthesize one paste keystroke into the foreground window. */
  sendPaste(shortcut: 'ctrlV' | 'shiftInsert'): void
  /** Synthesize the text as Unicode keystrokes, one UTF-16 code unit per pair of events. */
  sendUnicodeText(text: string): void
  /** Clipboard sequence number, bumped by the system on every clipboard change. */
  clipboardSequenceNumber(): number
  /** Raw bytes of every HGLOBAL format; undefined when the clipboard could not be opened within the retry budget. */
  snapshotClipboard(): ClipboardSnapshot | undefined
  /** Put a snapshot back, emptying the clipboard first; true when every format was set. */
  restoreClipboard(snapshot: ClipboardSnapshot): boolean
  /** Add a process to the kill-on-close job so it dies with this app; false when the job or the process is unavailable. */
  assignKillOnCloseJob(pid: number): boolean
  /** Whether the CPU reports AVX2, which the engine build requires. */
  hasAvx2(): boolean
}

/** Input type of `INPUT` for keyboard events. */
const INPUT_KEYBOARD = 0x1
const KEYEVENTF_KEYUP = 0x2
const KEYEVENTF_UNICODE = 0x4
/** `sizeof(INPUT)` on x64: DWORD type, then the MOUSEINPUT-sized union at an 8-byte boundary. */
const INPUT_SIZE_X64 = 40
/** Events per SendInput call; bounds the memory koffi marshals for one call. */
const SEND_BATCH_EVENTS = 128

const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_V = 0x56
const VK_INSERT = 0x2D

/** Attempts to open the clipboard before giving up; another process may hold it briefly. */
const CLIPBOARD_OPEN_ATTEMPTS = 10
const CLIPBOARD_OPEN_DELAY_MS = 10

const GMEM_MOVEABLE = 0x0002

/** Standard formats backed by GDI or kernel objects rather than global memory; they cannot be copied as bytes. */
const NON_GLOBAL_FORMATS: ReadonlySet<number> = new Set([
  0x02, // CF_BITMAP
  0x03, // CF_METAFILEPICT
  0x07, // CF_OWNERDISPLAY
  0x09, // CF_PALETTE
  0x0E, // CF_ENHMETAFILE
  0x82, // CF_DSPBITMAP
  0x83, // CF_DSPMETAFILEPICT
  0x8E, // CF_DSPENHMETAFILE
])

const JobObjectExtendedLimitInformation = 9
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100
/** PF_AVX2_INSTRUCTIONS_AVAILABLE */
const PF_AVX2_INSTRUCTIONS_AVAILABLE = 40

/** One synthesized keyboard event in the shape koffi encodes into `INPUT`. */
interface KeyboardInput {
  readonly type: number
  readonly u: {
    readonly ki: {
      readonly wVk: number
      readonly wScan: number
      readonly dwFlags: number
      readonly time: number
      readonly dwExtraInfo: number
    }
  }
}

/** Extended job limits as Win32 lays them out; every member but `LimitFlags` stays zero. */
interface ExtendedLimitInformation {
  readonly BasicLimitInformation: { readonly LimitFlags: number }
}

/** The Win32 functions this module calls, with koffi's `any` results narrowed. */
interface Win32Api {
  GetForegroundWindow(): BigHandle | null
  GetAsyncKeyState(vk: number): number
  SendInput(count: number, inputs: readonly KeyboardInput[], size: number): number
  OpenClipboard(owner: null): boolean
  CloseClipboard(): boolean
  EmptyClipboard(): boolean
  EnumClipboardFormats(previous: number): number
  GetClipboardData(format: number): BigHandle | null
  SetClipboardData(format: number, memory: BigHandle): BigHandle | null
  GetClipboardSequenceNumber(): number
  GlobalAlloc(flags: number, bytes: number): BigHandle | null
  GlobalFree(memory: BigHandle): BigHandle | null
  GlobalLock(memory: BigHandle): BigHandle | null
  GlobalUnlock(memory: BigHandle): boolean
  GlobalSize(memory: BigHandle): number
  CreateJobObjectW(attributes: null, name: null): BigHandle | null
  SetInformationJobObject(job: BigHandle, infoClass: number, info: ExtendedLimitInformation, size: number): boolean
  AssignProcessToJobObject(job: BigHandle, process: BigHandle): boolean
  OpenProcess(access: number, inherit: boolean, pid: number): BigHandle | null
  CloseHandle(handle: BigHandle): boolean
  IsProcessorFeaturePresent(feature: number): boolean
}

/** The declared functions plus the struct sizes the calls need. */
interface Win32Bindings {
  readonly api: Win32Api
  readonly inputSize: number
  readonly limitInfoSize: number
}

let bindings: Win32Bindings | undefined

/** Sleep on the calling thread; used only for the few-millisecond clipboard retry. */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) { /* spin */ }
  }
}

/**
 * Declare every function once. Types are passed as objects rather than by name, so a
 * misspelled type name can never reach koffi's parser.
 */
function loadBindings(): Win32Bindings {
  if (bindings !== undefined) return bindings
  if (process.arch !== 'x64') throw new Error(`RapidSpeech supports Windows x64 only; this machine is ${process.arch}`)
  const user32 = koffi.load('user32.dll')
  const kernel32 = koffi.load('kernel32.dll')

  const HANDLE = koffi.pointer('RS_HANDLE', koffi.opaque())
  const BYTE_POINTER = koffi.pointer('uint8_t')
  const MOUSEINPUT = koffi.struct('RS_MOUSEINPUT', {
    dx: 'int32_t', dy: 'int32_t', mouseData: 'uint32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t',
  })
  const KEYBDINPUT = koffi.struct('RS_KEYBDINPUT', {
    wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t',
  })
  const HARDWAREINPUT = koffi.struct('RS_HARDWAREINPUT', { uMsg: 'uint32_t', wParamL: 'uint16_t', wParamH: 'uint16_t' })
  const INPUT = koffi.struct('RS_INPUT', {
    type: 'uint32_t',
    u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }),
  })
  const BASIC_LIMIT_INFORMATION = koffi.struct('RS_JOBOBJECT_BASIC_LIMIT_INFORMATION', {
    PerProcessUserTimeLimit: 'int64_t',
    PerJobUserTimeLimit: 'int64_t',
    LimitFlags: 'uint32_t',
    MinimumWorkingSetSize: 'size_t',
    MaximumWorkingSetSize: 'size_t',
    ActiveProcessLimit: 'uint32_t',
    Affinity: 'uintptr_t',
    PriorityClass: 'uint32_t',
    SchedulingClass: 'uint32_t',
  })
  const IO_COUNTERS = koffi.struct('RS_IO_COUNTERS', {
    ReadOperationCount: 'uint64_t', WriteOperationCount: 'uint64_t', OtherOperationCount: 'uint64_t',
    ReadTransferCount: 'uint64_t', WriteTransferCount: 'uint64_t', OtherTransferCount: 'uint64_t',
  })
  const EXTENDED_LIMIT_INFORMATION = koffi.struct('RS_JOBOBJECT_EXTENDED_LIMIT_INFORMATION', {
    BasicLimitInformation: BASIC_LIMIT_INFORMATION,
    IoInfo: IO_COUNTERS,
    ProcessMemoryLimit: 'size_t',
    JobMemoryLimit: 'size_t',
    PeakProcessMemoryUsed: 'size_t',
    PeakJobMemoryUsed: 'size_t',
  })
  const inputSize = koffi.sizeof(INPUT)
  // SendInput rejects a size that differs from the platform's INPUT; a mismatch here means the layout is not the Windows x64 one.
  if (inputSize !== INPUT_SIZE_X64) throw new Error(`Unexpected INPUT layout: ${inputSize} bytes, expected ${INPUT_SIZE_X64} on x64`)

  bindings = {
    inputSize,
    limitInfoSize: koffi.sizeof(EXTENDED_LIMIT_INFORMATION),
    api: {
      GetForegroundWindow: user32.func('__stdcall', 'GetForegroundWindow', HANDLE, []),
      GetAsyncKeyState: user32.func('__stdcall', 'GetAsyncKeyState', 'int16_t', ['int']),
      SendInput: user32.func('__stdcall', 'SendInput', 'uint32_t', ['uint32_t', koffi.pointer(INPUT), 'int32_t']),
      OpenClipboard: user32.func('__stdcall', 'OpenClipboard', 'bool', [HANDLE]),
      CloseClipboard: user32.func('__stdcall', 'CloseClipboard', 'bool', []),
      EmptyClipboard: user32.func('__stdcall', 'EmptyClipboard', 'bool', []),
      EnumClipboardFormats: user32.func('__stdcall', 'EnumClipboardFormats', 'uint32_t', ['uint32_t']),
      GetClipboardData: user32.func('__stdcall', 'GetClipboardData', HANDLE, ['uint32_t']),
      SetClipboardData: user32.func('__stdcall', 'SetClipboardData', HANDLE, ['uint32_t', HANDLE]),
      GetClipboardSequenceNumber: user32.func('__stdcall', 'GetClipboardSequenceNumber', 'uint32_t', []),
      GlobalAlloc: kernel32.func('__stdcall', 'GlobalAlloc', HANDLE, ['uint32_t', 'size_t']),
      GlobalFree: kernel32.func('__stdcall', 'GlobalFree', HANDLE, [HANDLE]),
      GlobalLock: kernel32.func('__stdcall', 'GlobalLock', BYTE_POINTER, [HANDLE]),
      GlobalUnlock: kernel32.func('__stdcall', 'GlobalUnlock', 'bool', [HANDLE]),
      GlobalSize: kernel32.func('__stdcall', 'GlobalSize', 'size_t', [HANDLE]),
      CreateJobObjectW: kernel32.func('__stdcall', 'CreateJobObjectW', HANDLE, ['void *', 'const char16_t *']),
      SetInformationJobObject: kernel32.func('__stdcall', 'SetInformationJobObject', 'bool', [
        HANDLE, 'int32_t', koffi.pointer(EXTENDED_LIMIT_INFORMATION), 'uint32_t',
      ]),
      AssignProcessToJobObject: kernel32.func('__stdcall', 'AssignProcessToJobObject', 'bool', [HANDLE, HANDLE]),
      OpenProcess: kernel32.func('__stdcall', 'OpenProcess', HANDLE, ['uint32_t', 'bool', 'uint32_t']),
      CloseHandle: kernel32.func('__stdcall', 'CloseHandle', 'bool', [HANDLE]),
      IsProcessorFeaturePresent: kernel32.func('__stdcall', 'IsProcessorFeaturePresent', 'bool', ['uint32_t']),
    },
  }
  return bindings
}

function keyboardEvent(vk: number, scan: number, flags: number): KeyboardInput {
  return { type: INPUT_KEYBOARD, u: { ki: { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

/**
 * Build the production Win32 access.
 * @returns the koffi-backed implementation; user32 and kernel32 load on first use.
 * @throws Error unless running on Windows x64.
 */
export function createWin32(): Win32 {
  if (process.platform !== 'win32') {
    throw new Error('createWin32() requires Windows; use createNullWin32() on other platforms')
  }
  const { api: win, inputSize, limitInfoSize } = loadBindings()
  /** Never closed: KILL_ON_JOB_CLOSE takes effect exactly when this handle disappears with the app. */
  let job: BigHandle | null | undefined

  const send = (events: readonly KeyboardInput[]): void => {
    const sent = win.SendInput(events.length, events, inputSize)
    if (sent !== events.length) {
      throw new Error(`SendInput inserted ${sent} of ${events.length} events; the foreground window may block synthetic input`)
    }
  }

  const openClipboard = (): boolean => {
    for (let attempt = 0; attempt < CLIPBOARD_OPEN_ATTEMPTS; attempt++) {
      if (win.OpenClipboard(null)) return true
      sleepSync(CLIPBOARD_OPEN_DELAY_MS)
    }
    return false
  }

  const copyFormat = (format: number): Uint8Array | undefined => {
    if (NON_GLOBAL_FORMATS.has(format)) return undefined
    const memory = win.GetClipboardData(format)
    if (memory === null) return undefined
    // Only global memory carries a size; anything else is a handle the clipboard cannot hand back as bytes.
    const size = win.GlobalSize(memory)
    if (size === 0) return undefined
    const pointer = win.GlobalLock(memory)
    if (pointer === null) return undefined
    try {
      return koffi.decode(pointer, 'uint8_t', size) as Uint8Array
    } catch {
      return undefined
    } finally {
      win.GlobalUnlock(memory)
    }
  }

  const createJob = (): BigHandle | null => {
    const created = win.CreateJobObjectW(null, null)
    if (created === null) return null
    const limits: ExtendedLimitInformation = { BasicLimitInformation: { LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE } }
    if (!win.SetInformationJobObject(created, JobObjectExtendedLimitInformation, limits, limitInfoSize)) {
      win.CloseHandle(created)
      return null
    }
    return created
  }

  return {
    getForegroundWindow: () => {
      const window = win.GetForegroundWindow()
      return window === null ? undefined : window
    },
    isForeground: (handle) => win.GetForegroundWindow() === handle,
    getAsyncKeyState: (vk) => (win.GetAsyncKeyState(vk) & 0x8000) !== 0,
    sendPaste: (shortcut) => {
      // Modifier, key down, key up, modifier up: one call keeps the chord from interleaving with real typing.
      if (shortcut === 'shiftInsert') {
        send([
          keyboardEvent(VK_SHIFT, 0, 0), keyboardEvent(VK_INSERT, 0, 0),
          keyboardEvent(VK_INSERT, 0, KEYEVENTF_KEYUP), keyboardEvent(VK_SHIFT, 0, KEYEVENTF_KEYUP),
        ])
      } else {
        send([
          keyboardEvent(VK_CONTROL, 0, 0), keyboardEvent(VK_V, 0, 0),
          keyboardEvent(VK_V, 0, KEYEVENTF_KEYUP), keyboardEvent(VK_CONTROL, 0, KEYEVENTF_KEYUP),
        ])
      }
    },
    sendUnicodeText: (text) => {
      // Surrogate pairs need no special case: each half is one code unit and one pair of events.
      const events: KeyboardInput[] = []
      for (let index = 0; index < text.length; index++) {
        const unit = text.charCodeAt(index)
        events.push(keyboardEvent(0, unit, KEYEVENTF_UNICODE), keyboardEvent(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))
      }
      for (let at = 0; at < events.length; at += SEND_BATCH_EVENTS) send(events.slice(at, at + SEND_BATCH_EVENTS))
    },
    clipboardSequenceNumber: () => win.GetClipboardSequenceNumber(),
    snapshotClipboard: () => {
      if (!openClipboard()) return undefined
      try {
        const formats: ClipboardFormat[] = []
        for (let format = win.EnumClipboardFormats(0); format !== 0; format = win.EnumClipboardFormats(format)) {
          const data = copyFormat(format)
          if (data !== undefined) formats.push({ format, data })
        }
        return { formats }
      } finally {
        win.CloseClipboard()
      }
    },
    restoreClipboard: (snapshot) => {
      if (!openClipboard()) return false
      try {
        if (!win.EmptyClipboard()) return false
        let expected = 0
        let restored = 0
        for (const { format, data } of snapshot.formats) {
          if (data.length === 0) continue
          expected += 1
          const memory = win.GlobalAlloc(GMEM_MOVEABLE, data.length)
          if (memory === null) continue
          const pointer = win.GlobalLock(memory)
          if (pointer === null) {
            win.GlobalFree(memory)
            continue
          }
          let copied = false
          try {
            koffi.encode(pointer, 'uint8_t', data, data.length)
            copied = true
          } catch {
            copied = false
          } finally {
            win.GlobalUnlock(memory)
          }
          // Once set, the system owns the memory; only a failure leaves the free to this process.
          if (copied && win.SetClipboardData(format, memory) !== null) restored += 1
          else win.GlobalFree(memory)
        }
        return restored === expected
      } finally {
        win.CloseClipboard()
      }
    },
    assignKillOnCloseJob: (pid) => {
      try {
        job ??= createJob()
        if (job === null) return false
        const process = win.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
        if (process === null) return false
        try {
          return win.AssignProcessToJobObject(job, process)
        } finally {
          win.CloseHandle(process)
        }
      } catch {
        return false
      }
    },
    hasAvx2: () => {
      try {
        return win.IsProcessorFeaturePresent(PF_AVX2_INSTRUCTIONS_AVAILABLE)
      } catch {
        return false
      }
    },
  }
}

/**
 * No-op implementation for tests and for developing the UI on other platforms.
 * It reports no window, no clipboard history, and an AVX2-capable CPU, so nothing is blocked by a missing Win32.
 */
export function createNullWin32(): Win32 {
  return {
    getForegroundWindow: () => undefined,
    isForeground: () => false,
    getAsyncKeyState: () => false,
    sendPaste: () => undefined,
    sendUnicodeText: () => undefined,
    clipboardSequenceNumber: () => 0,
    snapshotClipboard: () => undefined,
    restoreClipboard: () => false,
    assignKillOnCloseJob: () => false,
    hasAvx2: () => true,
  }
}
