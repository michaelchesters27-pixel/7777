# EVE Zones

**EVE Zones** is a separate Supply & Demand Pulse Engine that matches the EVE Bias scanner look, but calculates one best demand zone and one best supply zone per asset.

It is designed to run beside EVE Bias without exceeding Twelve Data's 55/minute maximum by using a staggered schedule:

- EVE Bias: 00, 05, 10, 15...
- EVE Zones: 02, 07, 12, 17...

## Markets

- XAU/USD
- XAG/USD
- EUR/USD
- GBP/USD
- USD/JPY
- AUD/USD
- USD/CAD
- EUR/JPY
- GBP/JPY
- BTC/USD
- ETH/USD
- SOL/USD

## Timeframes

EVE Zones uses:

- H1
- M15
- M5

It does not scan M1 and does not use WebSocket.

## Zone method

Demand zone:

- tight base
- strong bullish displacement away
- demand low = lowest wick of base
- demand high = highest body area of base

Supply zone:

- tight base
- strong bearish displacement away
- supply high = highest wick of base
- supply low = lowest body area of base

Zones are scored by:

- base tightness
- displacement strength
- freshness/taps
- timeframe quality
- distance from current price
- M5 invalidation check

A zone is ignored if it is broken by two M5 closes beyond its boundary.

## Alarms

Each market card has:

- Alarm Demand
- Alarm Supply
- Custom Alarm

Alarm sound requires the browser page to be open and the **Enable Alarm Sound** button clicked once.

## Required Netlify environment variables

```text
TWELVEDATA_API_KEY
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
EVE_ADMIN_PASSWORD
```

Optional:

```text
TWELVEDATA_EXCHANGE
```

## Supabase

Use the same Supabase project as EVE Bias.

Run:

```text
supabase/eve-zones-schema.sql
```

This creates separate EVE Zones tables. It does not delete or replace the EVE Bias tables.
