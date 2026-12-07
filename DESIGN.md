# Design: BOXORA

The locked system. Every Hallmark run reads this first and pages share it. Change it on purpose; the file is the rule.

## System
- Genre: modern-minimal
- Shape of the first page: app screen
- Theme: boxora-apple-soft (brand)
- Axes: light-canvas/system-sans/boxora-orange · posture: soft-rounded

## Tokens
`tokens.css` (Web) and `src/global.css` + `src/theme/tokens.ts` (Mobile) are the source of truth.
- Light: `--background: #F5F5F7`, `--surface: #FFFFFF`, `--surface-secondary: #EFEFF2`, `--surface-tertiary: #E5E5EA`, `--foreground: #1D1D1F`, `--muted: #6E6E73`, `--border: #E5E5EA`, `--accent: #D9480F`, `--accent-foreground: #FFFFFF`, `--accent-soft: #FFF2EB`, `--accent-soft-foreground: #9A3412`, `--focus: #D9480F`
- Dark (FE & Mobile): `--background: #0F1012`, `--surface: #1A1B1E`, `--surface-secondary: #24262B`, `--surface-tertiary: #2E3138`, `--foreground: #F5F5F7`, `--muted: #A1A1A6`, `--border: #2E3138`, `--accent: #FB923C`, `--accent-foreground: #141416`, `--accent-soft: #332016`, `--accent-soft-foreground: #FDBA74`, `--focus: #FB923C`
- Radii: `--radius-control: 12px`, `--radius-card: 20px`, `--radius-sheet: 26px`, `--radius-pill: 9999px`

## Controls
- Primary: `--accent` fill · `--accent-foreground` text · `12px` radius · `40px`–`48px` height
- Secondary: `--surface-secondary` or `--surface` with `1px solid var(--border)` · same radius and height

## Motion
- Character: brisk (`--dur-micro: 140ms`, `--dur-short: 220ms`); `transform`, `opacity`, `background-color`, `border-color`, `color` only; under `prefers-reduced-motion: reduce` everything ends at once.

## Exports
`src/app/tokens.css` (Shipper), `src/styles/tokens.css` (FE), `src/global.css` & `src/theme/tokens.ts` (Mobile).
