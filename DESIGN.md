# Design System — 暖白工艺手册台

- **World**: `rw-centre-rail-reference-setting` (`seed:f9874b8cc235be83`)
- **Mode**: `operate` (zero-build static HTML/CSS/JS)

## Tokens
- Paper ground: `#f6f3ec` (`--paper`), soft panel: `#fbf9f4` (`--paper-soft`), input/card: `#fffdf8` (`--paper-bright`)
- Ink: `#1b1e23` (`--ink`), secondary: `#3d3a34` (`--ink-sec`), muted: `#5e5a51` (`--ink-muted`)
- Rules: `#cfc7b7` (`--rule`), primary: `1px solid #1b1e23` (`--rule-strong`), module top bar `2px solid #1b1e23`
- Rubric vermilion accent: `#a62f1a` (`--rubric`, active tab / centre rail detents / `[n]` citation keys / `0.45` refusal gate; ≥5.7:1 on `#f7e8e4`)
- Pass green: `#1e6b4b` (`--pass`, best benchmark rows & live proxy dot)
- Radii: `0px` everywhere; no drop shadows; no decorative gradients

## Typography
- Sans: `"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Segoe UI", system-ui, sans-serif`
- Mono (data, thresholds, apparatus): `"JetBrains Mono", Consolas, ui-monospace, monospace` with `tabular-nums`
- Scale: `h1 24px`, `h2 17px`, `body 14px`, minimum label `12px`

## Signature Move
- Twin-column RAG reference sheet (`.ref-sheet`) divided by a `76px` vertical iron-black centre rail (`.centre-rail`) containing clickable square vermilion detent keys (`01`, `02`, `03`, `0.45`). Keys fill solid vermilion on hit/refusal and jump to the matching `.ref-block` parent-document citation card.
- Collapses cleanly below `1040px` to a horizontal detent strip between Q&A and citations.
