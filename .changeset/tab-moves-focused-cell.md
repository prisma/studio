---
"@prisma/studio-core": minor
---

Tab and Shift+Tab now move the grid's focused cell one column right or left when no cell editor is open, like a spreadsheet, wrapping to the next or previous row. Before, Tab moved keyboard focus out of the grid to the column headers or toolbar. Tab is only taken while the grid itself has keyboard focus; in the search box, filters, dialogs, column headers and toolbar it works as before. To leave the grid with the keyboard, press Escape and then Tab or Shift+Tab; Tab past the very last cell (Shift+Tab before the very first) also leaves it. Moving the focused cell up a row, with Shift+Tab or the up arrow, now also scrolls it clear of the sticky header; before, it could stay hidden under the header, where typing and paste did nothing.
