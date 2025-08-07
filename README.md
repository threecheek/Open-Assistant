# Capitalism Lab — Snark Edition

A lightweight canvas-based market simulation to learn finance, with sarcastic guidance baked in.

## Quickstart

1. Start a static server from the project root:

```bash
python3 -m http.server 8000 --bind 0.0.0.0
```

2. Open your browser to `http://localhost:8000/index.html`.

Controls:
- B: Buy selected asset
- S: Sell selected asset
- +/-: Adjust trade size
- Space: Change simulation speed
- R: Reset game

## Notes
- Prices evolve using simple stochastic dynamics with macro factors (inflation, interest rates, risk appetite).
- Trades have commissions and simplistic price impact.
- Cash accrues interest, negative cash accrues debt interest.
- LocalStorage is used to autosave progress.
