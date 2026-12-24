import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Connection,
  Keypair,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import dotenv from "dotenv";
import WebSocket from "ws";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(ROOT, ".env") });

const NIST_URL = "https://beacon.nist.gov/beacon/2.0/pulse/last";
const PUMP_WS = "wss://pumpportal.fun/api/data";
const TRADE_LOCAL_URL = "https://pumpportal.fun/api/trade-local";
const TRADES_PATH = path.join(ROOT, "trades.json");
const NIST_POLL_MS = 30_000;
const POSITION_POLL_MS = 10_000;
const WS_BACKOFF_MIN_MS = 1_000;
const WS_BACKOFF_MAX_MS = 30_000;

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function envBool(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
}

const config = {
  privateKey: (process.env.PRIVATE_KEY ?? "").trim(),
  rpcUrl: (process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com").trim(),
  buySol: envNumber("BUY_SOL", 0.05),
  slippagePct: envNumber("SLIPPAGE_PCT", 15),
  priorityFeeSol: envNumber("PRIORITY_FEE_SOL", 0.0005),
  maxOpenPositions: envNumber("MAX_OPEN_POSITIONS", 3),
  takeProfitPct: envNumber("TAKE_PROFIT_PCT", 40),
  stopLossPct: envNumber("STOP_LOSS_PCT", -25),
  maxHoldSeconds: envNumber("MAX_HOLD_SECONDS", 300),
  collapseThreshold: envNumber("COLLAPSE_THRESHOLD", 0.65),
  dryRun: envBool("DRY_RUN", false),
};

function log(message) {
  const stamp = new Date().toISOString();
  console.log(`[${stamp}] ${message}`);
}

function collapseProbability(mint, nistOutputValue) {
  const digest = createHash("sha256")
    .update(`${mint}:${nistOutputValue}`, "utf8")
    .digest();
  const slice = digest.readUIntBE(0, 6);
  return slice / 0xffffffffffff;
}

function loadKeypair(secret) {
  if (!secret) {
    throw new Error("PRIVATE_KEY is missing. Copy .env.example to .env and paste a base58 key.");
  }
  const decoded = bs58.decode(secret);
  if (decoded.length === 64) return Keypair.fromSecretKey(decoded);
  if (decoded.length === 32) return Keypair.fromSeed(decoded);
  throw new Error("PRIVATE_KEY must be a base58 Solana secret key.");
}

async function fetchJson(url, init = {}, timeoutMs = 12_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function readTrades() {
  try {
    const raw = await readFile(TRADES_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendTrade(entry) {
  const trades = await readTrades();
  trades.unshift(entry);
  await writeFile(TRADES_PATH, `${JSON.stringify(trades.slice(0, 500), null, 2)}\n`);
}

async function fetchNistPulse() {
  const payload = await fetchJson(NIST_URL, {}, 10_000);
  const pulse = payload?.pulse ?? payload;
  const pulseIndex = Number(pulse?.pulseIndex);
  const outputValue = typeof pulse?.outputValue === "string" ? pulse.outputValue : "";
  if (!Number.isFinite(pulseIndex) || !outputValue) {
    throw new Error("NIST pulse missing pulseIndex or outputValue");
  }
  return {
    pulseIndex,
    outputValue,
    timeStamp: typeof pulse?.timeStamp === "string" ? pulse.timeStamp : null,
  };
}

async function fetchTokenPriceUsd(mint) {
  try {
    const payload = await fetchJson(
      `https://api.dexscreener.com/latest/dex/tokens/${mint}`,
      {},
      8000,
    );
    const pairs = Array.isArray(payload?.pairs) ? payload.pairs : [];
    const solana = pairs
      .filter((pair) => pair?.chainId === "solana" && pair?.baseToken?.address === mint)
      .sort((a, b) => Number(b?.liquidity?.usd ?? 0) - Number(a?.liquidity?.usd ?? 0));
    const price = Number(solana[0]?.priceUsd);
    if (Number.isFinite(price) && price > 0) return price;
  } catch {
    // Fall through to Jupiter.
  }

  try {
    const payload = await fetchJson(
      `https://api.jup.ag/price/v3?ids=${mint}`,
      {},
      8000,
    );
    const price = Number(payload?.[mint]?.usdPrice);
    if (Number.isFinite(price) && price > 0) return price;
  } catch {
    return null;
  }
  return null;
}

async function requestLocalTrade(body) {
  const response = await fetch(TRADE_LOCAL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(`PumpPortal trade-local failed: ${response.status} ${detail}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function confirmSignature(connection, signature) {
  const latest = await connection.getLatestBlockhash("confirmed");
  const result = await connection.confirmTransaction(
    {
      signature,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (result.value?.err) {
    throw new Error(`Transaction failed: ${JSON.stringify(result.value.err)}`);
  }
}

async function sendSignedTrade(connection, keypair, serialized) {
  const tx = VersionedTransaction.deserialize(serialized);
  tx.sign([keypair]);
  const signature = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    maxRetries: 3,
  });
  await confirmSignature(connection, signature);
  return signature;
}

function solscanTx(signature) {
  return `https://solscan.io/tx/${signature}`;
}

async function main() {
  const keypair = loadKeypair(config.privateKey);
  const wallet = keypair.publicKey.toBase58();
  const connection = new Connection(config.rpcUrl, "confirmed");

  log(`Wallet ${wallet}`);
  log(`RPC ${config.rpcUrl}`);
  log(config.dryRun ? "DRY_RUN is on. Decisions are logged and no transaction is sent." : "Live on-chain trading is armed.");

  const lamports = await connection.getBalance(keypair.publicKey, "confirmed");
  log(`SOL balance ${(lamports / 1_000_000_000).toFixed(6)}`);

  let nistPulse = null;
  const positions = new Map();
  const seenMints = new Set();
  const inFlight = new Set();
  let buying = false;

  const refreshNist = async () => {
    try {
      nistPulse = await fetchNistPulse();
      log(`NIST pulse ${nistPulse.pulseIndex} cached`);
    } catch (error) {
      log(`NIST poll failed: ${error instanceof Error ? error.message : error}`);
    }
  };

  await refreshNist();
  setInterval(() => {
    void refreshNist();
  }, NIST_POLL_MS);

  const openBuy = async (coin, collapse) => {
    if (buying) return;
    if (positions.size + inFlight.size >= config.maxOpenPositions) return;
    if (positions.has(coin.mint) || inFlight.has(coin.mint) || seenMints.has(coin.mint)) return;

    buying = true;
    inFlight.add(coin.mint);
    seenMints.add(coin.mint);
    const pulse = nistPulse;
    try {
      log(
        `Collapse ${collapse.toFixed(4)} >= ${config.collapseThreshold} for $${coin.symbol} ${coin.mint} · NIST pulse ${pulse.pulseIndex}`,
      );

      let signature = `dry-run-${Date.now()}`;
      if (!config.dryRun) {
        const serialized = await requestLocalTrade({
          publicKey: wallet,
          action: "buy",
          mint: coin.mint,
          amount: config.buySol,
          denominatedInSol: "true",
          slippage: config.slippagePct,
          priorityFee: config.priorityFeeSol,
          pool: "auto",
        });
        signature = await sendSignedTrade(connection, keypair, serialized);
      }

      const entryPriceUsd = (await fetchTokenPriceUsd(coin.mint)) ?? coin.priceHintUsd;
      positions.set(coin.mint, {
        mint: coin.mint,
        symbol: coin.symbol,
        name: coin.name,
        openedAt: Date.now(),
        entryPriceUsd,
        buySol: config.buySol,
        buySignature: signature,
        nistPulseIndex: pulse.pulseIndex,
        nistOutputValue: pulse.outputValue,
        collapse,
      });

      const record = {
        side: "buy",
        mint: coin.mint,
        symbol: coin.symbol,
        name: coin.name,
        amountSol: config.buySol,
        collapse,
        signature,
        solscan: config.dryRun ? null : solscanTx(signature),
        wallet,
        dryRun: config.dryRun,
        nist: {
          pulseIndex: pulse.pulseIndex,
          outputValue: pulse.outputValue,
          timeStamp: pulse.timeStamp,
        },
        at: new Date().toISOString(),
      };
      await appendTrade(record);

      if (config.dryRun) {
        log(`DRY_RUN buy logged for $${coin.symbol}. NIST pulse ${pulse.pulseIndex}`);
      } else {
        log(`BUY confirmed ${solscanTx(signature)} · NIST pulse ${pulse.pulseIndex}`);
      }
    } catch (error) {
      log(`Buy failed for ${coin.mint}: ${error instanceof Error ? error.message : error}`);
    } finally {
      inFlight.delete(coin.mint);
      buying = false;
    }
  };

  const closeSell = async (position, reason, pnlPct) => {
    if (inFlight.has(position.mint)) return;
    inFlight.add(position.mint);
    try {
      log(
        `Exit ${reason} on $${position.symbol} pnl ${pnlPct == null ? "n/a" : `${pnlPct.toFixed(2)}%`}`,
      );
      let signature = `dry-run-sell-${Date.now()}`;
      if (!config.dryRun) {
        const serialized = await requestLocalTrade({
          publicKey: wallet,
          action: "sell",
          mint: position.mint,
          amount: "100%",
          denominatedInSol: "false",
          slippage: config.slippagePct,
          priorityFee: config.priorityFeeSol,
          pool: "auto",
        });
        signature = await sendSignedTrade(connection, keypair, serialized);
      }
      positions.delete(position.mint);
      await appendTrade({
        side: "sell",
        mint: position.mint,
        symbol: position.symbol,
        reason,
        pnlPct,
        signature,
        solscan: config.dryRun ? null : solscanTx(signature),
        wallet,
        dryRun: config.dryRun,
        nist: {
          pulseIndex: position.nistPulseIndex,
          outputValue: position.nistOutputValue,
        },
        at: new Date().toISOString(),
      });
      if (config.dryRun) {
        log(`DRY_RUN sell logged for $${position.symbol}`);
      } else {
        log(`SELL confirmed ${solscanTx(signature)}`);
      }
    } catch (error) {
      log(`Sell failed for ${position.mint}: ${error instanceof Error ? error.message : error}`);
    } finally {
      inFlight.delete(position.mint);
    }
  };

  const monitorPositions = async () => {
    const open = Array.from(positions.values());
    for (const position of open) {
      const heldSeconds = (Date.now() - position.openedAt) / 1000;
      const price = await fetchTokenPriceUsd(position.mint);
      let pnlPct = null;
      if (price != null && position.entryPriceUsd != null && position.entryPriceUsd > 0) {
        pnlPct = ((price - position.entryPriceUsd) / position.entryPriceUsd) * 100;
      } else if (price != null && (position.entryPriceUsd == null || position.entryPriceUsd <= 0)) {
        position.entryPriceUsd = price;
      }

      let reason = null;
      if (pnlPct != null && pnlPct >= config.takeProfitPct) reason = "take-profit";
      else if (pnlPct != null && pnlPct <= config.stopLossPct) reason = "stop-loss";
      else if (heldSeconds >= config.maxHoldSeconds) reason = "max-hold";

      if (reason) await closeSell(position, reason, pnlPct);
    }
  };

  setInterval(() => {
    void monitorPositions();
  }, POSITION_POLL_MS);

  let socket = null;
  let backoff = WS_BACKOFF_MIN_MS;
  let reconnectTimer = null;
  let closed = false;

  const connectStream = () => {
    if (closed) return;
    log("Connecting PumpPortal stream");
    socket = new WebSocket(PUMP_WS);

    socket.on("open", () => {
      backoff = WS_BACKOFF_MIN_MS;
      socket.send(JSON.stringify({ method: "subscribeNewToken" }));
      log("PumpPortal stream live · subscribed to new tokens");
    });

    socket.on("message", (raw) => {
      let payload;
      try {
        payload = JSON.parse(String(raw));
      } catch {
        return;
      }
      const mint = typeof payload?.mint === "string" ? payload.mint.trim() : "";
      if (!mint) return;
      const txType = typeof payload?.txType === "string" ? payload.txType.toLowerCase() : "";
      if (txType && txType !== "create") return;
      if (!nistPulse) return;

      const collapse = collapseProbability(mint, nistPulse.outputValue);
      const symbol =
        typeof payload?.symbol === "string" && payload.symbol.trim()
          ? payload.symbol.trim().replace(/^\$/, "")
          : "UNK";
      const name =
        typeof payload?.name === "string" && payload.name.trim() ? payload.name.trim() : symbol;
      if (collapse >= config.collapseThreshold) {
        void openBuy({ mint, symbol, name, priceHintUsd: null }, collapse);
      }
    });

    socket.on("close", () => {
      if (closed) return;
      log(`PumpPortal stream closed. Reconnecting in ${backoff}ms`);
      reconnectTimer = setTimeout(connectStream, backoff);
      backoff = Math.min(backoff * 2, WS_BACKOFF_MAX_MS);
    });

    socket.on("error", (error) => {
      log(`PumpPortal stream error: ${error instanceof Error ? error.message : error}`);
      try {
        socket.close();
      } catch {
        // Reconnect handler will run on close.
      }
    });
  };

  connectStream();

  const shutdown = () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    try {
      socket?.close();
    } catch {
      // Ignore close errors during shutdown.
    }
    log("Bot stopped.");
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
