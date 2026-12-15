---
name: hugeicons
description: Find and render Hugeicons icons in MGR (React, `@hugeicons/react` + `@hugeicons/core-free-icons`). Use whenever you need to add, render, or pick an icon.
---

# Hugeicons

## Render with `Icon`

Product UI never renders `HugeiconsIcon` directly. Pass the glyph to `Icon`
from `components/mgr/icon.tsx`, which sets size (16/20/24), stroke, color and
`aria-hidden`. shadcn chrome inside `components/ui` keeps Lucide. Where icons
may appear is decided in `docs/plans/hugeicons.md`.

```tsx
import { Search01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/mgr/icon";

<Icon icon={Search01Icon} />;
```

## Find an icon: grep, never read the list

`references/icon-list.md` lists the 5,471 free icons, far too long to read.
Grep it and copy the exact name:

```bash
grep -i search .agents/skills/hugeicons/references/icon-list.md
```

Never guess a name: it may not exist, or be the wrong glyph
(`LeftToRightBlockQuoteIcon` is quote marks, not a bracket). Names are
PascalCase exports ending in `Icon`, numbers spelled out (`3d-view` →
`ThreeDViewIcon`), often with `01`/`02` variants.

Free icons only: MGR has no Pro license, so a Pro import fails. Both packages
are already installed.

## `HugeiconsIcon` props

Only for changing `components/mgr/icon.tsx`. `icon` is required; pass the rest
only to override a default.

| Prop | Type | Default |
|------|------|---------|
| `icon` | `IconSvgElement` | required |
| `altIcon` | `IconSvgElement` | - (shown when `showAlt`) |
| `showAlt` | `boolean` | false |
| `size` | `number \| string` | 24 |
| `color` | `string` | currentColor |
| `strokeWidth` | `number` | 1.5 |
| `absoluteStrokeWidth` | `boolean` | false (scales stroke with size) |
| `className` | `string` | - |
