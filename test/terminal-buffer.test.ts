import { describe, expect, it } from "vitest";
import {
  applyCarriageReturns,
  CommandOutput,
  commandName,
  formatCommandLine,
  formatCommandOutput,
  stripAnsi,
  TerminalHistory,
} from "../src/bridge/terminal-buffer.ts";

const ESC = "\u001b";

describe("stripAnsi", () => {
  it("removes colors, cursor movement and OSC shell-integration sequences", () => {
    expect(stripAnsi(`${ESC}[31mred${ESC}[0m plain`)).toBe("red plain");
    expect(stripAnsi(`${ESC}[2K${ESC}[1Gline`)).toBe("line");
    expect(stripAnsi(`${ESC}]633;C\u0007out${ESC}]633;D;1${ESC}\\`)).toBe("out");
    expect(stripAnsi(`${ESC}]0;title\u0007x`)).toBe("x");
    expect(stripAnsi(`${ESC}(Bx${ESC}=`)).toBe("x");
  });

  it("keeps newlines and tabs, drops other control characters", () => {
    expect(stripAnsi("a\tb\nc\u0007\u0008d")).toBe("a\tb\ncd");
  });
});

describe("applyCarriageReturns", () => {
  it("keeps the final state of progress lines", () => {
    expect(applyCarriageReturns("10%\r50%\r100%")).toBe("100%");
    expect(applyCarriageReturns("downloading 12345\rdone")).toBe("doneloading 12345");
    expect(applyCarriageReturns("plain")).toBe("plain");
  });

  it("renders npm-style spinners (column-1 moves, erase, backspace) as their final state", () => {
    const output = new CommandOutput();
    const frames = ["⠙", "⠹", "⠸", "⠇"].map((f) => `${ESC}[1G${f}`).join("");
    output.append(`Updating x...\n${frames}${ESC}[1G${ESC}[0Kchanged 1 package\n`);
    output.append(`⠇${ESC}[1G${ESC}[0K79 packages\nab\bc\n10%${ESC}[3D50%\n`);
    output.finish();
    expect(output.getLines()).toEqual([
      "Updating x...",
      "changed 1 package",
      "79 packages",
      "ac",
      "50%",
    ]);
  });
});

describe("CommandOutput", () => {
  it("splits chunks into clean lines across chunk boundaries", () => {
    const output = new CommandOutput();
    output.append(`Traceback (most recent call last):\r\n  File "<string>", li`);
    output.append(`ne 1\r\n${ESC}[31mZeroDivisionError${ESC}[0m: division by zero`);
    output.finish();
    expect(output.getLines()).toEqual([
      "Traceback (most recent call last):",
      '  File "<string>", line 1',
      "ZeroDivisionError: division by zero",
    ]);
  });

  it("keeps only the last N lines but counts all", () => {
    const output = new CommandOutput(5);
    for (let i = 0; i < 1000; i++) output.append(`line ${i}\n`);
    output.finish();
    expect(output.getLines()).toEqual(["line 995", "line 996", "line 997", "line 998", "line 999"]);
    expect(output.totalLines).toBe(1000);
  });

  it("stops recording on an alternate-screen switch", () => {
    for (const seq of ["?1049h", "?1047h", "?47h"]) {
      const output = new CommandOutput();
      output.append("before\n");
      output.append(`${ESC}[${seq}full screen stuff\n`);
      output.append("more\n");
      output.finish();
      expect(output.fullscreen).toBe(true);
      expect(output.getLines()).toEqual([]);
    }
  });

  it("detects an alternate-screen switch split across chunks", () => {
    const output = new CommandOutput();
    output.append(`hello${ESC}[?10`);
    output.append("49h");
    expect(output.fullscreen).toBe(true);
  });
});

describe("commandName", () => {
  it("takes the first word, skipping env assignments and directories", () => {
    expect(commandName('uv run python -c "1/0"')).toBe("uv");
    expect(commandName("FOO=1 BAR=2 /usr/bin/vim x")).toBe("vim");
    expect(commandName("  ssh host")).toBe("ssh");
  });
});

describe("TerminalHistory", () => {
  it("keeps a bounded ring buffer per terminal", () => {
    const history = new TerminalHistory({ maxCommands: 3 });
    for (let i = 0; i < 10; i++) {
      const record = history.start({
        terminalKey: "t1",
        terminalName: "fish",
        commandLine: `cmd ${i}`,
        now: i,
      });
      history.end(record, 0, i);
    }
    expect(history.commandCount("t1")).toBe(3);
    expect(history.all().map((record) => record.commandLine)).toEqual(["cmd 7", "cmd 8", "cmd 9"]);
  });

  it("bounds the number of terminals, dropping the least recently used", () => {
    const history = new TerminalHistory({ maxTerminals: 2 });
    history.start({ terminalKey: "a", terminalName: "a", commandLine: "x", now: 1 });
    history.start({ terminalKey: "b", terminalName: "b", commandLine: "x", now: 2 });
    history.start({ terminalKey: "a", terminalName: "a", commandLine: "y", now: 3 });
    history.start({ terminalKey: "c", terminalName: "c", commandLine: "x", now: 4 });
    expect(history.terminalCount()).toBe(2);
    expect(history.commandCount("b")).toBe(0);
    expect(history.commandCount("a")).toBe(2);
  });

  it("latestFailed ignores failures followed by another command in the same terminal", () => {
    const history = new TerminalHistory();
    const failed = history.start({
      terminalKey: "t1",
      terminalName: "fish",
      commandLine: "bad",
      now: 1,
    });
    history.end(failed, 1, 2);
    expect(history.latestFailed()?.id).toBe(failed.id);

    const other = history.start({
      terminalKey: "t2",
      terminalName: "bash",
      commandLine: "ok",
      now: 3,
    });
    history.end(other, 0, 4);
    expect(history.latestFailed()?.id).toBe(failed.id);

    const rerun = history.start({
      terminalKey: "t1",
      terminalName: "fish",
      commandLine: "bad",
      now: 5,
    });
    history.end(rerun, 0, 6);
    expect(history.latestFailed()).toBeUndefined();
  });
});

describe("formatCommandOutput", () => {
  it("shows the tail and marks fullscreen commands", () => {
    const history = new TerminalHistory();
    const record = history.start({
      terminalKey: "t1",
      terminalName: "fish",
      commandLine: "pi",
      cwd: "/p",
      now: 0,
    });
    record.output.append(`${ESC}[?1049h`);
    history.end(record, 0, 1000);
    expect(formatCommandOutput(record, 100, 2000)).toContain("fullscreen: output not recorded");
    expect(formatCommandLine(record, 2000)).toBe("[c1] exit 0, fullscreen · 2s ago · fish: pi");

    const failing = history.start({
      terminalKey: "t1",
      terminalName: "fish",
      commandLine: "x",
      now: 0,
    });
    for (let i = 0; i < 10; i++) failing.output.append(`l${i}\n`);
    history.end(failing, 2, 1000);
    const text = formatCommandOutput(failing, 3, 2000);
    expect(text).toContain("Status: exit 2");
    expect(text).toContain("(last 3 of 10 lines)");
    failing.output.append("\n\n");
    expect(formatCommandOutput(failing, 3, 2000)).toContain("(last 3 of 10 lines)");
    expect(text).toContain("```\nl7\nl8\nl9\n```");
  });
});
