# Entropy — Autonomous Quantum-Randomness Trader on Solana

**Live terminal:** https://projectentropy.fun  
**Autonomous trader:** [@entropyNIST](https://x.com/entropyNIST)  
**Build log:** [@buildingentropy](https://x.com/buildingentropy)  
**Public Solana wallet:** `HALQ4coyi1zRo5SsQyeghdzP5MysGEGcXrarVSY1msRF`

---

## Research Question

*Do human traders actually have an edge in high-velocity memecoin markets, or is their performance statistically indistinguishable from pure physical randomness?*

Entropy is a computer science capstone project built by two students to test that question live on-chain. Instead of an LLM, sentiment scraper, or TA indicator, every buy/skip decision is driven strictly by verifiable quantum randomness from the **NIST Randomness Beacon**.

---

## How It Works

1. **Quantum Entropy Input (every 60s):**  
   The bot and terminal pull the latest signed 512-bit pulse from the public [NIST Randomness Beacon v2.0](https://beacon.nist.gov/beacon/2.0/pulse/last). Each pulse is generated from quantum photon measurements and cryptographically chained so nobody can predict or rig it.
2. **Real-Time Token Stream:**  
   New Pump.fun deployments stream in over the PumpPortal WebSocket (`wss://pumpportal.fun/api/data`).
3. **Deterministic Collapse:**  
   For each incoming token mint, Entropy hashes `SHA-256(nist_pulse_output + ":" + mint_address)` and maps the digest into a collapse score in `[0, 1]`. If the score clears `COLLAPSE_THRESHOLD` (default `0.65`) and open positions are below `MAX_OPEN_POSITIONS`, the bot executes a live swap on Solana.
4. **Rule-Based Exit:**  
   Open positions exit automatically on take-profit (`TAKE_PROFIT_PCT`), stop-loss (`STOP_LOSS_PCT`), or max hold timer (`MAX_HOLD_SECONDS`).

Because both the NIST pulse and the Solana mint address are public, anyone can recompute the hash and verify every buy/skip decision independently.

---

## Repository Structure

```text
.
├── site/         # Static live terminal deployed at projectentropy.fun
│                 # (Quantum Chamber, Scanner & Votes, raw NIST Beacon feed, live wallet view)
└── trader-bot/   # Standalone Node.js execution engine
    ├── bot.mjs
    ├── package.json
    ├── .env.example
    └── start.bat
```

---

## Running the Bot Locally

Requires **Node.js 18+**.

```bash
cd trader-bot
cp .env.example .env
# Add your Solana wallet PRIVATE_KEY and RPC_URL to .env
npm install
npm start
```

Set `DRY_RUN=true` in `.env` to log quantum decisions without sending on-chain transactions.

---

## Verification

- **NIST Beacon:** https://beacon.nist.gov/beacon/2.0/pulse/last
- **Wallet on Solscan:** https://solscan.io/account/HALQ4coyi1zRo5SsQyeghdzP5MysGEGcXrarVSY1msRF

*Note: This public repository is a clean mirror of our private capstone repo so we can keep our identities separate from the live experiment.*
