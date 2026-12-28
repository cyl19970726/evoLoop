# @evoloop/ui

The workbench design system. It is the single source of design tokens and the shared components described in [`docs/frontend/components.md`](../../docs/frontend/components.md).

- `src/tokens.css`: CSS custom properties for colours, type, spacing, size, radius, shadow and motion. Pages and components use these instead of literal values. Purposes and rules are in [`docs/frontend/foundations.md`](../../docs/frontend/foundations.md).
- `src/theme.css`: the Tailwind v4 theme that maps Tailwind utilities onto these tokens. Import it from a stylesheet processed by Tailwind.
- `src/base.css`: element defaults for the whole page in the `base` layer (reset, interface type and line height, text colour, background, tabular numbers, focus ring, selection, reduced motion), on tokens only. It replaced `src/scope.css` when the old workbench CSS was removed (#229 PR10); `data-ui` no longer changes any style.
- `src/fonts/`: the two faces of the drawings, both Latin subsets under SIL OFL 1.1. Barlow (upright in weights 400, 500 and 600, italic in 400 and 600 for emphasis; licence in `OFL-barlow.txt`) was the Latin face of interface text until 2026-12-15 and is now unused (interface text is the system face, `--font-sans`); Barlow Semi Condensed (weights 500 and 600, licence in `OFL.txt`) is the narrow numeric face, `--font-numeric`. Both are declared in `tokens.css`; Chinese text falls through to the system face. Source and checksums: `apps/workbench/THIRD_PARTY.md`.
- `src/graphics.css`: what the graphic components are drawn with (tints of a tone, the stripes of 过期, the glow of "now", figures growing to a new reading, the two motions that keep going), on tokens only. Import it after `theme.css`.
- `src/index.ts`: React components (buttons, fields, status, state, list, overlays, avatars, logo, and the graphic components: icons, chips, icon tiles, rings, bars, steps and timelines). They take text from the caller and know nothing about business objects. Visual reference: the workbench sample page at `/ui`.
- `src/logo.svg`, `src/logo-dark.svg`, `src/logo-small.svg`: the product mark, the same drawing for dark pages, and the one for sizes of 24px and below (favicon). `logo.svg` is also what the Mac client's icon is drawn from.

Dark ("深色仪表", DEC-058) is the default look; the app sets `<html data-theme="dark">` unless the person chose 浅色 or 跟随系统. The light palette is the `:root` block of `tokens.css`.

This package does not depend on `@evoloop/contracts` and does not issue requests.
