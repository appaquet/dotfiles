# Slides

## Context

Build a talk for a specific audience, not a document divided into slides. Use `slides.html` in this skill's directory as the shell for a new deck.

## Instructions

1. **Define the change.** Identify who will listen, what they already know, and what they should understand or do afterward. Infer from context, including the existing deck and requested changes for a revision. Ask only when the answer would materially change the talk.
2. **Set the budget.** Count every screen, including the opening and close. Honor an explicit count. Subtract scheduled non-speaking time from the duration. With time alone, plan roughly one slide per speaking minute, minimum one. With both, honor both; vary speaking time by slide. If count and time cannot be reconciled, ask which to prioritize. With neither, choose the shortest coherent argument.
3. **Review before writing HTML.** Privately outline each slide's purpose, takeaway, evidence or visual, and speaking allowance. Read the takeaways in order. Can this audience follow each step, believe the claims, and understand the ending? Fix missing prerequisites, unexplained terms, unsupported claims, repetition, and abrupt transitions. Check total speaking time. Revise and repeat.
4. **Build and rehearse.** Replace the shell's sample sections and document title, or update the existing deck in place. Use one direct child `<section>` of `<main>` per slide, in presentation order. Put each slide title in an `<h1>` directly inside its `<section>`, without a wrapper. Recount the slides and mentally deliver the explanation, including transitions, against the time budget. Can listeners absorb each visual while listening? Cut or simplify before splitting; split only within budget. Never shrink type to fit more material. Keep planning material out of served files.

### Slide feedback

* Give each slide's `<section>` a unique, descriptive `id`, such as `rollout-risk`. Keep it when revising or reordering that slide so existing comments still point to it. The slide's `<h1>` supplies the label in the comment drawer.
* Keep the template's feedback stylesheet and script. The same comments appear in the reader and on the bare deck (`?raw=1`). Select a slide title or passage to leave a comment; click its location in the drawer to return to the slide.
