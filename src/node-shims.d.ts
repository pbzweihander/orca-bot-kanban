// Minimal Node built-in ambient declarations so `tsc -p .` succeeds without `node_modules/@types/node`.

declare const process: {
  readonly env: Record<string, string | undefined>
  readonly platform: string
  readonly execPath: string
}

declare module 'node:child_process' {
  export interface ExecFileOptions {
    timeout?: number
    maxBuffer?: number
    windowsHide?: boolean
    env?: Record<string, string | undefined>
  }

  export interface ExecFileException extends Error {
    code?: string | number | null
    killed?: boolean
    signal?: string | null
  }

  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function mkdirSync(path: string, options: { recursive: true }): string | undefined
  export function mkdtempSync(prefix: string): string
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function realpathSync(path: string): string
  export function rmSync(path: string, options: { recursive: true; force: boolean }): void
  export function writeFileSync(path: string, data: string): void
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:path' {
  export const sep: string
  export function dirname(path: string): string
  export function join(...paths: string[]): string
  export function relative(from: string, to: string): string
}

declare module 'node:url' {
  export function fileURLToPath(url: URL): string
}
