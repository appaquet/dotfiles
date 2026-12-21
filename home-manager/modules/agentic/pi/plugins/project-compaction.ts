import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROJECT_COMPACTION_TYPE = "project-compaction";

/** Adds a read-first reminder to requests using an active compaction summary. */
export default function projectCompaction(pi: ExtensionAPI): void {
  pi.on("context", ({ messages }) => {
    const summary = messages.find((message) => message.role === "compactionSummary");
    if (!summary || !Number.isSafeInteger(summary.timestamp) || summary.timestamp < 0) return;

    const note = {
      role: "custom" as const,
      customType: PROJECT_COMPACTION_TYPE,
      content: recoveryInstruction(summary.timestamp),
      display: false,
      timestamp: summary.timestamp,
    };

    // Keep the reminder outside the summary and leave the retained tail in place.
    return {
      messages: messages.flatMap((message): typeof messages => {
        if (message === summary) return [message, note];
        if (message.role === "custom" && message.customType === PROJECT_COMPACTION_TYPE) return [];
        return [message];
      }),
    };
  });
}

function recoveryInstruction(timestamp: number): string {
  const cycle = `recovery-${timestamp}`;

  return `Project recovery (${cycle}): Silently restore context before continuing your assignment. If this cycle is complete, do not repeat it; if underway, finish the remaining steps. Discovery alone is not completion, and older cycles' calls and reads do not count.

Read the project-docs and version-control skills for read-only guidance. Within your role's permissions, verify your assigned workspace for repo work with \`agentic-vcs-context\`, then discover the project there with \`agentic-proj-docs # ${cycle}\`. Do not switch workspaces.

If discovery succeeds with no project link and neither the assignment nor the conversation indicates an active project, continue normally. With a valid link, read the main project document and the phases relevant to its checkpoint and your latest assignment in full through that link. Reconcile only the live state needed for the assignment.

Treat failed discovery, an invalid link, an empty project, missing expected documents, unreadable or invalid required context, context that will not fit, or a workspace or assignment conflict as a blocker. Report it to your parent if you are a child agent, otherwise to the user, and stop affected work.

Resume only authorized work under existing instructions, role restrictions, approvals, and stop conditions. No routine briefing, document edits, or new workflow during recovery.`;
}
