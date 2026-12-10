# Product

What Studio is, who it's for and what it promises them. Team members, community contributors and coding agents use this page to judge PRs and design decisions.

## Product Purpose

Prisma Studio provides an embeddable visual database and Streams workbench for exploring schema, browsing and editing data, filtering and searching records, inspecting query activity, and following stream event history.

Success means users trust Studio with their database, enough to hand it to anyone on their team. It also means they can move from live operational signals to the underlying data or stream events without leaving the task surface.

## Users

Studio has two kinds of users. Both reach it through Prisma CLI, Prisma Console or a product that embeds `@prisma/studio-core`.

**Builder.** For example, a founder building with AI who has barely written SQL. They think in app terms (my users, their orders), not tables, types and joins. An AI often wrote their schema, and when they're stuck they paste into Cursor or Claude. They trust Studio when:

- they can't break things by accident;
- errors explain themselves;
- data is understandable at a glance;
- it's always clear whether they're on production or dev.

**Engineer.** Knows SQL and their database. They trust Studio when:

- it never lies: exact values, the exact SQL behind every action, no magic;
- it never slows them down: keyboard-first, dense, fast, no confirmations for safe actions;
- precise detail is one hover or click away.

**The engineer is the gatekeeper.** They must feel comfortable letting the builder use Studio on their database, so they trust Studio on the builder's behalf. That needs:

- limits the engineer sets, such as read-only mode and blocking destructive SQL;
- respect for database permissions, explained plainly when they block something;
- production clearly marked;
- a visible record of what changed;
- safe defaults.

## Trust promises

Every change must keep these.

1. **Never loses or corrupts data.** Nothing you enter is dropped, and nobody's changes are overwritten without warning.
2. **Never lies.** What Studio shows is exactly what the database holds.
3. **Always says what happened.** Every action ends in a clear success or a clear error.
4. **Responds instantly and predictably.** It's fast, and it behaves the same way every time.
5. **Only does what you asked.** Nothing runs or writes on its own, whatever suggested it.
6. **Always shows where you are.** It's always clear which database you're working on, and whether it's production.
7. **Says what leaves your machine.** Before data goes anywhere else, such as to an AI, you know what's sent.

## Brand Personality

Precise, calm, operational. Dense when needed, restrained, and respectful of the host product's chrome.

## Design Principles

- **Plain by default, precise on demand.** One interface, never a "beginner mode". The builder sees the plain version; the engineer is one hover or click from the exact one.
- **Safeguards scale with the risk of the action, never with the person.**
  - Reading: no friction.
  - Editing: staged and reviewable before it's saved.
  - Deleting data or changing the schema: preview the effect ("This deletes 412 rows from `users`"), then confirm. If the actual effect differs from the preview, for example more rows than shown, stop and say so.
  - Where it runs counts too: marking a database as production turns on stricter defaults, not just a label.
  - On top of that, the engineer sets how much risk is allowed.
- **Safeguards are honest about their limits.** The database's own permissions are the real boundary. When Studio can't tell whether SQL writes, it treats it as a write.
- **Make mistakes recoverable.** Where Studio can't undo a change, it says so before you make it.
- **Never infer who the user is.** If Studio ever adapts to the kind of user, the user chooses, and nothing is locked away.
- **Make current state inspectable.** Expose enough status, coverage and diagnostics for users to trust what they're seeing.
- **Keep workflows close to the data.** Navigation, filters, query details and stream diagnostics link straight to the relevant row, query, request or event.
- **Preserve task flow.** Background refresh, live updates and AI helpers assist without stealing focus or changing what's on screen unexpectedly.
- **Use familiar controls first.** ShadCN primitives, standard table, sheet and popover patterns, and existing Studio conventions should carry new features.
- **Stay embeddable.** Studio owns its own interactions and leaves auth, routing, tenancy and product chrome to the host.

## Anti-references

Avoid decorative dashboards, marketing-style hero layouts, over-designed cards and noisy status copy that distracts from the active workflow.

## Accessibility & Inclusion

Target accessible product UI behavior: keyboard navigation for controls, visible focus states, readable contrast, reduced-motion-safe state changes, and screen-reader labels for icon-only actions.

## PR checklist

- Can any path fail silently?
- Is any value shown differently from how it's stored?
- Is a destructive action one click away, without a preview of its effect?
- Does the error say, in plain words, what happened and what to do next, and appear where it happened?
- Can an engineer reach the exact detail (value, SQL, error code) in one hover or click?
- Does a safe action now cost an engineer an extra step?
- Can this run or write anything the user didn't ask for?
- Is it clear which database this acts on?
- Does this send data somewhere new, and does the user know?

## Register

product
