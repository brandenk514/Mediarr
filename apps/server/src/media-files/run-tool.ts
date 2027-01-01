import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';

/**
 * The one way to run ffmpeg's programs on media files (issue #605). The files
 * are untrusted, so a program gets its arguments as a list and never through a
 * shell, no environment but PATH, which would hold the server's secrets, a time
 * limit, and a limit on what it may answer. `startTool` is for one that runs for
 * as long as somebody watches.
 */

/** How long a killed program may take to end. */
const KILL_GRACE_MS = 5_000;

export interface ToolRequest {
  /** Found through PATH. */
  command: string;
  args: readonly string[];
  /** An open file; the program finds it as file descriptor 3. */
  inputFd: number;
  timeoutMs: number;
  maxOutputBytes: number;
  /** Leaves the CPU to everything else. */
  background: boolean;
  /** Kills the program; the call then throws the signal's reason. */
  signal?: AbortSignal;
  /**
   * Gets each line that the program writes to its standard error, which is
   * ignored otherwise. On true, it is asked to finish with what it has.
   */
  isEnough?: (line: string) => boolean;
}

export interface ToolResult {
  /**
   * `stuck`: over time, and still there after it was killed. It waits for a
   * disk that does not answer; nothing but the disk can end it.
   */
  end: 'exited' | 'crashed' | 'timed_out' | 'too_much_output' | 'stuck';
  stdout: string;
}

/** The program is not installed. */
export class ToolMissingError extends Error {
  readonly code = 'tool_missing';
  constructor(command: string) {
    super(`${command} is not installed`);
    this.name = 'ToolMissingError';
  }
}

export async function runTool(request: ToolRequest): Promise<ToolResult> {
  const { end, output } = await runToolForBytes(request);
  return { end, stdout: output.toString('utf8') };
}

/** For a program that answers with a picture. */
export function runToolForBytes({
  command,
  args,
  inputFd,
  timeoutMs,
  maxOutputBytes,
  background,
  signal,
  isEnough,
}: ToolRequest): Promise<Pick<ToolResult, 'end'> & { output: Buffer }> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: '/',
      env: { PATH: process.env.PATH },
      // Its messages can hold parts of the file, so they are not kept.
      stdio: ['ignore', 'pipe', isEnough === undefined ? 'ignore' : 'pipe', inputFd],
    });
    const { stdout, stderr } = child;
    // Without a free file descriptor, Node makes no pipes and only reports the
    // error; nobody listening for it would end the server.
    if (!stdout) {
      child.on('error', reject);
      return;
    }
    if (background && child.pid !== undefined) {
      try {
        setPriority(child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // It has ended already, or the system does not allow it.
      }
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let killedFor: 'timed_out' | 'too_much_output' | 'aborted' | null = null;
    let grace: NodeJS.Timeout | undefined;

    function kill(why: NonNullable<typeof killedFor>): void {
      if (killedFor !== null) return;
      killedFor = why;
      child.kill('SIGKILL');
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        settle('stuck');
      }, KILL_GRACE_MS);
    }
    const timer = setTimeout(() => kill('timed_out'), timeoutMs);
    const onAbort = () => kill('aborted');
    signal?.addEventListener('abort', onAbort, { once: true });

    function cleanUp(): void {
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', onAbort);
    }
    function settle(end: ToolResult['end']): void {
      cleanUp();
      if (killedFor === 'aborted') reject(signal!.reason as Error);
      else resolve({ end, output: Buffer.concat(chunks) });
    }

    stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxOutputBytes) kill('too_much_output');
      else chunks.push(chunk);
    });
    if (stderr && isEnough !== undefined) {
      let rest = '';
      let isFinishing = false;
      stderr.setEncoding('utf8').on('data', (chunk: string) => {
        if (isFinishing) return;
        const lines = (rest + chunk).split('\n');
        rest = lines.pop()!.slice(-1000);
        isFinishing = lines.some(isEnough);
        if (isFinishing) child.kill('SIGTERM');
      });
    }
    child.on('error', (error: NodeJS.ErrnoException) => {
      // Killing it can fail as well, and then `close` or the grace period follows.
      if (child.pid !== undefined) return;
      cleanUp();
      reject(error.code === 'ENOENT' ? new ToolMissingError(command) : error);
    });
    child.on('close', (_code, exitSignal) => {
      if (killedFor === 'timed_out' || killedFor === 'too_much_output') settle(killedFor);
      else settle(exitSignal === null ? 'exited' : 'crashed');
    });
  });
}

export interface LongToolRequest {
  command: string;
  args: readonly string[];
  /** An open file; the program finds it as file descriptor 3. */
  inputFd: number;
  /** Where it writes what it makes, under names relative to it. */
  cwd: string;
  /**
   * Gets each line that the program writes to its standard error, which is
   * ignored otherwise. They can hold parts of the file, so do not keep them.
   */
  onMessage?: (line: string) => void;
}

/** A program that runs for as long as someone needs it (issue #609). */
export interface LongTool {
  pause(): void;
  resume(): void;
  /** Also ends one that is paused. */
  kill(): void;
  /** Whether it says that all went well. */
  ended: Promise<boolean>;
}

/**
 * Starts a program that writes files. The caller has to end it: there is no time
 * limit. Throws ToolMissingError when it is not installed.
 */
export async function startTool({
  command,
  args,
  inputFd,
  cwd,
  onMessage,
}: LongToolRequest): Promise<LongTool> {
  const child = spawn(command, args, {
    cwd,
    env: { PATH: process.env.PATH },
    stdio: ['ignore', 'ignore', onMessage === undefined ? 'ignore' : 'pipe', inputFd],
  });
  let rest = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!.slice(-1000);
    for (const line of lines) onMessage?.(line);
  });
  if (child.pid !== undefined) {
    try {
      // The server has to go on answering while it uses every core.
      setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // It has ended already, or the system does not allow it.
    }
  }
  // Once its last message was read, too.
  const ended = new Promise<boolean>((resolve) => child.on('close', (code) => resolve(code === 0)));
  await new Promise<void>((resolve, reject) => {
    child.on('spawn', resolve);
    // Stays, because a program that runs reports it here when killing it fails.
    child.on('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'ENOENT' ? new ToolMissingError(command) : error);
    });
  });
  return {
    pause: () => void child.kill('SIGSTOP'),
    resume: () => void child.kill('SIGCONT'),
    kill: () => void child.kill('SIGKILL'),
    ended,
  };
}
