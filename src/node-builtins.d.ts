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
  export function readFile(path: string, encoding: 'utf8' | 'utf-8'): Promise<string>
}

declare module 'node:os' {
  export function homedir(): string
  const osModule: {
    homedir(): string
  }
  export default osModule
}

declare module 'node:path' {
  interface PlatformPath {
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
