{
  nixantic.sources.projects.commands."proj-save" =
    { scope }:
    {
      description = "Update project and phase docs with current state and progress";
      arguments = [ { label = "Context"; } ];
      effort = "medium";
      asSkill = {
        opencode = true;
        pi = true;
      };
      content = ''
        Goal: Save project state for perfect resumption. Detail level should allow anyone, including a junior intern, to pick up where we left off. You may not be the one resuming it, be thorough and clear.

        ## State

        ${scope.blocks."project-files".embed}

        ## Instructions

        1. Ensure ${scope.skills."project-docs".reference} loaded.

        2. Note the active project link (`proj` or `proj-adhoc`) from state above. Identify the current phase from the checkpoint, tasks in progress and files changed

        3. Update current phase doc(s)
           * Requirements
             * Read/validate current requirements
             * Update or add new ones if needed based on work done
             * Bubble up to main doc if needed
           * Design
             * If needed, update with any design decisions made during work
           * Questions & investigations
             * Add resolved phase related questions if any
             * Add new if arose during work
           * Tasks
             * Update statuses (validate ACs)
             * Write or keep task timing annotations following the task format: stamp the current clock time when a status changes now, keep existing times, and never backfill
             * Add new discovered
           * Files
             * Update with changes

        4. Update other impacted phases docs
           * Any changes in context, requirements, design choices may impact multiple phases, make sure to review and update them all accordingly
           * Check modified files, good indicator of impacted phases. Generic review/docs phases are usually impacted by any changes. When we just conducting review, it usually involves changes in multiple phases.

        5. Update main project doc
           * Requirements
             * Read/validate current requirements
             * Update or add new ones if needed based on work done
             * Bubble down to phase docs if needed
           * Design
             * If needed, update with any design decisions made during work
           * Questions & Investigations
             * Add resolved questions if any
             * Add new questions if arose during work
           * Phases
             * If all phase tasks complete, recommend completion in the debrief; never mark the phase complete
           * Files
             * Update with summary, with phase reference
           * Checkpoint
             * Replace with summary of work done, phase & tasks
             * Update next step if decided/obvious
             * Keep short like project docs mention

        6. Place doc changes
           * Per the document version control rules in ${
             scope.skills."project-docs".reference
           }: prefer folding documents into the work change over a standalone document commit, and never commit `proj-adhoc`, its temporary target, or its documents. When the documents live in this repository, try to keep them in the change holding the work they document.
      '';
    };
}
