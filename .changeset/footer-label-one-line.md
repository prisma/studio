---
"@prisma/studio-core": patch
---

In a narrow window with infinite scroll on, the table footer's "Infinite scroll" label no longer breaks onto two lines. The label now always stays on one line; when there is not enough room for the full row count, the count ends in an ellipsis and its exact value shows on hover. This also applies with page controls showing: in a window narrow enough that the controls wrap (about 600 to 700 pixels wide), a row count that used to run past the footer's edge now ends in an ellipsis inside it.
