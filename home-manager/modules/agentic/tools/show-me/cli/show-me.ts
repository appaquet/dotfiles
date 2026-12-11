#!/usr/bin/env bun
/**
 * `show-me` agent command: reads review comments and resolves them from the terminal.
 *
 * It uses the review store directly, so it works while no server is running.
 *
 *   show-me comments [--root <dir>] [--all] [--json]
 *   show-me resolve <id> --note <text> [--root <dir>]
 */

import { realpath } from "node:fs/promises";
import path from "node:path";

import { formatHandback } from "../shared/handback.ts";
import { judgeComments } from "../server/judge.ts";
import { StoreError, loadComments, resolveComment } from "../server/store.ts";

/** Where the command reads its inputs and writes its results; tests substitute these. */
export type CliEnv = {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

/** Run one command line and return the process exit code. */
export async function runCli(argv: string[], env: CliEnv): Promise<number> {
  try {
    const [command, ...rest] = argv;
    if (command === "comments") return await commentsCommand(rest, env);
    if (command === "resolve") return await resolveCommand(rest, env);
    if (command === undefined || command === "-h" || command === "--help" || command === "help") {
      env.stdout(USAGE);
      return command === undefined ? 2 : 0;
    }

    env.stderr(`Unknown command '${command}'.\n\n${USAGE}`);
    return 2;
  } catch (error) {
    if (error instanceof UsageError) {
      env.stderr(`${error.message}\n\n${USAGE}`);
      return 2;
    }

    const message = error instanceof StoreError || error instanceof Error ? error.message : String(error);
    env.stderr(`show-me: ${message}\n`);
    return 1;
  }
}

const USAGE = `Usage:
  show-me comments [--root <dir>] [--all] [--json]
  show-me resolve <id> --note <text> [--root <dir>]

Commands:
  comments   Print the open review comments, grouped by file. Each shows its id.
             --all adds resolved comments with their note; --json prints the records with their
             outdated verdict (true, false, or null when it cannot be judged).
  resolve    Mark the comment <id> resolved with a short note.

The review root is --root, else the target of ./proj, else ./proj-adhoc.
`;

class UsageError extends Error {}

type ParsedArgs = { flags: Set<string>; values: Map<string, string>; positional: string[] };

function parseArgs(argv: string[], booleans: string[], valued: string[]): ParsedArgs {
  const parsed: ParsedArgs = { flags: new Set(), values: new Map(), positional: [] };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (booleans.includes(arg)) {
      parsed.flags.add(arg);
    } else if (valued.includes(arg)) {
      const value = argv[++index];
      if (value === undefined) throw new UsageError(`Option '${arg}' needs a value.`);
      parsed.values.set(arg, value);
    } else if (arg.startsWith("-")) {
      throw new UsageError(`Unknown option '${arg}'.`);
    } else {
      parsed.positional.push(arg);
    }
  }

  return parsed;
}

async function commentsCommand(argv: string[], env: CliEnv): Promise<number> {
  const args = parseArgs(argv, ["--all", "--json"], ["--root"]);
  if (args.positional.length > 0) throw new UsageError(`Unexpected argument '${args.positional[0]}'.`);

  const root = await resolveRoot(args.values.get("--root"), env.cwd);
  const all = await loadComments(root);
  const open = args.flags.has("--all") ? all : all.filter((comment) => comment.status === "open");
  const shown = await judgeComments(root, open);

  if (args.flags.has("--json")) {
    env.stdout(`${JSON.stringify(shown, null, 2)}\n`);
    return 0;
  }

  if (shown.length === 0) {
    env.stdout(args.flags.has("--all") ? "No comments.\n" : "No open comments.\n");
    return 0;
  }

  const outdatedIds = new Set(shown.filter((comment) => comment.outdated === true).map((comment) => comment.id));
  env.stdout(formatHandback(shown, { showIds: true, outdatedIds }));
  return 0;
}

async function resolveCommand(argv: string[], env: CliEnv): Promise<number> {
  const args = parseArgs(argv, [], ["--root", "--note"]);
  if (args.positional.length !== 1) throw new UsageError("Give exactly one comment id to resolve.");

  const note = args.values.get("--note");
  if (note === undefined || note.trim() === "") throw new UsageError("Resolving needs a non-empty '--note <text>'.");

  const root = await resolveRoot(args.values.get("--root"), env.cwd);
  const resolved = await resolveComment(root, args.positional[0], note);
  env.stdout(`Resolved ${resolved.id}.\n`);
  return 0;
}

/** The review root: `--root`, else the canonical target of `./proj`, else `./proj-adhoc`. */
async function resolveRoot(explicit: string | undefined, cwd: string): Promise<string> {
  if (explicit !== undefined) {
    try {
      return await realpath(path.resolve(cwd, explicit));
    } catch {
      throw new Error(`The review root '${explicit}' does not exist.`);
    }
  }

  for (const name of ["proj", "proj-adhoc"]) {
    try {
      return await realpath(path.join(cwd, name));
    } catch {
      // Not present here; try the next candidate.
    }
  }

  throw new Error(`No review root found: there is no ./proj or ./proj-adhoc in ${cwd}. Pass --root <dir>.`);
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
  process.exit(code);
}
