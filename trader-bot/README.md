# Entropy trader bot

This is a small Node.js bot that watches new Pump.fun coins, mixes each mint with the latest NIST Quantum Randomness Beacon pulse, and can buy or sell on Solana from a wallet you control.

Use a dedicated wallet that holds only the SOL you are willing to spend. Never paste a private key into chat, git, or the website.

## What you need

- Node.js 18 or newer
- A Solana wallet private key in base58
- A little SOL for buys and fees

## Setup

1. Copy `.env.example` to `.env`.
2. Set `PRIVATE_KEY` to the base58 secret for that dedicated wallet.
3. Leave the other values as they are, or edit buy size, exits, and the collapse threshold.
4. Keep `DRY_RUN=false` for real on-chain trades. Set `DRY_RUN=true` if you only want the bot to log decisions.

On Windows, double-click `start.bat`. The first run installs packages. If `.env` is missing, the script creates it and asks you to add the key.

On Mac or Linux:

```bash
npm install
cp .env.example .env
# edit .env and set PRIVATE_KEY
npm start
```

## What the bot does

- Prints the public wallet address and live SOL balance at startup.
- Polls the NIST beacon every 30 seconds.
- Listens for new Pump.fun coins on the PumpPortal websocket.
- Hashes `mint:nistOutput` with SHA-256 to get a collapse score from 0 to 1.
- Buys through PumpPortal `trade-local` when the score meets `COLLAPSE_THRESHOLD` and open positions are below the max.
- Signs the transaction locally, submits it to your RPC, and prints the Solscan link plus the NIST pulse id.
- Checks open positions every 10 seconds and sells 100% on take-profit, stop-loss, or max hold.
- Writes each trade and NIST pulse proof to `trades.json`.

`RPC_URL` can stay on the public mainnet endpoint or point at a Helius URL.

## Safety

The bot never hardcodes a key. The secret stays in `.env`. Trades can lose the full wallet balance. This is experimental software, not financial advice.
