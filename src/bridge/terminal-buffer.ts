// Pure terminal-output recording helpers. No `vscode` import, so vitest can load this file.
/* oxlint-disable no-control-regex -- matching terminal escape sequences is the point */

export const MAX_LINES_PER_COMMAND = 200;
export const MAX_COMMANDS_PER_TERMINAL = 20;
export const MAX_TERMINALS = 10;
const MAX_LINE_LENGTH = 2000;
const MAX_PENDING_RAW = 64 * 1024;

// CSI: ESC [ params intermediates final; OSC: ESC ] ... (BEL | ESC \); DCS/SOS/PM/APC: ESC P|X|^|_ ... ESC \;
// other two-character escapes (ESC =, ESC >, ESC (B, ...). Also the 8-bit CSI (0x9b).
const ANSI_RE =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][\s\S]*?(?:\u0007|\u001b\\)|\u001b[PX^_][\s\S]*?\u001b\\|\u001b[()*+][0-9A-Za-z]|\u001b[0-~]|\u009b[0-?]*[ -/]*[@-~]/g;

// Switching to the alternate screen buffer means a full-screen program (vim, less, htop, pi).
export const ALT_SCREEN_RE = /\u001b\[\?(?:1049|1047|47)h/;

/** Remove ANSI escape sequences and other control characters except newline and tab. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

// Private-use placeholders for in-line cursor movement, so stripAnsi leaves them alone.
const BACKSPACE = "\uE001";
const ERASE_TO_END = "\uE002";

/**
 * Turn the cursor movements that spinners and progress bars use into placeholders before the
 * remaining escape sequences are stripped: `ESC[G`/`ESC[1G` (column 1) becomes `\r`, `ESC[nD`
 * becomes n backspaces, `ESC[K`/`ESC[0K` becomes erase-to-end, and `\b` becomes a backspace.
 */
export function normalizeCursorMoves(text: string): string {
  return text
    .replace(/\u001b\[1?G/g, "\r")
    .replace(/\u001b\[(\d*)D/g, (_, n: string) => BACKSPACE.repeat(Math.min(Number(n || 1), 1000)))
    .replace(/\u001b\[0?K/g, ERASE_TO_END)
    .replace(/\u0008/g, BACKSPACE);
}

/**
 * Render one line the way a terminal shows it: `\r` returns to column 1, backspace moves left,
 * erase-to-end clears the rest, and other characters overwrite. Progress bars and spinners end up
 * as their final state.
 */
export function applyCarriageReturns(line: string): string {
  if (!/[\r\uE001\uE002]/.test(line)) return line;
  const cells: string[] = [];
  let column = 0;
  for (const char of line) {
    if (char === "\r") column = 0;
    else if (char === BACKSPACE) column = Math.max(0, column - 1);
    else if (char === ERASE_TO_END) cells.length = column;
    else {
      while (cells.length < column) cells.push(" ");
      cells[column++] = char;
    }
  }
  return cells.join("");
}

/** Keeps the last N cleaned lines of one command's output. */
export class CommandOutput {
  readonly maxLines: number;
  private lines: string[] = [];
  private pendingRaw = "";
  private tail = "";
  /** Total complete lines seen, including dropped ones. */
  totalLines = 0;
  fullscreen = false;

  constructor(maxLines = MAX_LINES_PER_COMMAND) {
    this.maxLines = maxLines;
  }

  append(chunk: string): void {
    if (this.fullscreen) return;
    // Check across chunk boundaries for the alternate-screen switch.
    if (ALT_SCREEN_RE.test(this.tail + chunk)) {
      this.fullscreen = true;
      this.lines = [];
      this.pendingRaw = "";
      return;
    }
    this.tail = chunk.slice(-16);
    this.pendingRaw += chunk;
    const lastNewline = this.pendingRaw.lastIndexOf("\n");
    if (lastNewline === -1) {
      if (this.pendingRaw.length > MAX_PENDING_RAW) this.flushPending();
      return;
    }
    const complete = this.pendingRaw.slice(0, lastNewline);
    this.pendingRaw = this.pendingRaw.slice(lastNewline + 1);
    this.pushRaw(complete);
  }

  /** Process any trailing output without a newline. */
  finish(): void {
    if (this.fullscreen) return;
    this.flushPending();
  }

  getLines(): readonly string[] {
    return this.lines;
  }

  private flushPending() {
    if (!this.pendingRaw) return;
    const raw = this.pendingRaw;
    this.pendingRaw = "";
    this.pushRaw(raw);
  }

  private pushRaw(raw: string) {
    for (let line of stripAnsi(normalizeCursorMoves(raw.replace(/\r\n/g, "\n"))).split("\n")) {
      line = applyCarriageReturns(line).trimEnd();
      if (line.length > MAX_LINE_LENGTH) line = `${line.slice(0, MAX_LINE_LENGTH)}…`;
      this.lines.push(line);
      this.totalLines++;
    }
    if (this.lines.length > this.maxLines * 2) this.lines = this.lines.slice(-this.maxLines);
    else if (this.lines.length > this.maxLines)
      this.lines.splice(0, this.lines.length - this.maxLines);
  }
}

export interface CommandRecord {
  id: string;
  terminalKey: string;
  terminalName: string;
  commandLine: string;
  cwd?: string;
  startedAt: number;
  endedAt?: number;
  exitCode?: number;
  output: CommandOutput;
}

/** The first word of a command line, skipping `VAR=value` prefixes and any directory part. */
export function commandName(commandLine: string): string {
  const words = commandLine.trim().split(/\s+/);
  const word = words.find((entry) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(entry)) ?? "";
  return word.split(/[\\/]/).pop() ?? word;
}

/** Ring buffers of recent commands: MAX_COMMANDS_PER_TERMINAL per terminal, MAX_TERMINALS terminals. */
export class TerminalHistory {
  private readonly terminals = new Map<string, CommandRecord[]>();
  private nextId = 1;
  private readonly maxCommands: number;
  private readonly maxTerminals: number;
  private readonly maxLines: number;

  constructor(options: { maxCommands?: number; maxTerminals?: number; maxLines?: number } = {}) {
    this.maxCommands = options.maxCommands ?? MAX_COMMANDS_PER_TERMINAL;
    this.maxTerminals = options.maxTerminals ?? MAX_TERMINALS;
    this.maxLines = options.maxLines ?? MAX_LINES_PER_COMMAND;
  }

  start(options: {
    terminalKey: string;
    terminalName: string;
    commandLine: string;
    cwd?: string;
    now?: number;
  }): CommandRecord {
    const record: CommandRecord = {
      id: `c${this.nextId++}`,
      terminalKey: options.terminalKey,
      terminalName: options.terminalName,
      commandLine: options.commandLine,
      cwd: options.cwd,
      startedAt: options.now ?? Date.now(),
      output: new CommandOutput(this.maxLines),
    };
    let list = this.terminals.get(options.terminalKey);
    if (!list) {
      list = [];
      this.terminals.set(options.terminalKey, list);
      // Drop the terminal whose last command is oldest.
      while (this.terminals.size > this.maxTerminals) {
        let oldestKey: string | undefined;
        let oldestTime = Infinity;
        for (const [key, records] of this.terminals) {
          const time = records.at(-1)?.startedAt ?? 0;
          if (key !== options.terminalKey && time < oldestTime) {
            oldestTime = time;
            oldestKey = key;
          }
        }
        if (!oldestKey) break;
        this.terminals.delete(oldestKey);
      }
    }
    list.push(record);
    if (list.length > this.maxCommands) list.splice(0, list.length - this.maxCommands);
    return record;
  }

  end(record: CommandRecord, exitCode: number | undefined, now = Date.now()): void {
    record.endedAt = now;
    record.exitCode = exitCode;
    record.output.finish();
  }

  /** All recorded commands across terminals, oldest first. */
  all(): CommandRecord[] {
    return [...this.terminals.values()].flat().sort((a, b) => a.startedAt - b.startedAt);
  }

  recent(limit: number): CommandRecord[] {
    return this.all().slice(-limit);
  }

  get(id: string): CommandRecord | undefined {
    return this.all().find((record) => record.id === id);
  }

  /**
   * The most recent failed command that is still the latest command in its terminal (a later
   * command in the same terminal means the user moved on, e.g. re-ran it successfully).
   */
  latestFailed(): CommandRecord | undefined {
    let best: CommandRecord | undefined;
    for (const records of this.terminals.values()) {
      const last = records.at(-1);
      if (!last || last.endedAt === undefined) continue;
      if (last.exitCode === undefined || last.exitCode === 0) continue;
      if (!best || last.startedAt > best.startedAt) best = last;
    }
    return best;
  }

  terminalCount(): number {
    return this.terminals.size;
  }

  commandCount(terminalKey: string): number {
    return this.terminals.get(terminalKey)?.length ?? 0;
  }
}

function age(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

export function commandStatus(record: CommandRecord): string {
  const status =
    record.endedAt === undefined
      ? "running"
      : record.exitCode === undefined
        ? "exit ?"
        : `exit ${record.exitCode}`;
  return record.output.fullscreen ? `${status}, fullscreen` : status;
}

export function formatCommandLine(
  record: CommandRecord,
  now = Date.now(),
  maxLength = 160,
): string {
  const command =
    record.commandLine.length > maxLength
      ? `${record.commandLine.slice(0, maxLength - 1)}…`
      : record.commandLine;
  return `[${record.id}] ${commandStatus(record)} · ${age(now - record.startedAt)} · ${record.terminalName}: ${command}`;
}

export function formatCommandList(records: readonly CommandRecord[], now = Date.now()): string {
  if (records.length === 0) return "No terminal commands recorded.";
  return [
    "Recent terminal commands (oldest first):",
    ...records.map((record) => `  ${formatCommandLine(record, now)}`),
  ].join("\n");
}

export function formatCommandOutput(
  record: CommandRecord,
  maxLines: number,
  now = Date.now(),
): string {
  const header = `Output of [${record.id}] ${record.terminalName}${record.cwd ? ` (cwd ${record.cwd})` : ""}: ${record.commandLine}`;
  const status = `Status: ${commandStatus(record)}, started ${age(now - record.startedAt)}`;
  if (record.output.fullscreen) return `${header}\n${status}\nfullscreen: output not recorded`;
  const lines = record.output.getLines();
  // Drop trailing blank lines (prompts, final newline).
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") end--;
  const shown = lines.slice(Math.max(0, end - maxLines), end);
  if (shown.length === 0) return `${header}\n${status}\n(no output)`;
  const total = record.output.totalLines - (lines.length - end);
  const cut = total > shown.length ? ` (last ${shown.length} of ${total} lines)` : "";
  let fence = "```";
  while (shown.some((line) => line.includes(fence))) fence += "`";
  return `${header}\n${status}${cut}\n${fence}\n${shown.join("\n")}\n${fence}`;
}
