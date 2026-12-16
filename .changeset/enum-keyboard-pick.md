---
"@prisma/studio-core": patch
---

Edit enum cells from the keyboard. In the enum cell editor the arrow keys did nothing and Enter closed the editor without picking the focused value, so changing an enum needed the mouse. Now focus starts on the cell's current value, the arrow keys (and Home/End) move between the values and pick the one they land on, and Enter stages it, the same as in other cell editors. Escape still closes without changing anything. This covers PostgreSQL enum types and MySQL `enum` columns.
