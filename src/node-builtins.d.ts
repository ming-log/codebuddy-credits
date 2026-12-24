declare namespace NodeJS {
  type Platform =
    | 'aix'
    | 'android'
    | 'darwin'
    | 'freebsd'
    | 'haiku'
    | 'linux'
    | 'openbsd'
    | 'sunos'
    | 'win32'
    | 'cygwin'
    | 'netbsd'

  interface Process {
    readonly platform: Platform
    readonly env: Record<string, string | undefined>
  }
}

declare var process: NodeJS.Process

declare module 'node:fs/promises' {
  export function access(path: string): Promise<void>
  export function mkdtemp(prefix: string): Promise<string>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
  export function readFile(path: string, encoding: 'utf8' | 'utf-8'): Promise<string>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export function writeFile(path: string, data: string, options?: { flag?: 'w' | 'wx' | 'a'; mode?: number }): Promise<void>
  export function rename(oldPath: string, newPath: string): Promise<void>
  export function unlink(path: string): Promise<void>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<{ name: string; isDirectory(): boolean }[]>
}

declare module 'node:crypto' {
  export function randomUUID(): string
}

declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { cwd: string; windowsHide: boolean; timeout: number; signal?: AbortSignal; maxBuffer?: number; env?: Record<string, string | undefined> },
    callback: (
      error: (Error & { code?: string | number; killed?: boolean; signal?: string | null }) | null,
      stdout: string,
      stderr: string
    ) => void
  ): unknown
}

declare module 'node:https' {
  export interface IncomingMessage {
    statusCode?: number
    setEncoding(encoding: 'utf8'): void
    on(event: 'data', listener: (chunk: string) => void): IncomingMessage
    on(event: 'end', listener: () => void): IncomingMessage
    on(event: 'error', listener: (error: Error) => void): IncomingMessage
  }
  export interface ClientRequest {
    on(event: 'error', listener: (error: Error) => void): ClientRequest
    on(event: 'timeout', listener: () => void): ClientRequest
    end(body?: string): void
    destroy(error?: Error): void
  }
  export function request(
    url: string,
    options: { method: string; headers: Record<string, string>; timeout?: number },
    callback: (response: IncomingMessage) => void
  ): ClientRequest
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
  const osModule: {
    homedir(): string
    tmpdir(): string
  }
  export default osModule
}

declare module 'node:path' {
  interface PlatformPath {
    dirname(p: string): string
    join(...paths: string[]): string
    normalize(p: string): string
  }
  export const posix: PlatformPath
  export const win32: PlatformPath
  const pathModule: PlatformPath & {
    posix: PlatformPath
    win32: PlatformPath
  }
  export default pathModule
}
