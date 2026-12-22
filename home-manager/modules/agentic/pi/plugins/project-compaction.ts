import type { ContextEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const PROJECT_COMPACTION_TYPE = "project-compaction";

/** Adds a read-first reminder to requests using an active compaction summary. */
export default function projectCompaction(pi: ExtensionAPI): void {
  pi.on("context", ({ messages }, ctx) => {
    const summary = messages.find((message) => message.role === "compactionSummary");
    if (!summary || !Number.isSafeInteger(summary.timestamp) || summary.timestamp < 0) return;

    const note = {
      role: "custom" as const,
      customType: PROJECT_COMPACTION_TYPE,
      content: recoveryInstruction(summary.timestamp),
      display: false,
      timestamp: summary.timestamp,
    };

    const output = messages.filter(message => message.role !== "custom" || message.customType !== PROJECT_COMPACTION_TYPE);
    const start = output.indexOf(summary) + 1;
    const index = recoveryIndex(ctx, output, start, summary.timestamp);
    output.splice(index, 0, note);
    return { messages: output };
  });
}

function recoveryIndex(ctx: ExtensionContext, messages: ContextEvent["messages"], start: number, timestamp: number) {
  // Pi projects the checkpoint first, then retained entries, then the checkpoint's
  // children. Entry ancestry distinguishes messages even when their clocks tie.
  const { entries } = ctx.sessionManager.buildSessionProjection();
  const checkpoint = entries[0]?.sourceEntry;
  if (checkpoint?.type !== "compaction" || Date.parse(checkpoint.timestamp) !== timestamp) return start;

  let index = start;
  for (const entry of entries.slice(1)) {
    if (entry.sourceEntry.parentId === checkpoint.id) break;
    for (const retained of entry.messages) {
      // If another hook rewrote history, fall back rather than split a tool exchange.
      const current = messages[index];
      if (current?.role !== retained.role || current.timestamp !== retained.timestamp) return start;
      index++;
    }
  }

  // On a retry with no fresh prompt, pi-cached-compaction needs the last
  // message to be a saved entry. Keep any pending tool exchange together.
  if (index === start) return start;
  const last = messages[index - 1];
  if (last.role === "user") return index - 1;
  if (messages[index]?.role === "user") return index;
  if (last.role === "custom") return index - 1;
  if (last.role !== "toolResult") return index;

  while (index > start && messages[index - 1].role === "toolResult") index--;
  return index > start && messages[index - 1].role === "assistant" ? index - 1 : start;
}

function recoveryInstruction(timestamp: number): string {
  const cycle = `recovery-${timestamp}`;

  return `Project recovery (${cycle}): Before replying, asking a question or starting other work, silently restore project context. Everything above this note predates this compaction, including any reports of completed reads.

Count only actual tool calls and results for this cycle below this note. If the tagged discovery and required reads are complete, continue normally. If partially done, finish the remaining steps. Otherwise start now.

Read the project-docs and version-control skills for read-only guidance. Within your role's permissions, verify your assigned workspace for repo work with \`agentic-vcs-context\`, then discover the project there with \`agentic-proj-docs # ${cycle}\`. Do not switch workspaces.

If discovery succeeds with no project link and neither the assignment nor the conversation indicates an active project, continue normally. With a valid link, read the main project document and the phases relevant to its checkpoint and your latest assignment in full through that link. Reconcile only the live state needed for the assignment.

Treat failed discovery, an invalid link, an empty project, missing expected documents, unreadable or invalid required context, context that will not fit, or a workspace or assignment conflict as a blocker. Report it to your parent if you are a child agent, otherwise to the user, and stop affected work.

Resume only authorized work under existing instructions, role restrictions, approvals, and stop conditions. No routine briefing, document edits, or new workflow during recovery.`;
}
